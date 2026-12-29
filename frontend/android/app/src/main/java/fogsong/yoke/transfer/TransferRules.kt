package fogsong.yoke.transfer

import fogsong.yoke.kernel.DeviceKernel
import fogsong.yoke.surface.PeerBlock

// Never truncate a peer-supplied Long to a valid offset at the JNI boundary.
private fun Long.checked(): Int = if (this in 0..Int.MAX_VALUE.toLong()) toInt() else -1

internal object TransferRules {
    val limit = DeviceKernel.fileLimit().toLong()

    fun readLength(size: Long, offset: Long): Int {
        val end = DeviceKernel.windowEnd(size.checked(), offset.checked(), 1)
        require(end >= 0) { "Invalid transfer window" }
        return (end - offset).toInt()
    }

    fun blockCount(size: Long, offset: Long, width: Int): Int =
        DeviceKernel.blockCount(size.checked(), offset.checked(), width).also {
            require(it > 0) { "Invalid transfer window" }
        }

    fun writeEnd(size: Long, cursor: Long, offset: Long, bytes: Int): Long =
        DeviceKernel.writeEnd(size.checked(), cursor.checked(), offset.checked(), bytes).toLong()

    fun readEnd(size: Long, cursor: Long, block: PeerBlock): Long =
        DeviceKernel.readEnd(size.checked(), cursor.checked(), 1, block.offset.checked(),
            block.data.size, if (block.tag == null) 0 else 1).toLong()

    fun validAck(expected: Long, reply: PeerBlock): Boolean =
        DeviceKernel.validAck(expected.checked(), reply.offset.checked(), reply.data.size,
            if (reply.tag == null) 0 else 1) == 1

    fun canResume(size: Long, cursor: Long, width: Int): Boolean =
        DeviceKernel.resumeOffset(size.checked(), cursor.checked(), width, DeviceKernel.maxWindow()) >= 0
}
