package fogsong.yoke.surface

import fogsong.yoke.kernel.DeviceKernel as K
import fogsong.yoke.kernel.InputOrder

// Lease-scoped, main thread only. The shared machine commits contiguous runs.
// The platform driver serializes the committed actions and rechecks permits.
internal class OrderedInput {
    private val order = InputOrder()
    private val pending = mutableMapOf<Long, (Boolean) -> Unit>()

    fun accept(seq: Long, submit: (Boolean) -> Unit) {
        require(order.step(K.INPUT_ARRIVE, seq) != K.INPUT_REJECT) { "Invalid surface input sequence" }
        pending[seq] = submit
        drain()
    }

    fun completed(seq: Long) {
        if (order.step(K.INPUT_DONE, seq) == K.INPUT_COMMIT) drain()
    }

    private fun drain() {
        if (order.step(K.INPUT_TAKE) == K.INPUT_COMMIT) {
            checkNotNull(pending.remove(order.running)).invoke(true)
        }
    }

    fun close() {
        order.step(K.INPUT_REVOKE)
        val canceled = pending.values.toList()
        pending.clear()
        canceled.forEach { it(false) }
    }
}
