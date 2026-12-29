package fogsong.yoke.surface

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import org.webrtc.VideoFrame
import org.webrtc.VideoSink
import kotlin.math.abs

internal data class VideoLayout(val width: Int, val height: Int, val epoch: Long) {
    fun matches(w: Int, h: Int, expectedEpoch: Long): Boolean =
        epoch == expectedEpoch && w > 0 && h > 0 && width > 0 && height > 0 &&
            abs(width.toLong() * h - height.toLong() * w) <= 2L * maxOf(w, h)
}

/** Only size changes cross into Compose. Decoded buffers stay on WebRTC's render path. */
internal class SurfaceVideo(private val epoch: () -> Long) : VideoSink, AutoCloseable {
    private val current = MutableStateFlow<VideoLayout?>(null)
    val layout = current.asStateFlow()
    private var sink: VideoSink? = null
    private var waiting: VideoFrame? = null
    private var closed = false
    private var lastFrameNanos = 0L

    @Synchronized
    fun receivedFrame() = lastFrameNanos != 0L

    @Synchronized
    fun stalled(started: Long, now: Long = System.nanoTime()): Boolean {
        return if (lastFrameNanos == 0L) now - started >= 18_000_000_000L
        else now - lastFrameNanos >= 6_500_000_000L
    }

    @Synchronized
    override fun onFrame(frame: VideoFrame) {
        if (closed) return
        lastFrameNanos = System.nanoTime()
        val size = VideoLayout(frame.rotatedWidth, frame.rotatedHeight, epoch())
        current.value = size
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
