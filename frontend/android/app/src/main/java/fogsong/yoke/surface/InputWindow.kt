package fogsong.yoke.surface

import android.os.Handler
import fogsong.yoke.core.integer
import fogsong.yoke.core.string
import fogsong.yoke.kernel.DeviceKernel as K
import fogsong.yoke.kernel.InputSender
import org.json.JSONObject

internal enum class InputStatus(val wire: String) {
    APPLIED("applied"), STALE("stale"), FAILED("failed"), RESET("reset")
}

internal class InputWindow(
    val host: String,
    val surface: String,
    val lease: String,
    private val main: Handler,
    private val send: (JSONObject) -> Boolean,
    private val reset: () -> Unit,
) {
    private val sender = InputSender()
    private val queue = ArrayDeque<JSONObject>()
    private val timeout = Runnable { if (sender.closed == 0L) reset() }

    fun submit(packet: JSONObject): Boolean = when (sender.step(K.INPUT_READY, queue.size.toLong())) {
        K.INPUT_COMMIT -> write(packet)
        K.INPUT_HOLD -> { queue.addLast(packet); true }
        K.INPUT_OVERFLOW -> { reset(); false }
        else -> false
    }

    fun receipt(message: JSONObject) {
        if (sender.closed != 0L || message.string("hostId") != host ||
            message.string("surfaceId") != surface || message.string("leaseId") != lease) return
        val status = InputStatus.entries.find { it.wire == message.string("status") } ?: return
        if (status == InputStatus.RESET) return reset()
        if (sender.step(K.INPUT_ACK, message.integer("inputSeq") ?: return) != K.INPUT_COMMIT) return
        main.removeCallbacks(timeout)
        if (sender.through > sender.completed) main.postDelayed(timeout, K.INPUT_TIMEOUT_MS.toLong())
        while (queue.isNotEmpty() && sender.step(K.INPUT_READY) == K.INPUT_COMMIT) {
            if (!write(queue.removeFirst())) return reset()
        }
    }

    private fun write(packet: JSONObject): Boolean {
        val seq = sender.through + 1
        if (!send(packet.put("inputSeq", seq))) return false
        if (sender.step(K.INPUT_SENT, seq) != K.INPUT_COMMIT) return false
        if (seq == sender.completed + 1) main.postDelayed(timeout, K.INPUT_TIMEOUT_MS.toLong())
        return true
    }

    fun close() {
        main.removeCallbacks(timeout)
        sender.step(K.INPUT_REVOKE)
        queue.clear()
    }
}
