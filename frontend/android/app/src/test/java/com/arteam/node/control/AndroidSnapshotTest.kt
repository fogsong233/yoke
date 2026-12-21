package com.arteam.node.control

import com.arteam.node.ArteamAccessibilityService
import com.arteam.node.core.json
import com.arteam.node.core.string
import com.arteam.node.surface.AccessibilityShot
import com.arteam.node.surface.AiScreenCapture
import com.arteam.node.surface.AndroidSnapshotOptions
import com.arteam.node.surface.ScreenBounds
import com.arteam.node.surface.VisualFrame
import com.arteam.node.surface.captureWithAccessibility

import android.accessibilityservice.AccessibilityService
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.ColorSpace
import android.hardware.HardwareBuffer
import android.os.Handler
import android.os.Looper
import android.view.Display
import java.util.concurrent.CompletableFuture
import java.util.concurrent.Executor
import java.util.concurrent.TimeUnit
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.shadows.ShadowAccessibilityService
import org.robolectric.util.ReflectionHelpers
import org.robolectric.util.ReflectionHelpers.ClassParameter.from

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], manifest = Config.NONE, shadows = [AndroidSnapshotTest.CaptureServiceShadow::class])
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class AndroidSnapshotTest {
    @Implements(AccessibilityService::class)
    class CaptureServiceShadow : ShadowAccessibilityService() {
        @Implementation public override fun takeScreenshot(displayId: Int, executor: Executor, callback: AccessibilityService.TakeScreenshotCallback) {
            check(displayId == Display.DEFAULT_DISPLAY)
            assertTrue(captureHidden())
            calls++
            executor.execute {
                val pixels = buffer
                if (pixels == null) callback.onFailure(AccessibilityService.ERROR_TAKE_SCREENSHOT_INTERVAL_TIME_SHORT)
                else callback.onSuccess(ReflectionHelpers.callConstructor(
                    AccessibilityService.ScreenshotResult::class.java,
                    from(HardwareBuffer::class.java, pixels),
                    from(ColorSpace::class.java, ColorSpace.get(ColorSpace.Named.SRGB)),
                    from(Long::class.javaPrimitiveType!!, 100L),
                ))
            }
        }

        companion object {
            var calls = 0
            var captureHidden: () -> Boolean = { false }
            var buffer: HardwareBuffer? = null
        }
    }

    @Test fun accessibilityClosesAnUnusableHardwareBufferBeforeFallingBack() {
        val service = Robolectric.buildService(ArteamAccessibilityService::class.java).create()
        val pixels = HardwareBuffer.create(16, 12, HardwareBuffer.RGBA_8888, 1, HardwareBuffer.USAGE_CPU_READ_RARELY)
        CaptureServiceShadow.buffer = pixels
        CaptureServiceShadow.captureHidden = { true }
        try {
            val result = captureWithAccessibility(service.get())
            shadowOf(Looper.getMainLooper()).idle()
            assertEquals(AccessibilityShot.Unavailable, result.get())
            assertTrue(pixels.isClosed)
        } finally {
            pixels.close()
            CaptureServiceShadow.buffer = null
            CaptureServiceShadow.captureHidden = { false }
            service.destroy()
        }
    }

    @Test fun nativeDefaultDisplayRetriesOnceAndRestoresTheOverlayBetweenAttempts() {
        val service = Robolectric.buildService(ArteamAccessibilityService::class.java).create()
        val main = Handler(Looper.getMainLooper())
        val looper = shadowOf(main.looper)
        val overlay = TestAiOverlay()
        CaptureServiceShadow.calls = 0
        CaptureServiceShadow.captureHidden = { overlay.hidden }
        try {
            val capture = AiScreenCapture(main, overlay, { captureWithAccessibility(service.get()) },
                { error("Throttling must not open a projection prompt") }, { error("Unexpected fallback") })
            val result = capture.capture { true }
            looper.idle()
            assertFalse(result.isDone)
            assertEquals(1, CaptureServiceShadow.calls)
            assertEquals(listOf("hidden", "restored"), overlay.captureEvents)
            looper.idleFor(374, TimeUnit.MILLISECONDS)
            assertEquals(1, CaptureServiceShadow.calls)
            looper.idleFor(1, TimeUnit.MILLISECONDS)
            assertTrue(result.isCompletedExceptionally)
            assertEquals(2, CaptureServiceShadow.calls)
            assertEquals(listOf("hidden", "restored", "hidden", "restored"), overlay.captureEvents)
        } finally {
            CaptureServiceShadow.captureHidden = { false }
            service.destroy()
        }
    }

    @Test fun accessibilityPixelsTakePriorityAndOlderOrUnavailableServicesUseProjection() {
        val main = Handler(Looper.getMainLooper())
        val looper = shadowOf(main.looper)
        for (sdk in listOf(29, 30, 34)) {
            val overlay = TestAiOverlay()
            val permission = CompletableFuture<Unit>()
            var nativeCalls = 0
            var projectionCalls = 0
            val pixels = Bitmap.createBitmap(20, 31, Bitmap.Config.ARGB_8888)
            val capture = AiScreenCapture(main, overlay, {
                assertTrue(overlay.hidden)
                nativeCalls++
                CompletableFuture.completedFuture(if (sdk == 34) AccessibilityShot.Captured(VisualFrame(pixels))
                    else AccessibilityShot.Unavailable)
            }, {
                assertFalse(overlay.hidden)
                permission
            }, {
                assertTrue(overlay.hidden)
                projectionCalls++
                CompletableFuture.completedFuture(VisualFrame(pixels, 30, 46))
            }, sdk = sdk)
            val result = capture.capture { true }
            looper.idle()
            if (sdk < 34) {
                assertFalse(result.isDone)
                assertFalse(overlay.hidden)
                permission.complete(Unit)
                looper.idle()
            }
            val frame = result.get(1, TimeUnit.SECONDS)
            assertSame(pixels, frame.bitmap)
            assertEquals(if (sdk == 34) 20 else 30, frame.sourceWidth)
            assertEquals(if (sdk >= 30) 1 else 0, nativeCalls)
            assertEquals(if (sdk < 34) 1 else 0, projectionCalls)
            assertFalse(overlay.hidden)
            pixels.recycle()
        }
    }

    @Test fun cancellationUnhidesAnInFlightCaptureAndSkipsProjection() {
        val main = Handler(Looper.getMainLooper())
        val looper = shadowOf(main.looper)
        val overlay = TestAiOverlay()
        val native = CompletableFuture<AccessibilityShot>()
        var allowed = true
        val result = AiScreenCapture(main, overlay, { native }, { error("Cancelled") }, { error("Cancelled") }).capture { allowed }
        assertTrue(overlay.hidden)
        allowed = false
        looper.idleFor(51, TimeUnit.MILLISECONDS)
        assertTrue(result.isCancelled)
        assertTrue(native.isCancelled)
        assertFalse(overlay.hidden)
    }

    @Test fun jpegAndMarksShareOriginalCoordinatesEvenWithAnIndependentVerticalRoundingFactor() {
        val pixels = Bitmap.createBitmap(201, 371, Bitmap.Config.ARGB_8888).apply { eraseColor(Color.LTGRAY) }
        try {
            fun row(id: String, area: ScreenBounds, clickable: Boolean = true) =
                AccessibleNode(id, "text", null, "View", clickable, false, true, true, false, area).wire()
            val exact = ScreenBounds(64, 102, 188, 160)
            val tree = AccessibleTree(listOf(
                row("visible", exact), row("duplicate", exact),
                row("off-screen", ScreenBounds(-30, 20, 15, 50)),
                row("label", ScreenBounds(15, 15, 20, 20), false),
            ), false)
            val full = ScreenBounds(0, 0, 601, 1_110)
            val snapshot = encodeAndroidSnapshot(full, "com.example.target", tree,
                VisualFrame(pixels, full.width, full.height), AndroidSnapshotOptions(annotate = true, maxWidth = 123))
            val json = snapshot.tree
            assertEquals("com.example.target", json.string("packageName"))
            assertEquals(601, json.getInt("width"))
            assertEquals(1_110, json.getInt("height"))
            val image = json.getJSONObject("image")
            val bytes = checkNotNull(snapshot.jpeg)
            val decoded = BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
            assertEquals(123, decoded.width)
            assertEquals(image.getInt("height"), decoded.height)
            val coords = AndroidImageCoordinates(full, decoded.width, decoded.height)
            val imageBounds = coords.imageRect(exact)
            assertEquals(exact.x.toDouble(), imageBounds.left / image.getDouble("scaleX"), 0.001)
            assertEquals(exact.y.toDouble(), imageBounds.top / image.getDouble("scaleY"), 0.001)
            val nodes = json.getJSONArray("nodes")
            assertEquals(1, nodes.getJSONObject(0).getInt("somId"))
            assertEquals(exact.wire().toString(), nodes.getJSONObject(0).getJSONObject("bounds").toString())
            assertTrue((1..3).none { nodes.getJSONObject(it).has("somId") })
            decoded.recycle()
        } finally {
            pixels.recycle()
        }
    }
}
