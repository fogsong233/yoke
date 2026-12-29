package fogsong.yoke.surface

import fogsong.yoke.core.decodeUtf8
import fogsong.yoke.core.json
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
internal const val DESKTOP_SIGNAL_OFFSET = 1L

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
            require(block.offset == DESKTOP_SIGNAL_OFFSET && block.tag == null && block.data.size <= 96 * 1024)
            val message = JSONObject(block.data.decodeUtf8())
            val response = withTimeout(6000) { respond(message) }.toString().toByteArray()
            require(response.size <= 96 * 1024)
            request.reply.complete(PeerBlock(DESKTOP_SIGNAL_OFFSET, response))
        } catch (error: Throwable) {
            request.reply.completeExceptionally(error)
            throw error
        }
    }

    suspend fun negotiate(offer: suspend () -> String, accept: suspend (String) -> Unit) = coroutineScope {
        check(active.compareAndSet(null, coroutineContext.job))
        try {
            exchange(10_000) { start ->
                require(start.length() == 1 && start.opt("type") == "start")
                json("type" to "offer", "sdp" to videoSdp(offer(), "recvonly"))
            }
            // The remote Portal picker can remain open while the native sender starts.
            exchange(115_000) { answer ->
                require(answer.length() == 2 && answer.opt("type") == "answer")
                accept(videoSdp(answer.requiredString("sdp", 65536), "sendonly"))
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

    private fun videoSdp(sdp: String, direction: String): String {
        require(sdp.length <= 65536 && sdp.startsWith("v=0"))
        val lines = sdp.lines()
        val media = lines.single { it.startsWith("m=") }
        require(media.matches(Regex("""m=video [1-9][0-9]* UDP/TLS/RTP/SAVPF [0-9 ]+""")))
        require("a=$direction" in lines)
        return sdp
    }
}
