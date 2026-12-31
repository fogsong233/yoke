package fogsong.yoke.control

import fogsong.yoke.ProjectionPromptNotification
import fogsong.yoke.ProjectionRequestActivity
import fogsong.yoke.RemoteConsentActivity
import fogsong.yoke.RemoteControlNotification
import fogsong.yoke.core.CenterConfig
import fogsong.yoke.core.NodeIpc
import fogsong.yoke.core.PairingDraft
import fogsong.yoke.core.RECOMMENDED_CENTER
import fogsong.yoke.surface.CenterLeaseOffer
import fogsong.yoke.surface.ScreenBounds
import fogsong.yoke.surface.ScreenPoint

import android.app.Notification
import android.app.Activity
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Intent
import android.content.pm.ActivityInfo
import fogsong.yoke.ui.screens.surface.RemoteOrientation
import android.view.WindowManager
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], manifest = Config.NONE)
class ScreenPromptTest {
    @Test fun remoteOrientationRestoresThePreviousActivityOrientation() {
        val controller = Robolectric.buildActivity(Activity::class.java).create()
        try {
            val activity = controller.get()
            activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_USER
            val orientation = RemoteOrientation(activity)
            orientation.toggle()
            assertEquals(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE, activity.requestedOrientation)
            orientation.restore()
            assertEquals(ActivityInfo.SCREEN_ORIENTATION_USER, activity.requestedOrientation)
        } finally {
            controller.destroy()
        }
    }

    @Test fun overlaySeparatesStopFromTouchTransparentCuesAndRestoresAfterCancellation() {
        val context = RuntimeEnvironment.getApplication()
        org.robolectric.shadows.ShadowSettings.setCanDrawOverlays(true)
        var stopped = false
        val overlay = EmergencyOverlay(context) { stopped = true }
        try {
            overlay.render(AiControlUiState(AiControlPhase.WAITING_CONSENT, intent = "Open weather"))
            fun field(name: String) = overlay.javaClass.getDeclaredField(name).apply { isAccessible = true }.get(overlay) as android.view.View
            val cues = field("cues")
            val flags = (cues.layoutParams as WindowManager.LayoutParams).flags
            val mask = WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
            assertEquals(mask, flags and mask)
            val panel = field("capsule")
            val stop = field("view")
            shadowOf(android.os.Looper.getMainLooper()).idleFor(120, java.util.concurrent.TimeUnit.MILLISECONDS)
            panel.measure(android.view.View.MeasureSpec.makeMeasureSpec(320, 1073741824),
                android.view.View.MeasureSpec.makeMeasureSpec(64, 1073741824))
            panel.layout(0, 0, 320, 64)
            assertTrue("attached=" + stop.isAttachedToWindow + " shown=" + stop.isShown + " laid=" + stop.isLaidOut, overlay.ready())
            assertEquals(stop.width, overlay.stopRegion()?.width)
            assertTrue(stop.width < panel.width)
            assertEquals(panel.width, overlay.interactionRegion()?.width)
            val point = ScreenPoint(20f, 10f)
            cues.layout(0, 0, 320, 500)
            val canvas = android.graphics.Canvas(android.graphics.Bitmap.createBitmap(320, 500, android.graphics.Bitmap.Config.ARGB_8888))
            for (target in listOf(AiVisualTarget.Point(point), AiVisualTarget.Bounds(ScreenBounds(0, 0, 48, 48)),
                AiVisualTarget.Path(point, ScreenPoint(310f, 490f)), AiVisualTarget.Pinch(point, 40f, 80f))) {
                overlay.render(AiControlUiState(AiControlPhase.ACTING, intent = "Open", cue = AiVisualCue(target, "Open", "Done", 350)))
                cues.draw(canvas)
                overlay.render(AiControlUiState(afterTip = "Done"))
                cues.draw(canvas)
            }
            val capture = overlay.withOverlayHidden { java.util.concurrent.CompletableFuture<Unit>() }
            assertFalse(overlay.ready())
            assertFalse(cues.isShown)
            assertFalse(panel.isShown)
            capture.cancel(false)
            assertTrue(overlay.ready())
            assertTrue(cues.isShown)
            stop.performClick()
            assertTrue(stopped)
        } finally {
            overlay.hide()
            org.robolectric.shadows.ShadowSettings.setCanDrawOverlays(false)
        }
    }

    @Test fun pairingDraftRetainsEditsThroughStatusUpdatesAndResetsOnNewSavedConfig() {
        val draft = PairingDraft()
        val config = CenterConfig(null, "android", "Phone", "")
        draft.sync(config)
        assertTrue(draft.editing)
        assertEquals(RECOMMENDED_CENTER, draft.url)
        draft.token = "X".repeat(43)
        draft.name = "Phone 1"
        draft.sync(config.copy())
        assertEquals("Phone 1", draft.name)
        val saved = CenterConfig.parse(draft.wire())
        assertTrue(saved.configured)
        draft.sync(saved)
        assertFalse(draft.editing)
        draft.sync(saved.copy(id = "another", token = "Y".repeat(43)))
        assertEquals("another", draft.id)
        assertEquals("Y".repeat(43), draft.token)
    }

    @Test fun expiredCancelledAndReplacedRequestsCannotBeApproved() {
        val slot = PromptSlot()
        val original = ScreenPrompt("one", "https://example.org", 51)
        slot.show(original)
        assertEquals(original, slot.match("one", 50))
        assertNull(slot.match("one", 51))
        slot.show(original.copy(token = "two"))
        assertNull(slot.match("one", 50))
        assertNotNull(slot.match("two", 50))
        slot.clear()
        assertNull(slot.match("two", 50))
    }

