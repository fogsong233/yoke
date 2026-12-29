package fogsong.yoke.surface

import fogsong.yoke.core.json
import org.junit.Assert.*
import org.junit.Test

class OrderedInputTest {
    private fun packet(seq: Int, epoch: Long = 0) = json(
        "hostId" to "phone", "surfaceId" to SCREEN_ID, "leaseId" to "lease",
        "inputSeq" to seq, "geometryEpoch" to epoch,
        "input" to json("type" to "tap", "x" to 10, "y" to 20),
    )

    @Test fun rechecksQueuedCoordinatesAndSettlesStaleSequenceNumbers() {
        var epoch = 0L
        val order = OrderedInput()
        val actions = mutableListOf<Int>()
        val receipts = mutableListOf<Pair<Int, InputStatus>>()
        lateinit var first: (Boolean) -> Unit
        fun send(seq: Int, original: Long) {
            order.dispatch(packet(seq, original), { epoch }, { receipt, status ->
                receipts.add(receipt.getInt("inputSeq") to status)
            }) { _, _, done ->
                actions.add(seq)
                if (seq == 1) first = done else done(true)
            }
        }
        send(1, 0)
        send(2, 0)
        epoch = 1
        send(3, 0)
        send(4, 1)
        assertEquals(listOf(1), actions)
        first(true)
        assertEquals(listOf(1, 4), actions)
        assertEquals(listOf(1 to InputStatus.APPLIED, 2 to InputStatus.STALE,
            3 to InputStatus.STALE, 4 to InputStatus.APPLIED), receipts)
    }

    @Test fun overflowResetsTheLeaseAndClearsQueuedInput() {
        val order = OrderedInput()
        val actions = mutableListOf<Int>()
        val receipts = mutableListOf<InputStatus>()
        lateinit var first: (Boolean) -> Unit
        for (seq in 1..33) {
            order.dispatch(packet(seq), { 0L }, { _, status -> receipts.add(status) }) { _, _, done ->
                actions.add(seq)
                first = done
            }
        }
        first(true)
        assertEquals(listOf(1), actions)
        assertEquals(listOf(InputStatus.RESET), receipts)
        assertTrue(runCatching { order.accept(34) {} }.isFailure)
    }
}
