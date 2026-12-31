package fogsong.yoke.surface

import fogsong.yoke.core.json
import fogsong.yoke.kernel.DeviceKernel
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.webrtc.VideoFrame

class DesktopVideoTest {
    private val video = "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n"
    private val offer = video + "a=recvonly\r\n"
    private val answer = video + "a=sendonly\r\n"
    private val start = block(json("type" to "start"))

    private fun block(body: JSONObject) = PeerBlock(1, body.toString().toByteArray())

    @Test fun aCachedLayoutCannotHideAStalledStream() {
        val video = SurfaceVideo { VideoLayout(1920, 1080, 4L) }
        val started = System.nanoTime()
        assertFalse(video.stalled(started, started + 17_000_000_000L))
        assertTrue(video.stalled(started, started + 18_000_000_000L))
        var retained = 0
        val frame = VideoFrame(object : VideoFrame.Buffer {
            override fun getWidth() = 640
            override fun getHeight() = 360
            override fun retain() { retained++ }
            override fun release() { retained-- }
            override fun toI420(): VideoFrame.I420Buffer = error("unexpected conversion")
            override fun cropAndScale(x: Int, y: Int, w: Int, h: Int, outW: Int, outH: Int): VideoFrame.Buffer =
                error("unexpected resize")
        }, 0, 1L)
        video.onFrame(frame)
        val decoded = System.nanoTime()
        assertEquals(VideoLayout(640, 360, 4), video.layout.value)
        assertTrue(video.receivedFrame())
        assertFalse(video.stalled(started, decoded))
        assertTrue(video.stalled(started, decoded + 6_500_000_000L))
        assertEquals(1, retained)
        video.close()
        video.onFrame(frame)
        assertEquals(0, retained)
        assertNull(video.layout.value)
    }

    @Test fun mismatchedFramesCannotSuppressSnapshotsOrResetTheRetryDeadline() {
        val video = SurfaceVideo { VideoLayout(1920, 1980, 7L) }
        val started = System.nanoTime()
        var height = 970
        val width = DeviceKernel.videoExtent(1920, 1980, 0, 31, 0)
        val frame = VideoFrame(object : VideoFrame.Buffer {
            override fun getWidth() = width
            override fun getHeight() = height
            override fun retain() {}
            override fun release() {}
            override fun toI420(): VideoFrame.I420Buffer = error("unexpected conversion")
            override fun cropAndScale(x: Int, y: Int, w: Int, h: Int, outW: Int, outH: Int): VideoFrame.Buffer =
                error("unexpected resize")
        }, 0, 1L)
        repeat(4) { video.onFrame(frame) }
        assertTrue(video.incompatible)
        assertNull(video.layout.value)
        assertFalse(video.receivedFrame())
        assertTrue(video.stalled(started, started + 18_000_000_000L))
        assertEquals(944, width)
        height = DeviceKernel.videoExtent(1920, 1980, 0, 31, 1)
        assertEquals(974, height)
        video.onFrame(frame)
        assertTrue(video.receivedFrame())
        assertEquals(VideoLayout(944, 974, 7L), video.layout.value)
        assertFalse(video.incompatible)
        assertFalse(video.layout.value!!.matches(1920, 1980, 8L))
        height = 970
        repeat(3) { video.onFrame(frame) }
        assertTrue(video.stalled(started, System.nanoTime() + 6_500_000_000L))
        assertNull(video.layout.value)
        video.close()
    }

    @Test fun exchangesOneOfferAndAnswerOnTheConfirmedChannel() = runBlocking {
        val handshake = DesktopVideoHandshake()
        var accepted: String? = null
        val pending = handshake.submit(start)
        val job = launch(start = CoroutineStart.UNDISPATCHED) {
            handshake.negotiate({ offer }, { accepted = it })
        }
        val sent = pending.getNow(null)
        assertEquals(1L, sent.offset)
        val payload = JSONObject(String(sent.data))
        assertEquals("offer", payload.getString("type"))
        assertEquals(offer, payload.getString("sdp"))
        val ready = handshake.submit(block(json("type" to "answer", "sdp" to answer)))
        job.join()
        assertEquals(answer, accepted)
        assertEquals(block(json("type" to "ready")), ready.getNow(null))
        assertTrue(handshake.submit(start).isCancelled)
    }

    @Test fun rejectsInvalidStartBeforeCreatingAReceiver() = runBlocking {
        for (message in listOf(
            start.copy(offset = 0),
            start.copy(tag = "1".repeat(64)),
            start.copy(data = ByteArray(96 * 1024 + 1)),
            block(json("type" to "start", "servers" to "unexpected")),
            block(json("type" to "answer", "sdp" to answer)),
        )) {
            val handshake = DesktopVideoHandshake()
            val sent = handshake.submit(message)
            val result = runCatching { handshake.negotiate({ error("unexpected offer") }, {}) }
            assertTrue(result.exceptionOrNull() is IllegalArgumentException)
            assertTrue(sent.isCompletedExceptionally)
        }
    }

    @Test fun rejectsAdditionalMediaAndWrongDirectionBeforeApplyingTheAnswer() = runBlocking {
        for (sdp in listOf(offer, answer + "m=audio 9 UDP/TLS/RTP/SAVPF 111\r\n",
            answer + "m=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n", answer + " ".repeat(65536))) {
            val handshake = DesktopVideoHandshake()
            val sent = handshake.submit(start)
            val job = launch(start = CoroutineStart.UNDISPATCHED) {
                val result = runCatching { handshake.negotiate({ offer }, { error("unexpected answer") }) }
                assertTrue(result.exceptionOrNull() is IllegalArgumentException)
            }
            assertTrue(sent.isDone)
            val reply = handshake.submit(block(json("type" to "answer", "sdp" to sdp)))
            job.join()
            assertTrue(reply.isCompletedExceptionally)
        }
    }

    @Test fun closingTheControlChannelInterruptsIceGathering() = runBlocking {
        val handshake = DesktopVideoHandshake()
        val gathering = CompletableDeferred<String>()
        val sent = handshake.submit(start)
        val job = launch(start = CoroutineStart.UNDISPATCHED) {
            handshake.negotiate({ gathering.await() }, { error("unexpected answer") })
        }
        handshake.close()
        job.join()
        gathering.complete(offer)
        assertTrue(job.isCancelled)
        assertTrue(sent.isCancelled)
    }

    @Test fun closingTheControlChannelCancelsThePendingAnswer() = runBlocking {
        val handshake = DesktopVideoHandshake()
        val sent = handshake.submit(start)
        val job = launch(start = CoroutineStart.UNDISPATCHED) {
            handshake.negotiate({ offer }, { error("unexpected answer") })
        }
        assertTrue(sent.isDone)
        handshake.close()
        job.join()
        assertTrue(job.isCancelled)
        assertTrue(handshake.submit(block(json("type" to "answer", "sdp" to answer))).isCancelled)
    }

    @Test fun mixedChannelsOnlyCommitContiguousInputUntilRevoked() {
        val order = OrderedInput()
        val seen = mutableListOf<String>()
        order.accept(2) { if (it) seen.add("enter") }
        assertTrue(seen.isEmpty())
        order.accept(1) { if (it) seen.add("paste") }
        assertEquals(listOf("paste"), seen)
        order.completed(1)
        order.accept(3) { seen.add(if (it) "stale" else "cleared") }
        order.close()
        order.completed(2)
        assertEquals(listOf("paste", "enter", "cleared"), seen)
        assertTrue(runCatching { order.accept(3) {} }.isFailure)
    }
}
