package fogsong.yoke.data

import fogsong.yoke.core.UiText
import fogsong.yoke.core.FailureCode
import fogsong.yoke.core.json
import fogsong.yoke.surface.ExecutorPeerScheduler
import fogsong.yoke.surface.PeerBlock
import fogsong.yoke.surface.PeerBlockChannel
import fogsong.yoke.surface.PeerDataChannel
import fogsong.yoke.surface.PeerRoute

import fogsong.yoke.data.download.*
import fogsong.yoke.data.model.CenterUiState
import fogsong.yoke.data.model.ProjectInfo
import fogsong.yoke.data.model.WorkspaceInfo
import fogsong.yoke.logic.markdown.FileRefMatcher
import java.io.File
import java.nio.ByteBuffer
import java.security.MessageDigest
import java.util.concurrent.TimeUnit
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], manifest = Config.NONE)
class PeerDownloadTest {
    @Test fun HTTPRouteRecoveryUsesTheDeviceCodeEvenWhenTheMessageConflicts() {
        val cases = JSONObject(File(requireNotNull(System.getProperty("yoke.device.failures"))).readText())
        for (code in FailureCode.entries) {
            val data = json("code" to code.wire, "error" to "Transfer access revoked.")
            val failure = TransferFailure.http(cases.getInt(code.wire), data)
            val retry = code in setOf(FailureCode.LINK_LOST, FailureCode.CHANNEL_LOST,
                FailureCode.RELAY_UNAVAILABLE, FailureCode.CAPACITY)
            assertEquals(code.wire, retry, failure.retryRoute)
            for (status in listOf(401, 403)) {
                val terminal = TransferFailure.http(status, data)
                assertEquals(FailureCode.DENIED, terminal.code)
                assertFalse(terminal.retryRoute)
            }
            for (status in listOf(200, 409, 410, 429, 500, 502, 503, 504)) {
                val result = TransferFailure.http(status, data)
                assertEquals("HTTP $status / ${code.wire}", retry && cases.getInt(code.wire) == status, result.retryRoute)
            }
        }
        assertEquals(FailureCode.EXPIRED, TransferFailure.http(410, null).code)
        for (code in listOf("link_lost", "capacity", "unknown")) {
            assertEquals(FailureCode.EXPIRED, TransferFailure.http(410, json("code" to code)).code)
        }
        for (code in listOf(FailureCode.CHECKSUM, FailureCode.DENIED, FailureCode.SOURCE_CHANGED)) {
            assertEquals(code, TransferFailure.http(410, json("code" to code.wire)).code)
        }
        for (status in listOf(502, 503, 504)) {
            assertTrue(TransferFailure.http(status, null).retryRoute)
            for (code in listOf("denied", "unknown", "offline", "checksum", null)) {
                assertFalse(TransferFailure.http(status, json("code" to code, "error" to "WebRTC connection lost")).retryRoute)
            }
        }
    }

    @Test fun onlyAnEmptyOrInterruptedGatewayFailureCanRetryTheOfferWithoutACode() {
        val ctx = RuntimeEnvironment.getApplication()
        val file = File(ctx.cacheDir, "gateway-" + System.nanoTime())
        val server = MockWebServer()
        server.start()
        try {
            val target = TransferTarget(server.url("/api/transfer?ws=w"), "file")
            val download = PeerDownload(ctx, OkHttpClient(), server.url("/").toString().trimEnd('/'), target,
                { _, _, _, _ -> error("No offer should succeed") }, {})
            fun checkOffer(response: MockResponse, retry: Boolean) {
                server.enqueue(MockResponse().setBody("""{"op":"open","id":"file","size":1,"rtc":true}"""))
                server.enqueue(response)
                if (retry) server.enqueue(MockResponse().setResponseCode(503).setBody("""{"code":"denied"}"""))
                server.enqueue(MockResponse().setBody("""{"op":"cancel"}"""))
                val failure = assertThrows(TransferFailure::class.java) { download.save(file) { _, _ -> } }
                if (retry) assertEquals(FailureCode.DENIED, failure.code)
                assertFalse(file.exists())
                fun request() = JSONObject(server.takeRequest(2, TimeUnit.SECONDS)!!.body.readUtf8())
                assertEquals("open", request().getString("op"))
                assertEquals("direct", request().getString("route"))
                if (retry) assertEquals("relay", request().getString("route"))
                assertEquals("cancel", request().getString("op"))
            }
            for (status in listOf(502, 503, 504)) checkOffer(MockResponse().setResponseCode(status), true)
            for (status in listOf(409, 410, 504)) {
                checkOffer(MockResponse().setResponseCode(status).setBody("""{"code":"unknown"}""")
                    .setSocketPolicy(SocketPolicy.DISCONNECT_DURING_RESPONSE_BODY), status == 504)
            }
            for (body in listOf("null", "invalid", "{}", """{"code":"unknown"}""")) {
                checkOffer(MockResponse().setResponseCode(502).setBody(body), false)
            }
        } finally {
            server.shutdown()
            file.delete()
        }
    }

