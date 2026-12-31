package fogsong.yoke.data.download

import fogsong.yoke.kernel.DeviceKernel
import fogsong.yoke.transfer.TransferRules
import fogsong.yoke.core.FailureCode
import fogsong.yoke.core.UiText
import fogsong.yoke.core.integer
import fogsong.yoke.core.json
import fogsong.yoke.core.string
import fogsong.yoke.runtime.http
import fogsong.yoke.surface.ExecutorPeerScheduler
import fogsong.yoke.surface.PEER_BLOCK_SIZE
import fogsong.yoke.surface.PeerAnswer
import fogsong.yoke.surface.PeerBlock
import fogsong.yoke.surface.PeerBlockChannel
import fogsong.yoke.surface.PeerRoute
import fogsong.yoke.surface.WebRtcDataChannelAdapter

import android.content.Context
import fogsong.yoke.data.model.CenterUiState
import java.io.Closeable
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import java.util.Base64
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.runBlocking
import okhttp3.HttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import org.webrtc.DataChannel

internal const val RAW_LIMIT = DeviceKernel.RAW_LIMIT.toLong()

internal data class TransferTarget(val endpoint: HttpUrl, val path: String) {
    companion object {
        fun from(url: HttpUrl, state: CenterUiState? = null): TransferTarget? {
            if (url.encodedPath != "/api/file/raw") return null
            val path = url.queryParameterValues("path").singleOrNull() ?: return null
            val keys = url.queryParameterNames - "path"
            val share = setOf("device", "share", "version")
            val project = keys == setOf("project")
            val workspace = keys == setOf("ws")
            if (!project && !workspace && keys != share && keys != share + "revision") return null
            if (keys.any { url.queryParameterValues(it).singleOrNull().isNullOrBlank() }) return null
            val endpoint = url.newBuilder().encodedPath("/api/transfer")
                .removeAllQueryParameters("path").fragment(null)
            if (workspace || project) {
                val id = requireNotNull(url.queryParameter(keys.single()))
                val location = state?.transferPath(id, path, project)
                if (location != null) return TransferTarget(endpoint.query(null)
                    .addQueryParameter("ws", location.first).build(), location.second)
                if (project) return null
            }
            return TransferTarget(endpoint.build(), path)
        }
    }
}

internal interface DownloadLink : Closeable {
    fun read(offset: Long): PeerBlock
    fun readWindow(offset: Long, count: Int): List<PeerBlock> =
        List(count) { read(offset + PEER_BLOCK_SIZE * it) }
}

internal typealias DialDownload = (Context, PeerRoute, JSONObject, (String) -> Unit) -> DownloadLink

internal fun dialDownload(context: Context, route: PeerRoute, offer: JSONObject, accept: (String) -> Unit): DownloadLink {
    val lost = java.util.concurrent.CompletableFuture<Unit>()
    val session = PeerAnswer { lost.complete(Unit) }
    val pc = session.create(context, offer, route)
    val timer = ExecutorPeerScheduler()
    var channel: PeerBlockChannel? = null
    fun release() {
        channel?.close()
        pc.dispose()
        timer.close()
    }
    try {
        val dc = pc.createDataChannel("transfer-v1", DataChannel.Init().apply {
            negotiated = true
            id = 0
            ordered = true
        })
        val blocks = PeerBlockChannel(WebRtcDataChannelAdapter(dc), timer, {})
        channel = blocks
        lost.thenRun { blocks.close() }
        accept(runBlocking { session.answer(pc, offer) })
        blocks.ready().get(10, TimeUnit.SECONDS)
        return object : DownloadLink {
            override fun read(offset: Long) = blocks.exchange(offset).get(10, TimeUnit.SECONDS)
            override fun readWindow(offset: Long, count: Int) =
                blocks.exchangeWindow(List(count) {
                    PeerBlock(offset + PEER_BLOCK_SIZE * it, ByteArray(0))
                }).get(10L * count, TimeUnit.SECONDS)
            override fun close() = release()
        }
    } catch (e: Exception) {
        release()
        throw e
    }
}

internal class TransferFailure(
    message: String, val retryRoute: Boolean = false, val code: FailureCode? = null,
) : IOException(message) {
    companion object {
        private val peers = setOf(
            FailureCode.LINK_LOST, FailureCode.CHANNEL_LOST, FailureCode.OFFLINE,
            FailureCode.CHANNEL_USED, FailureCode.LINK_EXISTS, FailureCode.RELAY_UNAVAILABLE, FailureCode.CAPACITY,
        )

        fun http(status: Int, data: JSONObject?): TransferFailure {
            val raw = data?.opt("code")
            val reported = FailureCode.entries.firstOrNull { it.wire == raw }
            val code = when (status) {
                401, 403 -> FailureCode.DENIED
                410 -> reported?.takeUnless { it in peers } ?: FailureCode.EXPIRED
                else -> reported
            }
            val retry = when (code) {
                FailureCode.LINK_LOST, FailureCode.CHANNEL_LOST -> status == 502
                FailureCode.CAPACITY -> status == 429
                FailureCode.RELAY_UNAVAILABLE -> status == 503
                null -> data == null && DeviceKernel.retryEmptyHttp(status) == 1
                else -> false
            }
            val message = (data?.opt("error") as? String)?.takeIf(String::isNotBlank)
                ?: code?.text ?: "P2P HTTP $status"
            return TransferFailure(message, retry, code)
        }
    }
}

