package fogsong.yoke.surface

import fogsong.yoke.core.decodeUtf8
import fogsong.yoke.core.json
import fogsong.yoke.kernel.DeviceKernel
import fogsong.yoke.kernel.VideoHandshake
import fogsong.yoke.core.requiredString
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.job
import kotlinx.coroutines.withTimeout
import org.json.JSONObject
import java.util.concurrent.CompletableFuture
import java.util.concurrent.atomic.AtomicReference

// The confirmed surface channel carries the two exchanges in wire/transport/desktop-video.
// The native peer and its ICE configuration remain owned by the viewer coroutine.
internal const val DESKTOP_SIGNAL_OFFSET = DeviceKernel.VIDEO_SIGNAL_OFFSET.toLong()

internal class DesktopVideoHandshake : AutoCloseable {
    private class Request(val block: PeerBlock, val reply: CompletableFuture<PeerBlock>)
    private val requests = Channel<Request>(1, onUndeliveredElement = { it.reply.cancel(false) })
    private val active = AtomicReference<Job?>()

    fun submit(block: PeerBlock): CompletableFuture<PeerBlock> {
        val reply = CompletableFuture<PeerBlock>()
        if (requests.trySend(Request(block, reply)).isFailure) reply.cancel(false)
        return reply
    }

    private suspend fun exchange(waitMs: Long, respond: suspend (JSONObject) -> JSONObject) {
        val request = withTimeout(waitMs) { requests.receive() }
        try {
            val block = request.block
            require(block.offset == DESKTOP_SIGNAL_OFFSET && block.tag == null && block.data.size <= DeviceKernel.VIDEO_SIGNAL_LIMIT)
            val message = JSONObject(block.data.decodeUtf8())
            val response = withTimeout(6000) { respond(message) }.toString().toByteArray()
            require(response.size <= DeviceKernel.VIDEO_SIGNAL_LIMIT)
            request.reply.complete(PeerBlock(DESKTOP_SIGNAL_OFFSET, response))
        } catch (error: Throwable) {
            request.reply.completeExceptionally(error)
            throw error
        }
    }

    suspend fun negotiate(offer: suspend () -> String, accept: suspend (String) -> Unit) = coroutineScope {
        check(active.compareAndSet(null, coroutineContext.job))
        val state = VideoHandshake()
        fun advance(event: Int) = require(state.step(event) != DeviceKernel.VIDEO_INVALID)
        try {
            exchange(10_000) { start ->
                require(start.length() == 1 && start.opt("type") == "start")
                advance(DeviceKernel.VIDEO_START)
                val sdp = videoSdp(offer(), false)
                advance(DeviceKernel.VIDEO_OFFER)
                json("type" to "offer", "sdp" to sdp)
            }
            // The remote Portal picker can remain open while the native sender starts.
            exchange(115_000) { answer ->
                require(answer.length() == 2 && answer.opt("type") == "answer")
                advance(DeviceKernel.VIDEO_ANSWER)
                accept(videoSdp(answer.requiredString("sdp", 65536), true))
                advance(DeviceKernel.VIDEO_READY)
                json("type" to "ready")
            }
        } finally {
            active.set(null)
            requests.cancel()
        }
    }

    override fun close() {
        active.getAndSet(null)?.cancel()
        requests.cancel()
    }

    private fun videoSdp(sdp: String, answer: Boolean): String {
        val lines = sdp.lines()
        val media = lines.filter { it.startsWith("m=") }
        val video = media.singleOrNull()?.matches(Regex("""m=video [1-9][0-9]* UDP/TLS/RTP/SAVPF [0-9 ]+""")) == true
        require(DeviceKernel.desktopDescription(
            if (answer) 1 else 0, sdp.length, if (lines.firstOrNull() == "v=0") 1 else 0,
            media.size, if (video) 1 else 0, lines.count { it == "a=recvonly" }, lines.count { it == "a=sendonly" },
        ) == 1)
        return sdp
    }
}
