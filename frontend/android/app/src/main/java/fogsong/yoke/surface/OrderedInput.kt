package fogsong.yoke.surface

import fogsong.yoke.kernel.DeviceKernel as K
import fogsong.yoke.kernel.InputOrder

// Lease-scoped, main thread only. The shared machine commits contiguous runs.
// The platform driver serializes the committed actions and rechecks permits.
internal class OrderedInput {
    private val order = InputOrder()
    private val pending = mutableMapOf<Long, (Boolean) -> Unit>()

    fun accept(seq: Long, submit: (Boolean) -> Unit) {
        val before = order.through
        require(order.step(K.INPUT_ARRIVE, seq) != K.INPUT_REJECT) { "Invalid surface input sequence" }
        pending[seq] = submit
        for (n in (before + 1)..order.through) pending.remove(n)?.invoke(true)
    }

    fun close() {
        order.step(K.INPUT_REVOKE)
        val canceled = pending.values.toList()
        pending.clear()
        canceled.forEach { it(false) }
    }
}