    @Test fun projectionReviewUsesSecureWindowAndNeverLaunchesSystemDialogBeforeConfirmation() {
        val context = RuntimeEnvironment.getApplication()
        shadowOf(context).grantPermissions(android.Manifest.permission.POST_NOTIFICATIONS)
        val manager = context.getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(NotificationChannel("arteam-projection", "Previous", NotificationManager.IMPORTANCE_LOW))
        val notice = ProjectionPromptNotification(context)
        try {
            val token = notice.begin("https://center.example", ai = false)
            assertTrue(notice.show(token))
            val notification = manager.activeNotifications.single().notification
            assertAlert(manager, notification, "arteam-projection")
            assertEquals("https://center.example", notification.extras.getCharSequence(android.app.Notification.EXTRA_TEXT))
            assertEquals(NodeIpc.PROJECTION_DENIED, shadowOf(notification.deleteIntent).savedIntent.action)
            val review = shadowOf(notification.contentIntent).savedIntent
            assertEquals(token, review.getStringExtra("token"))
            val controller = Robolectric.buildActivity(ProjectionRequestActivity::class.java, review).create()
            try {
                val activity = controller.get()
                assertTrue(activity.window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE != 0)
                assertTrue(activity.window.decorView.filterTouchesWhenObscured)
                assertNull(shadowOf(activity).nextStartedActivity)
                val duplicate = Robolectric.buildActivity(ProjectionRequestActivity::class.java, review).create()
                try { assertTrue(duplicate.get().isFinishing) } finally { duplicate.destroy() }
                assertTrue(notice.accepts(token))
                assertNull(shadowOf(context).nextStartedService)
                activity.finish()
            } finally {
                controller.destroy()
            }
            val cancelled = shadowOf(context).nextStartedService
            assertEquals(NodeIpc.PROJECTION_DENIED, cancelled.action)
            assertEquals(token, cancelled.getStringExtra("token"))
            notice.dismiss()
            assertFalse(notice.accepts(token))
            assertTrue(manager.activeNotifications.isEmpty())
            val stale = Robolectric.buildActivity(ProjectionRequestActivity::class.java, review).create()
            try {
                assertTrue(stale.get().isFinishing)
                assertNull(shadowOf(stale.get()).nextStartedActivity)
            } finally {
                stale.destroy()
            }
        } finally {
            notice.dismiss()
        }
    }

    @Test fun notificationPermissionDoesNotDecideThePendingScreenRequest() {
        val context = RuntimeEnvironment.getApplication()
        val manager = context.getSystemService(NotificationManager::class.java)
        shadowOf(context).denyPermissions(android.Manifest.permission.POST_NOTIFICATIONS)
        val projection = ProjectionPromptNotification(context)
        val control = RemoteControlNotification(context)
        try {
            val token = projection.begin("https://center.example", ai = false)
            assertFalse(projection.show(token))
            assertTrue(projection.accepts(token))
            val offer = CenterLeaseOffer("lease", LeaseHolder.HUMAN, null, 45_000)
            assertFalse(control.show("control", offer, "https://center.example"))
            assertEquals("control", control.remoteToken)
            assertTrue(manager.activeNotifications.isEmpty())
        } finally {
            projection.dismiss()
            control.dismiss()
        }
    }

    @Test fun controlNotificationWithdrawalInvalidatesSavedReviewIntentAndDeniesOnSwipe() {
        val context = RuntimeEnvironment.getApplication()
        shadowOf(context).grantPermissions(android.Manifest.permission.POST_NOTIFICATIONS)
        val manager = context.getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(NotificationChannel("arteam-control", "Previous", NotificationManager.IMPORTANCE_LOW))
        val notice = RemoteControlNotification(context)
        try {
            val offer = CenterLeaseOffer("offer", LeaseHolder.HUMAN, "private-workspace", 45_000)
            assertTrue(notice.show("request", offer, "https://center.example"))
            val notification = manager.activeNotifications.single().notification
            assertAlert(manager, notification, "arteam-control")
            val review: Intent = shadowOf(notification.contentIntent).savedIntent
            assertFalse(review.hasExtra("workspace"))
            assertEquals(30_000L, notification.timeoutAfter)
            val swipe = shadowOf(notification.deleteIntent).savedIntent
            assertEquals(NodeIpc.REMOTE_DECISION, swipe.action)
            assertEquals("request", swipe.getStringExtra("token"))
            assertFalse(swipe.getBooleanExtra("allowed", true))
            notice.dismiss()
            assertTrue(manager.activeNotifications.isEmpty())
            val stale = Robolectric.buildActivity(RemoteConsentActivity::class.java, review).create()
            try {
                assertTrue(stale.get().isFinishing)
            } finally {
                stale.destroy()
            }
        } finally {
            notice.dismiss()
        }
    }

    private fun assertAlert(manager: NotificationManager, notice: Notification, oldChannel: String) {
        assertNotEquals(oldChannel, notice.channelId)
        val channel = manager.getNotificationChannel(notice.channelId)
        assertEquals(NotificationManager.IMPORTANCE_HIGH, channel.importance)
        assertNotNull(channel.sound)
        assertTrue(channel.shouldVibrate())
        assertEquals(Notification.CATEGORY_CALL, notice.category)
        assertEquals(Notification.PRIORITY_MAX, notice.priority)
        assertEquals(notice.contentIntent, notice.fullScreenIntent)
    }
}
