package com.arteam.node

import android.app.NotificationManager
import android.content.Intent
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
        val manager = context.getSystemService(NotificationManager::class.java)
        val notice = ProjectionPromptNotification(context)
        try {
            val token = notice.begin("https://center.example", ai = false)
            assertTrue(notice.show(token))
            val notification = manager.activeNotifications.single().notification
            assertEquals(NodeIpc.PROJECTION_DENIED, shadowOf(notification.deleteIntent).savedIntent.action)
            val review = shadowOf(notification.contentIntent).savedIntent
            assertEquals(token, review.getStringExtra("token"))
            val controller = Robolectric.buildActivity(ProjectionRequestActivity::class.java, review).create()
            try {
                val activity = controller.get()
                assertTrue(activity.window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE != 0)
                assertTrue(activity.window.decorView.filterTouchesWhenObscured)
                assertNull(shadowOf(activity).nextStartedActivity)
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

    @Test fun controlNotificationWithdrawalInvalidatesSavedReviewIntentAndDeniesOnSwipe() {
        val context = RuntimeEnvironment.getApplication()
        val manager = context.getSystemService(NotificationManager::class.java)
        val notice = RemoteControlNotification(context)
        try {
            val offer = CenterLeaseOffer("offer", LeaseHolder.HUMAN, "private-workspace", 45_000)
            assertTrue(notice.show("request", offer, "https://center.example"))
            val notification = manager.activeNotifications.single().notification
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
}
