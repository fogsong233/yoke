package fogsong.yoke.surface

import android.content.Context
import android.graphics.SurfaceTexture
import android.view.TextureView
import org.webrtc.EglBase
import org.webrtc.EglRenderer
import org.webrtc.GlRectDrawer
import org.webrtc.VideoFrame
import org.webrtc.VideoSink
import java.util.concurrent.CountDownLatch

internal class TextureVideoView(context: Context, private val video: SurfaceVideo) :
    TextureView(context), TextureView.SurfaceTextureListener, VideoSink {
    private val renderer = EglRenderer("SurfaceTexture")

    init {
        renderer.init(PeerAnswer.renderContext, EglBase.CONFIG_PLAIN, GlRectDrawer())
        surfaceTextureListener = this
    }

    override fun onFrame(frame: VideoFrame) = renderer.onFrame(frame)

    override fun onSurfaceTextureAvailable(surface: SurfaceTexture, width: Int, height: Int) {
        onSurfaceTextureSizeChanged(surface, width, height)
        renderer.createEglSurface(surface)
        video.attach(this)
    }

    override fun onSurfaceTextureSizeChanged(surface: SurfaceTexture, width: Int, height: Int) {
        if (height > 0) renderer.setLayoutAspectRatio(width.toFloat() / height)
    }

    override fun onSurfaceTextureDestroyed(surface: SurfaceTexture): Boolean {
        video.detach(this)
        // TextureView can reclaim its producer as soon as this returns.
        val released = CountDownLatch(1)
        renderer.releaseEglSurface(released::countDown)
        org.webrtc.ThreadUtils.awaitUninterruptibly(released)
        return true
    }

    override fun onSurfaceTextureUpdated(surface: SurfaceTexture) = Unit

    fun dispose() {
        video.detach(this)
        surfaceTextureListener = null
        renderer.release()
    }
}
