package fogsong.yoke.surface

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import org.webrtc.VideoFrame
import org.webrtc.VideoSink
import fogsong.yoke.kernel.DeviceKernel

internal data class VideoLayout(val width: Int, val height: Int, val epoch: Long, val padded: Boolean = false) {
    fun matches(w: Int, h: Int, expectedEpoch: Long): Boolean =
        epoch == expectedEpoch && DeviceKernel.frameCompatible(width, height, w, h, if (padded) 1 else 0) == 1
}

/** Only size changes cross into Compose. Decoded buffers stay on WebRTC's render path. */
internal class SurfaceVideo(
    private val onFirstFrame: () -> Unit = {},
    private val source: () -> VideoLayout?,
) : VideoSink, AutoCloseable {
    private val current = MutableStateFlow<VideoLayout?>(null)
    val layout = current.asStateFlow()
    private var sink: VideoSink? = null
    private var waiting: VideoFrame? = null
    private var closed = false
    private var lastFrameNanos = 0L
    @Volatile var incompatible = false
        private set

    @Synchronized
    fun receivedFrame() = lastFrameNanos != 0L

    @Synchronized
    fun stalled(started: Long, now: Long = System.nanoTime()): Boolean {
        return if (lastFrameNanos == 0L) now - started >= 18_000_000_000L
        else now - lastFrameNanos >= DeviceKernel.VIDEO_STALL_MS * 1_000_000L
    }

    @Synchronized
    override fun onFrame(frame: VideoFrame) {
        if (closed) return
        val expected = source() ?: return
        val size = VideoLayout(frame.rotatedWidth, frame.rotatedHeight, expected.epoch, expected.padded)
        incompatible = !size.matches(expected.width, expected.height, expected.epoch)
        if (incompatible) {
            waiting?.release()
            waiting = null
            current.value = null
            return
        }
        val first = lastFrameNanos == 0L
        lastFrameNanos = System.nanoTime()
        current.value = size
        if (first) onFirstFrame()
        val output = sink
        if (output != null) {
            output.onFrame(frame)
        } else {
            // A static desktop can produce its only frame before AndroidView mounts.
            frame.retain()
            waiting?.release()
            waiting = frame
        }
    }

    @Synchronized
    fun attach(output: VideoSink) {
        if (closed) return
        sink = output
        waiting?.let {
            waiting = null
            try { output.onFrame(it) } finally { it.release() }
        }
    }

    @Synchronized
    fun detach(output: VideoSink) {
        if (sink === output) sink = null
    }

    @Synchronized
    fun imageReceived() {
        // Ignore delayed startup JPEGs while decoded video is still arriving.
        if (current.value == null || System.nanoTime() - lastFrameNanos < 500_000_000L) return
        waiting?.release()
        waiting = null
        current.value = null
    }

    @Synchronized
    override fun close() {
        closed = true
        sink = null
        waiting?.release()
        waiting = null
        current.value = null
    }
}
