package com.arteam.node

import android.accessibilityservice.AccessibilityService
import android.os.Handler
import android.os.Looper
import android.view.accessibility.AccessibilityNodeInfo
import java.util.concurrent.TimeUnit
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.shadow.api.Shadow
import org.robolectric.shadows.ShadowAccessibilityService
import org.robolectric.util.ReflectionHelpers

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], manifest = Config.NONE, shadows = [ControlDispatchTest.ControlServiceShadow::class])
@Suppress("DEPRECATION")
class ControlDispatchTest {
    @Implements(AccessibilityService::class)
    class ControlServiceShadow : ShadowAccessibilityService() {
        var root: AccessibilityNodeInfo? = null
        var focus: AccessibilityNodeInfo? = null
        var onRoot: () -> Unit = {}
        var onFocus: () -> Unit = {}

        @Implementation fun getRootInActiveWindow(): AccessibilityNodeInfo? {
            onRoot()
            return root?.let(AccessibilityNodeInfo::obtain)
        }

        @Implementation fun findFocus(focusType: Int): AccessibilityNodeInfo? {
            onFocus()
            return focus
        }
    }

    @Test fun stopsAStationarySwipeAtTheFirstSegmentAfterRevocation() {
        val controller = Robolectric.buildService(ArteamAccessibilityService::class.java).create()
        try {
            val service = controller.get()
            val shadow = Shadow.extract<ControlServiceShadow>(service)
            shadow.setCanDispatchGestures(true)
            var allowed = true
            val point = ScreenPoint(40f, 50f)
            val result = service.gesture(point, point, 2_000) { allowed }
            val first = shadow.gesturesDispatched.single()
            assertEquals(50L, first.description().getStroke(0).duration)
            assertTrue(first.description().getStroke(0).willContinue())

            allowed = false
            first.callback().onCompleted(first.description())
            val released = shadow.gesturesDispatched.last()
            assertEquals(2, shadow.gesturesDispatched.size)
            assertEquals(1L, released.description().getStroke(0).duration)
            assertFalse(released.description().getStroke(0).willContinue())
            released.callback().onCompleted(released.description())
            assertFalse(result.get(1, TimeUnit.SECONDS))
        } finally {
            controller.destroy()
        }
    }

    @Test fun rechecksConnectionAfterResolvingTheFocusedNode() = withDriver { driver, shadow, permit ->
        val field = AccessibilityNodeInfo.obtain().apply {
            isEnabled = true
            isEditable = true
            text = "existing"
        }
        shadow.focus = field
        var connected = true
        shadow.onFocus = { connected = false }
        shadowOf(field).setOnPerformActionListener { _, _ -> true }

        val result = driver.act(permit, ScreenAction.Text(null, "side effect")) { connected }
        shadowOf(Looper.getMainLooper()).idle()

        assertFalse(result.get(1, TimeUnit.SECONDS))
        assertTrue(shadowOf(field).performedActions.isEmpty())
    }

    @Test fun rechecksConnectionAfterResolvingTheWindowBeforeAGlobalKey() = withDriver { driver, shadow, permit ->
        var connected = true
        shadow.onRoot = { connected = false }
        val result = driver.act(permit, ScreenAction.Key("home")) { connected }
        shadowOf(Looper.getMainLooper()).idle()

        assertFalse(result.get(1, TimeUnit.SECONDS))
        assertTrue(shadow.globalActionsPerformed.isEmpty())
    }

    @Test fun skipsSelectionIfControlIsRevokedDuringTextDispatch() = withDriver { driver, shadow, permit ->
        val field = AccessibilityNodeInfo.obtain().apply {
            isEnabled = true
            isEditable = true
            text = "existing"
        }
        shadow.focus = field
        var connected = true
        shadowOf(field).setOnPerformActionListener { _, _ ->
            connected = false
            true
        }

        val result = driver.act(permit, ScreenAction.Text(null, "change")) { connected }
        shadowOf(Looper.getMainLooper()).idle()

        assertTrue(result.get(1, TimeUnit.SECONDS))
        assertEquals(listOf(AccessibilityNodeInfo.ACTION_SET_TEXT), shadowOf(field).performedActions)
    }

    private fun withDriver(block: (AndroidDriver, ControlServiceShadow, LeasePermit) -> Unit) {
        val controller = Robolectric.buildService(ArteamAccessibilityService::class.java).create()
        val service = controller.get()
        val capture = ScreenCaptureManager(service, { _, _ -> }, { _, _ -> })
        try {
            ReflectionHelpers.callInstanceMethod<Unit>(service, "onServiceConnected")
            val shadow = Shadow.extract<ControlServiceShadow>(service).apply {
                root = AccessibilityNodeInfo.obtain().apply { packageName = "com.example.screen" }
            }
            val leases = ControlLeases({ 0L })
            val permit = leases.grant("page", LeaseHolder.HUMAN, null, 10_000).permit
            val driver = AndroidDriver(service, Handler(Looper.getMainLooper()), leases, capture,
                EmergencyOverlay(service) {}, { false }, {})
            block(driver, shadow, permit)
        } finally {
            capture.close()
            controller.destroy()
        }
    }
}
