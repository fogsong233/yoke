package fogsong.yoke.surface

import fogsong.yoke.kernel.DeviceKernel as K
import fogsong.yoke.kernel.InputOrder
import fogsong.yoke.core.integer
import fogsong.yoke.core.json
import fogsong.yoke.core.requiredString
import org.json.JSONObject

// Lease-scoped, main thread only. The shared machine commits contiguous runs.
// The platform driver serializes the committed actions and rechecks permits.
internal class OrderedInput {
    private val order = InputOrder()
    private val pending = mutableMapOf<Long, (Boolean) -> Unit>()

    fun dispatch(
        request: JSONObject,
        geometry: () -> Long,
        receipt: (JSONObject, InputStatus) -> Unit,
        run: (ScreenAction, Long, (Boolean) -> Unit) -> Unit,
    ) {
        val entered = geometry()
        val original = if (request.has("geometryEpoch"))
            requireNotNull(request.integer("geometryEpoch")) { "Surface geometry changed" } else entered
        val stale = request.opt("staleGeometry") == true || original != entered
        val seq = requireNotNull(request.integer("inputSeq")) { "Missing surface input sequence" }
        val result = json(
            "type" to "surface_input_receipt", "inputSeq" to seq,
            "hostId" to request.requiredString("hostId"), "surfaceId" to SCREEN_ID,
            "leaseId" to request.requiredString("leaseId"),
        )
        fun finish(status: InputStatus) {
            if (order.closed != 0L) return
            receipt(result.put("status", status.wire), status)
            completed(seq)
        }
        val submit: (Boolean) -> Unit = submit@{ committed ->
            if (!committed) return@submit
            if (order.step(K.INPUT_CHECK, seq, original, geometry(), if (stale) 1 else 0) != K.INPUT_COMMIT) {
                finish(InputStatus.STALE)
                return@submit
            }
            runCatching {
                val action = ScreenAction.parse(requireNotNull(request.optJSONObject("input")), human = true)
                run(action, original) { ok -> finish(if (ok) InputStatus.APPLIED else InputStatus.FAILED) }
            }.onFailure { finish(InputStatus.FAILED) }
        }
        if (!accept(seq, submit)) {
            close()
            receipt(result.put("status", InputStatus.RESET.wire), InputStatus.RESET)
        }
    }

    fun accept(seq: Long, submit: (Boolean) -> Unit): Boolean {
        val action = order.step(K.INPUT_ARRIVE, seq)
        require(action != K.INPUT_REJECT) { "Invalid surface input sequence" }
        if (action == K.INPUT_OVERFLOW) return false
        pending[seq] = submit
        drain()
        return true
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
