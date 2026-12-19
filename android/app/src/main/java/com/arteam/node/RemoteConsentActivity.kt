package com.arteam.node

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Security
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.unit.dp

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
            .putExtra("token", token)
            .putExtra("holder", offer.holder.wire)
            .putExtra("origin", origin)
            .putExtra("workspace", offer.workspace)
            .putExtra("ttl", offer.ttl)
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

internal class RemoteConsentActivity : ComponentActivity() {
    private var decided = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        configureDarkWindow(this)
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        window.decorView.filterTouchesWhenObscured = true

        val holder = if (intent.getStringExtra("holder") == "human") "人工接管" else "AI 控制"
        val origin = intent.getStringExtra("origin").orEmpty()
        val workspace = intent.getStringExtra("workspace")
        val ttlMs = intent.getLongExtra("ttl", 0L)
        val seconds = if (ttlMs > 0) (ttlMs + 999) / 1_000 else null

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() = decide(false)
        })

        val root = ComposeView(this).apply {
            filterTouchesWhenObscured = true
            setContent {
                ArteamTheme {
                    Scaffold(containerColor = MaterialTheme.colorScheme.background) { padding ->
                        Box(
                            modifier = Modifier
                                .fillMaxSize()
                                .padding(padding)
                                .padding(20.dp),
                            contentAlignment = Alignment.Center,
                        ) {
                            SectionCard(
                                title = "是否允许控制 Android 屏幕？",
                                subtitle = origin.ifBlank { null },
                                icon = Icons.Rounded.Security,
                                modifier = Modifier.widthIn(max = 520.dp),
                            ) {
                                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                    Text(
                                        text = if (seconds != null) "控制方式：$holder · 最长 $seconds 秒" else "控制方式：$holder",
                                        style = MaterialTheme.typography.bodyLarge,
                                        color = MaterialTheme.colorScheme.onSurface,
                                    )
                                    if (!workspace.isNullOrBlank()) {
                                        Text(
                                            text = "工作区：$workspace",
                                            style = MaterialTheme.typography.bodyMedium,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        )
                                    }
                                    Text(
                                        text = "授权后随时可通过通知栏「急停」或悬浮急停条立即撤销控制。",
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                                Spacer(Modifier.height(20.dp))
                                Button(
                                    onClick = { decide(true) },
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .height(48.dp),
                                ) {
                                    Text("允许此次控制")
                                }
                                Spacer(Modifier.height(8.dp))
                                OutlinedButton(
                                    onClick = { decide(false) },
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .height(48.dp),
                                ) {
                                    Text("拒绝")
                                }
                            }
                        }
                    }
                }
            }
        }
        setContentView(root)
    }

    private fun decide(allowed: Boolean) {
        if (decided) return
        decided = true
        val message = Intent(this, AndroidNodeService::class.java)
            .setAction(NodeIpc.REMOTE_DECISION)
            .putExtra("token", intent.getStringExtra("token"))
            .putExtra("allowed", allowed)
        runCatching { startService(message) }
        finish()
    }
}