    @Test fun windowsLinkAndSharedTargetKeepTheirScope() {
        val state = CenterUiState(
            workspaces = listOf(WorkspaceInfo("ws", "test", "", "host", cwd = "D:\\repo")),
            projects = listOf(ProjectInfo("p", "project", "D:/repo", "host", "ws")),
        )
        val link = FileRefMatcher.linkFileRef("D:/repo/build/test%20app.apk")!!
        assertEquals("ws" to "build/test app.apk", state.transferPath("ws", link, false))
        assertNull(state.transferPath("ws", "D:/repo2/other.apk", false))
        for (key in listOf("ws=ws", "project=p")) {
            val saved = "https://example.com/api/file/raw?$key&path=D%3A%2Frepo%2Fbuild%2Ftest+app.apk"
            val restored = TransferTarget.from(saved.toHttpUrl(), state)!!
            assertEquals("https://example.com/api/transfer?ws=ws", restored.endpoint.toString())
            assertEquals("build/test app.apk", restored.path)
        }
        val raw = "https://example.com/api/file/raw?device=d&share=s&version=v&revision=r&path=test%2Ba.apk"
        val target = TransferTarget.from(raw.toHttpUrl())!!
        assertEquals("test+a.apk", target.path)
        assertEquals("https://example.com/api/transfer?device=d&share=s&version=v&revision=r", target.endpoint.toString())
        assertNull(TransferTarget.from((raw + "&ws=other").toHttpUrl()))
    }

