package com.arteam.node

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.SystemClock

private val controlPrompt = PromptSlot()

internal class RemoteControlNotification(private val context: Context) {
    private val manager = context.getSystemService(NotificationManager::class.java)

    init {
        manager.createNotificationChannel(NotificationChannel(CHANNEL, UiText.arteam_control_request, NotificationManager.IMPORTANCE_HIGH))
        dismiss()
    }

    fun show(token: String, offer: CenterLeaseOffer, origin: String): Boolean {
        if (!manager.areNotificationsEnabled() ||
            manager.getNotificationChannel(CHANNEL)?.importance == NotificationManager.IMPORTANCE_NONE
        ) return false
        val duration = minOf(offer.ttl, PROMPT_TIMEOUT_MS)
        val prompt = ScreenPrompt(token, origin, SystemClock.elapsedRealtime() + duration,
            offer.holder, offer.workspace, offer.ttl)
        val flags = PendingIntent.FLAG_CANCEL_CURRENT or PendingIntent.FLAG_IMMUTABLE
        val review = PendingIntent.getActivity(context, ID,
            Intent(context, RemoteConsentActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK).putExtra("token", token), flags)
        val deny = PendingIntent.getService(context, ID,
            Intent(context, AndroidNodeService::class.java).setAction(NodeIpc.REMOTE_DECISION)
                .putExtra("token", token).putExtra("allowed", false), flags)
        val notice = Notification.Builder(context, CHANNEL)
            .setSmallIcon(android.R.drawable.ic_menu_view)
            .setContentTitle(prompt.title)
            .setContentText(origin)
            .setContentIntent(review)
            .setDeleteIntent(deny)
            .setAutoCancel(true)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setTimeoutAfter(duration)
            .addAction(Notification.Action.Builder(null, UiText.decline, deny).build())
            .addAction(Notification.Action.Builder(null, UiText.review_request, review).build())
            .build()
        controlPrompt.show(prompt)
        return runCatching { manager.notify(ID, notice) }.onFailure { dismiss() }.isSuccess
    }

    fun dismiss() {
        controlPrompt.clear()
        manager.cancel(ID)
    }

    companion object {
        private const val CHANNEL = "arteam-control"
        private const val ID = 82
    }
}

internal class RemoteConsentActivity : ScreenPromptActivity(controlPrompt) {
    override fun decide(allow: Boolean) = finishOnce { prompt ->
        val message = Intent(this, AndroidNodeService::class.java)
            .setAction(NodeIpc.REMOTE_DECISION)
            .putExtra("token", prompt.token)
            .putExtra("allowed", allow)
        runCatching { startService(message) }
    }
}