// Capable nodes can continue an interrupted peer transfer on the authorized center handle.
internal class PeerDownload(
    private val context: Context,
    client: OkHttpClient,
    private val origin: String,
    private val target: TransferTarget,
    private val dial: DialDownload,
    private val checkActive: () -> Unit,
) {
    private val http = client.newBuilder().followRedirects(false).followSslRedirects(false)
        .callTimeout(20, TimeUnit.SECONDS).build()
    private val page = UUID.randomUUID().toString()

    private fun post(op: String, body: JSONObject): JSONObject {
        val cleanup = op == "cancel" || op == "drop"
        if (!cleanup) checkActive()
        val request = Request.Builder().url(target.endpoint).header("Origin", origin)
            .header("X-Agent-Team-Peer-Client", page)
            .post(body.put("op", op).toString().toRequestBody("application/json".toMediaType())).build()
        val call = http.newCall(request)
        if (cleanup) call.timeout().timeout(2, TimeUnit.SECONDS)
        return call.execute().use {
            val text = try { it.body?.string() } catch (_: IOException) { null }
            // Reserve null for empty or interrupted bodies. Invalid replies are terminal.
            val data = text?.takeUnless { body -> body.isBlank() }?.let { body ->
                try { JSONObject(body) } catch (_: org.json.JSONException) { JSONObject() }
            }
            if (!it.isSuccessful || data == null || data.optString("op") != op)
                throw TransferFailure.http(it.code, data)
            data
        }
    }

    private fun connect(id: String, route: PeerRoute): DownloadLink {
        fun signal() = JSONObject().put("id", id).put("route", route.wire)
        fun drop() { runCatching { post("drop", signal()) } }
        val offer = post("offer", signal())
        val link = try {
            dial(context, route, offer) { sdp -> post("accept", signal().put("sdp", sdp)) }
        } catch (error: Exception) {
            drop()
            throw error
        } catch (error: LinkageError) {
            drop()
            throw IOException(UiText.peer_unavailable, error)
        }
        return object : DownloadLink by link {
            override fun close() {
                try { link.close() } finally { drop() }
            }
        }
    }

    fun save(file: File, progress: (Long, Long) -> Unit): Long {
        val opened = post("open", JSONObject().put("path", target.path))
        val id = opened.getString("id")
        var link: DownloadLink? = null
        try {
            // JSONObject.getLong/optInt coerce strings, truncate fractions and wrap wide windows.
            val size = opened.integer("size")?.takeIf { it in 0L..TransferRules.limit }
                ?: throw TransferFailure(UiText.peer_unavailable)
            val width = if (!opened.has("transferWindow")) 0 else {
                opened.integer("transferWindow")?.takeIf { it == DeviceKernel.maxWindow().toLong() }?.toInt()
                    ?: throw TransferFailure(UiText.peer_unavailable)
            }
            val resumable = TransferRules.canResume(size, 0L, width)
            var route = DeviceKernel.startRoute(size.toInt(), if (opened.optBoolean("rtc")) 1 else 0,
                0, 0, 0, if (resumable || size == 0L) 1 else 0)
            if (route == DeviceKernel.STOP) throw TransferFailure(UiText.peer_unavailable)
            progress(0, size)
            val hash = MessageDigest.getInstance("SHA-256")
            var offset = 0L
            file.outputStream().buffered().use { output ->
                do {
                    checkActive()
                    val blocks = if (route == DeviceKernel.CENTER) {
                        val result = post("read", json("id" to id, "offset" to offset).apply {
                            if (resumable) put("resume", true)
                        })
                        listOf(PeerBlock(offset, Base64.getDecoder().decode(result.getString("data")), result.string("sha256")))
                    } else try {
                        val peer = if (route == DeviceKernel.RELAY) PeerRoute.RELAY else PeerRoute.DIRECT
                        val current = link ?: connect(id, peer).also { link = it }
                        current.readWindow(offset, TransferRules.blockCount(size, offset, if (resumable) width else 1))
                    } catch (failure: Exception) {
                        checkActive()
                        val retryable = failure !is TransferFailure || failure.retryRoute
                        route = DeviceKernel.recoverRoute(route, if (retryable) 1 else 0,
                            if (TransferRules.canResume(size, offset, width)) 1 else 0, 0, 0)
                        if (route == DeviceKernel.STOP) throw failure
                        link?.close()
                        link = null
                        continue
                    }
                    if (blocks.isEmpty()) throw TransferFailure(UiText.peer_integrity)
                    for (block in blocks) {
                        checkActive()
                        val next = TransferRules.readEnd(size, offset, block)
                        if (next < 0)
                            throw TransferFailure(UiText.peer_integrity)
                        hash.update(block.data)
                        offset = next
                        if (offset == size && block.tag != hash.digest().joinToString("") { "%02x".format(it) })
                            throw TransferFailure(UiText.peer_integrity)
                        output.write(block.data)
                        progress(offset, size)
                    }
                } while (offset < size)
            }
            return size
        } catch (e: Exception) {
            file.delete()
            throw e
        } finally {
            runCatching { link?.close() }
            runCatching { post("cancel", JSONObject().put("id", id)) }
        }
    }
}
