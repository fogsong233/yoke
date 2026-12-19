package com.arteam.node

import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.view.WindowManager

internal class RemoteControlNotification(private val context: Context) {
    private val manager = context.getSystemService(NotificationManager::class.java)

    init {
        manager.createNotificationChannel(NotificationChannel(CHANNEL, "Arteam 控制请求", NotificationManager.IMPORTANCE_HIGH))
    }

    fun show(token: String, offer: CenterLeaseOffer, origin: String): Boolean {
        if (!manager.areNotificationsEnabled() || manager.getNotificationChannel(CHANNEL)?.importance == NotificationManager.IMPORTANCE_NONE) {
            return false
        }
        val intent = Intent(context, RemoteConsentActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            .putExtra("token", token).putExtra("holder", offer.holder.wire)
            .putExtra("origin", origin).putExtra("workspace", offer.workspace)
        val review = PendingIntent.getActivity(context, ID, intent, PendingIntent.FLAG_CANCEL_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val notice = Notification.Builder(context, CHANNEL)
            .setSmallIcon(android.R.drawable.ic_menu_view)
            .setContentTitle("Arteam 请求控制 Android 屏幕")
            .setContentText("请在手机上确认来自 Center 的控制请求")
            .setContentIntent(review)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setTimeoutAfter(minOf(offer.ttl, 30_000))
            .addAction(Notification.Action.Builder(null, "查看请求", review).build())
            .build()
        return runCatching { manager.notify(ID, notice) }.isSuccess
    }

    fun dismiss() {
        manager.cancel(ID)
    }

    companion object {
        private const val CHANNEL = "arteam-control"
        private const val ID = 82
    }
}

@Suppress("DEPRECATION", "OVERRIDE_DEPRECATION")
internal class RemoteConsentActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        val ui = DarkUi(this)
        val content = ui.column()
        val card = ui.panel("是否允许控制 Android 屏幕？")
        val holder = if (intent.getStringExtra("holder") == "human") "人工接管" else "AI 控制"
        val details = listOfNotNull(intent.getStringExtra("origin"), holder, intent.getStringExtra("workspace"))
        ui.stack(card, ui.label(details.joinToString("\n"), color = ui.muted))
        ui.stack(card, ui.action("允许此次控制", true) { decide(true) }.apply { filterTouchesWhenObscured = true }, 18)
        ui.stack(card, ui.action("拒绝") { decide(false) }, 8)
        ui.stack(content, card)
        val view = ui.scroll(content)
        ui.window(view)
        setContentView(view)
    }

    override fun onBackPressed() = decide(false)

    private fun decide(allowed: Boolean) {
        val message = Intent(this, AndroidNodeService::class.java).setAction(NodeIpc.REMOTE_DECISION)
            .putExtra("token", intent.getStringExtra("token")).putExtra("allowed", allowed)
        startService(message)
        finish()
    }
}