    private fun digest(file: File): String {
        val hash = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buf = ByteArray(65536)
            while (true) {
                val n = input.read(buf)
                if (n < 0) break
                hash.update(buf, 0, n)
            }
        }
        return hash.digest().joinToString("") { "%02x".format(it) }
    }

    @Test fun largeDownloadStreamsAndVerifiesBeforePublishing() = transfer(false)
    @Test fun raw413RetriesViaRelayAndRejectsCorruption() = transfer(true)

    @Test fun failedDirectOfferIsDroppedAndAnUnavailableTurnFallsBackToCenter() {
        val context = RuntimeEnvironment.getApplication()
        val file = File.createTempFile("fallback", ".txt", context.cacheDir)
        MockWebServer().use { server ->
            val bytes = "verified contents".toByteArray()
            val hash = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
            server.enqueue(MockResponse().setBody(json("op" to "open", "id" to "read-handle",
                "size" to bytes.size, "rtc" to true, "transferWindow" to 4).toString()))
            server.enqueue(MockResponse().setBody("""{"op":"offer"}"""))
            server.enqueue(MockResponse().setBody("""{"op":"accept"}"""))
            server.enqueue(MockResponse().setBody("""{"op":"drop"}"""))
            server.enqueue(MockResponse().setResponseCode(503).setBody("""{"code":"relay_unavailable"}"""))
            server.enqueue(MockResponse().setBody(json("op" to "read", "data" to java.util.Base64.getEncoder().encodeToString(bytes),
                "sha256" to hash).toString()))
            server.enqueue(MockResponse().setBody("""{"op":"cancel"}"""))
            val url = server.url("/api/transfer?ws=w")
            val download = PeerDownload(context, OkHttpClient(), server.url("/").toString().trimEnd('/'),
                TransferTarget(url, "file"), { _, route, _, accept ->
                    assertEquals(PeerRoute.DIRECT, route)
                    accept("answer")
                    throw java.io.IOException("ICE stalled")
                }, {})
            try {
                assertEquals(bytes.size.toLong(), download.save(file) { _, _ -> })
                assertArrayEquals(bytes, file.readBytes())
                val requests = List(7) { JSONObject(server.takeRequest(2, TimeUnit.SECONDS)!!.body.readUtf8()) }
                assertEquals(listOf("open", "offer", "accept", "drop", "offer", "read", "cancel"), requests.map { it.getString("op") })
                assertEquals("direct", requests[3].getString("route"))
                assertEquals("relay", requests[4].getString("route"))
                assertTrue(requests[5].getBoolean("resume"))
            } finally { file.delete() }
        }
    }

    @Test fun rejectsLossySizeAndWindowBeforeStartingADownload() {
        val ctx = RuntimeEnvironment.getApplication()
        val file = File(ctx.cacheDir, "invalid-peer-" + System.nanoTime())
        val server = MockWebServer()
        server.start()
        try {
            val target = TransferTarget(server.url("/api/transfer?ws=w"), "file")
            val download = PeerDownload(ctx, OkHttpClient(), server.url("/").toString().trimEnd('/'), target,
                { _, _, _, _ -> error("Unexpected peer connection") }, {})
            val invalid = listOf(1.5, "1", 4294967297L).map { json("size" to it) } +
                listOf(4294967300L, 4.5, "4", null).map { json("size" to 1, "transferWindow" to it) }
            for (fields in invalid) {
                val opened = fields.put("op", "open").put("id", "file").put("rtc", true).toString()
                server.enqueue(MockResponse().setBody(opened))
                server.enqueue(MockResponse().setBody("""{"op":"cancel"}"""))
                assertThrows(opened, TransferFailure::class.java) {
                    download.save(file) { _, _ -> error("Unexpected download progress") }
                }
                assertFalse(file.exists())
                for (op in listOf("open", "cancel")) {
                    val request = server.takeRequest(2, TimeUnit.SECONDS)!!
                    assertEquals(op, JSONObject(request.body.readUtf8()).getString("op"))
                }
            }
        } finally {
            server.shutdown()
            file.delete()
        }
    }

    private fun transfer(corrupt: Boolean) {
        val ctx = RuntimeEnvironment.getApplication()
        val dir = File(ctx.cacheDir, "peer-" + System.nanoTime()).apply { mkdirs() }
        val source = System.getenv("YOKE_DOWNLOAD_FIXTURE")?.takeUnless { corrupt }?.let { File(it) }
            ?: File(dir, "source.apk").apply { java.io.RandomAccessFile(this, "rw").use { it.setLength(RAW_LIMIT + 51) } }
        val size = source.length()
        val expected = digest(source)
        val server = MockWebServer()
        if (corrupt) server.enqueue(MockResponse().setResponseCode(413))
        val opened = json("op" to "open", "id" to "file", "size" to size, "rtc" to true)
        if (!corrupt) opened.put("transferWindow", 4)
        server.enqueue(MockResponse().setBody(opened.toString()))
        if (corrupt) server.enqueue(MockResponse().setResponseCode(502))
        for (op in listOf("offer", "accept", "drop", "cancel")) server.enqueue(MockResponse().setBody("""{"op":"$op"}"""))
        server.start()
        val origin = server.url("/").toString().trimEnd('/')
        val store = DownloadStore(ctx, { OkHttpClient() }, { origin }, dir, false, dial = { _, route, _, accept ->
            check(route == if (corrupt) PeerRoute.RELAY else PeerRoute.DIRECT)
            accept("answer")
            val input = source.inputStream()
            val timer = ExecutorPeerScheduler()
            val dc = object : PeerDataChannel {
                override val label = "transfer-v1"
                override val state = PeerDataChannel.State.OPEN
                override val bufferedAmount = 0L
                var sink: PeerDataChannel.Listener? = null
                override fun setListener(listener: PeerDataChannel.Listener?) { sink = listener }
                override fun close() = input.close()
                override fun send(data: ByteArray): Boolean {
                    val offset = input.channel.position()
                    check(ByteBuffer.wrap(data).int.toLong() == offset)
                    val length = minOf(size - offset, 262144L).toInt()
                    val last = offset + length == size
                    val header = ByteBuffer.allocate(if (last) 72 else 8).putInt(offset.toInt()).putInt(length)
                    if (last) header.put((if (corrupt) "0".repeat(64) else expected).toByteArray())
                    sink!!.onMessage(header.array(), true)
                    var remaining = length
                    while (remaining > 0) {
                        val bytes = ByteArray(minOf(remaining, 16384))
                        java.io.DataInputStream(input).readFully(bytes)
                        sink!!.onMessage(bytes, true)
                        remaining -= bytes.size
                    }
                    return true
                }
            }
            val blocks = PeerBlockChannel(dc, timer, {})
            object : DownloadLink {
                override fun read(offset: Long): PeerBlock = blocks.exchange(offset).get(2, TimeUnit.SECONDS)
                override fun close() { blocks.close(); timer.close() }
            }
        })
        try {
            val entry = store.enqueue("$origin/api/file/raw?ws=w&path=build%2Fapp.apk", "app.apk",
                size = if (corrupt) -1 else size)
            val end = System.nanoTime() + TimeUnit.SECONDS.toNanos(45)
            fun current() = store.entries.value.first { it.id == entry.id }
            while (current().isActive && System.nanoTime() < end) Thread.sleep(20)
            val result = current()
            val file = File(result.localPath!!)
            if (corrupt) {
                assertEquals(DownloadStatus.FAILED, result.status)
                assertEquals(UiText.peer_integrity, result.error)
                assertFalse(file.exists())
                assertEquals("GET", server.takeRequest().method)
            } else {
                assertEquals(result.error, DownloadStatus.COMPLETED, result.status)
                assertEquals(size, result.downloadedBytes)
                assertEquals(expected, digest(file))
            }
            val ops = if (corrupt) listOf("open", "offer", "offer", "accept", "drop", "cancel")
                else listOf("open", "offer", "accept", "drop", "cancel")
            val pages = ops.map { op ->
                val request = server.takeRequest(2, TimeUnit.SECONDS)!!
                assertEquals("/api/transfer?ws=w", request.path)
                assertEquals(origin, request.getHeader("Origin"))
                val body = JSONObject(request.body.readUtf8())
                assertEquals(op, body.getString("op"))
                if (op == "open") assertEquals("build/app.apk", body.getString("path"))
                request.getHeader("X-Agent-Team-Peer-Client")!!
            }
            assertEquals(1, pages.distinct().size)
            store.delete(entry.id)
        } finally {
            store.close()
            server.shutdown()
            dir.deleteRecursively()
        }
    }
}
