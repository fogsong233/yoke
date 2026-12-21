package com.arteam.node.surface

import com.arteam.node.runtime.stream

import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.PixelFormat
import android.media.Image
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.os.Handler
import java.nio.ByteBuffer
import java.util.concurrent.TimeUnit
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.annotation.RealObject
import org.robolectric.shadow.api.Shadow
import org.robolectric.shadows.ShadowImageReader
import org.robolectric.shadows.ShadowLooper
import org.robolectric.util.ReflectionHelpers
import org.robolectric.util.ReflectionHelpers.ClassParameter

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], manifest = Config.NONE, shadows = [CaptureFramesTest.Reader::class, CaptureFramesTest.RgbaImage::class])
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class CaptureFramesTest {
    @Implements(ImageReader::class)
    class Reader : ShadowImageReader()

    @Implements(className = "android.media.ImageReader\$SurfaceImage", isInAndroidSdk = false)
    class RgbaImage : ShadowImageReader.ShadowSurfaceImage() {
        @RealObject private lateinit var image: Image

        @Implementation fun getPlanes(): Array<Image.Plane> {
            val stride = image.width * 4
            val pixels = ByteBuffer.allocateDirect(stride * image.height)
            val shade = (image.timestamp * 70).coerceIn(0, 255).toByte()
            repeat(image.width * image.height) {
                repeat(3) { pixels.put(shade) }
                pixels.put(255.toByte())
            }
            pixels.flip()
            val plane = Class.forName("android.media.ImageReader\$SurfaceImage\$SurfacePlane")
                .getDeclaredConstructor(image.javaClass, Int::class.javaPrimitiveType, Int::class.javaPrimitiveType, ByteBuffer::class.java)
                .apply { isAccessible = true }
                .newInstance(image, stride, 4, pixels) as Image.Plane
            return arrayOf(plane)
        }
    }

    @Test fun emitsTheNewestFrameAtTheThrottleBoundaryWithoutAnotherImageCallback() = withCapture { _, looper, draw, frames ->
        draw()
        assertEquals(1, frames.size)
        looper.idleFor(30, TimeUnit.MILLISECONDS)
        draw()
        looper.idleFor(30, TimeUnit.MILLISECONDS)
        draw()
        assertEquals(1, frames.size)
        looper.idleFor(273, TimeUnit.MILLISECONDS)
        assertEquals(1, frames.size)
        looper.idleFor(1, TimeUnit.MILLISECONDS)
        assertEquals(2, frames.size)
        assertEquals("The third image must replace the second", 210.0, shade(frames.last()), 3.0)
        looper.idleFor(1_000, TimeUnit.MILLISECONDS)
        assertEquals(2, frames.size)
    }

    @Test fun aSnapshotWaitsForAnImageAcquiredAfterTheRequest() = withCapture { capture, looper, draw, frames ->
        draw()
        assertEquals(1, frames.size)
        looper.idleFor(30, TimeUnit.MILLISECONDS)
        val snapshot = capture.snapshot(SurfaceTier.DIRECT) { true }
        looper.idle()
        assertFalse("The cached streaming frame is older than this request", snapshot.isDone)

        draw()
        val captured = requireNotNull(snapshot.get(1, TimeUnit.SECONDS))
        assertEquals(1L, captured.geometryEpoch)
        assertEquals(1, frames.size)
        looper.idleFor(304, TimeUnit.MILLISECONDS)
        assertEquals(2, frames.size)
        assertEquals("The snapshot and stream must refer to the same image", frames.last().captureSeq, captured.captureSeq)
        assertEquals(140.0, shade(captured), 3.0)
    }

    private fun shade(frame: ScreenFrame): Double {
        val bitmap = BitmapFactory.decodeByteArray(frame.data, 0, frame.data.size)
        return try {
            Color.red(bitmap.getPixel(0, 0)).toDouble()
        } finally {
            bitmap.recycle()
        }
    }

    private fun withCapture(block: (ScreenCaptureManager, ShadowLooper, () -> Unit, List<ScreenFrame>) -> Unit) {
        val context = RuntimeEnvironment.getApplication()
        val frames = mutableListOf<ScreenFrame>()
        val capture = ScreenCaptureManager(context, { _, frame -> frames.add(frame) }, { _, _ -> })
        val epoch: java.util.concurrent.atomic.AtomicLong = ReflectionHelpers.getField(capture, "epoch")
        val seq: java.util.concurrent.atomic.AtomicLong = ReflectionHelpers.getField(capture, "captureSeq")
        val active: java.util.concurrent.atomic.AtomicReference<ProjectionCapture?> = ReflectionHelpers.getField(capture, "active")
        val generation = epoch.incrementAndGet()
        val session = ProjectionCapture(context, generation, 1L, capture::isCurrent, seq::incrementAndGet,
            { _, frame -> frames.add(frame) }, {})
        active.set(session)
        val worker: Handler = ReflectionHelpers.getField(session, "worker")
        val looper = shadowOf(worker.looper)
        looper.pause()
        val metrics = displayMetrics(context)
        val reader = ImageReader.newInstance(metrics.widthPixels, metrics.heightPixels, PixelFormat.RGBA_8888, 3)
        try {
            ReflectionHelpers.setField(session, "reader", reader)
            ReflectionHelpers.setField(session, "sourceWidth", metrics.widthPixels)
            ReflectionHelpers.setField(session, "sourceHeight", metrics.heightPixels)
            ReflectionHelpers.setField(session, "projection", Shadow.newInstanceOf(MediaProjection::class.java))
            reader.setOnImageAvailableListener({ source ->
                ReflectionHelpers.callInstanceMethod<Unit>(session, "onImage", ClassParameter.from(ImageReader::class.java, source))
            }, worker)
            capture.watch("viewer", SurfaceTier.DIRECT)
            looper.idle()

            fun draw() {
                reader.surface.unlockCanvasAndPost(reader.surface.lockCanvas(null))
                looper.idle()
            }

            block(capture, looper, ::draw, frames)
        } finally {
            ReflectionHelpers.setField(session, "projection", null)
            capture.close()
            looper.idle()
        }
    }
}
