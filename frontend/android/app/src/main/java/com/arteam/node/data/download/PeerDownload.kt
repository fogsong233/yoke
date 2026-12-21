package com.arteam.node.data.download

import com.arteam.node.core.UiText
import com.arteam.node.core.json
import com.arteam.node.core.string
import com.arteam.node.runtime.http
import com.arteam.node.surface.ExecutorPeerScheduler
import com.arteam.node.surface.PEER_BLOCK_SIZE
import com.arteam.node.surface.PeerAnswer
import com.arteam.node.surface.PeerBlock
import com.arteam.node.surface.PeerBlockChannel
import com.arteam.node.surface.PeerRoute
import com.arteam.node.surface.WebRtcDataChannelAdapter

import android.content.Context
import com.arteam.node.data.model.CenterUiState
import java.io.Closeable
import java.io.File
import java.io.IOException
import java.security.MessageDigest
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

internal const val RAW_LIMIT = 10L * 1024 * 1024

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
            override fun close() = release()
        }
    } catch (e: Exception) {
        release()
        throw e
    }
}

internal class TransferFailure(message: String) : IOException(message)

// The Center only brokers signaling. File bytes travel over the ordered transfer-v1 channel.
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
        if (op != "cancel") checkActive()
        val request = Request.Builder().url(target.endpoint).header("Origin", origin)
            .header("X-Agent-Team-Peer-Client", page)
            .post(body.put("op", op).toString().toRequestBody("application/json".toMediaType())).build()
        val call = http.newCall(request)
        if (op == "cancel") call.timeout().timeout(2, TimeUnit.SECONDS)
        return call.execute().use {
            val data = runCatching { JSONObject(it.body!!.string()) }.getOrNull()
            if (!it.isSuccessful || data == null || data.optString("op") != op)
                throw TransferFailure(data?.optString("error")?.takeIf(String::isNotBlank) ?: "P2P HTTP " + it.code)
            data
        }
    }

    private fun connect(id: String, route: PeerRoute): DownloadLink {
        fun signal() = JSONObject().put("id", id).put("route", route.wire)
        val offer = post("offer", signal())
        return dial(context, route, offer) { sdp -> post("accept", signal().put("sdp", sdp)) }
    }

    fun save(file: File, progress: (Long, Long) -> Unit): Long {
        val opened = post("open", JSONObject().put("path", target.path))
        val id = opened.getString("id")
        var link: DownloadLink? = null
        try {
            val size = opened.getLong("size")
            if (size !in 0L..1073741824L || (size > 0 && !opened.optBoolean("rtc")))
                throw TransferFailure(UiText.peer_unavailable)
            progress(0, size)
            val hash = MessageDigest.getInstance("SHA-256")
            var offset = 0L
            var relay = false
            file.outputStream().buffered().use { output ->
                do {
                    checkActive()
                    val block = if (size == 0L) {
                        val empty = post("read", JSONObject().put("id", id).put("offset", 0))
                        check(empty.getString("data").isEmpty())
                        PeerBlock(0, ByteArray(0), empty.getString("sha256"))
                    } else try {
                        val current = link ?: connect(id, PeerRoute.DIRECT).also { link = it }
                        current.read(offset)
                    } catch (failure: Exception) {
                        checkActive()
                        if (relay) throw failure
                        link?.close()
                        link = null
                        relay = true
                        connect(id, PeerRoute.RELAY).also { link = it }.read(offset)
                    }
                    checkActive()
                    if (block.offset != offset || block.data.size.toLong() != minOf(size - offset, PEER_BLOCK_SIZE.toLong()))
                        throw TransferFailure(UiText.peer_integrity)
                    hash.update(block.data)
                    offset += block.data.size
                    if (offset == size && block.tag != hash.digest().joinToString("") { "%02x".format(it) })
                        throw TransferFailure(UiText.peer_integrity)
                    output.write(block.data)
                    progress(offset, size)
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
