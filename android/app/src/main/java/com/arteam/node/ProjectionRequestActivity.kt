package com.arteam.node

import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.media.projection.MediaProjectionConfig
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts

internal class ProjectionPromptNotification(private val context: Context) {
    private val manager = context.getSystemService(NotificationManager::class.java)

    init {
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL, "Arteam 按需投屏请求", NotificationManager.IMPORTANCE_HIGH),
        )
    }

    fun show(): Boolean {
        if (!manager.areNotificationsEnabled() ||
            manager.getNotificationChannel(CHANNEL)?.importance == NotificationManager.IMPORTANCE_NONE
        ) return false
        val intent = Intent(context, ProjectionRequestActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        val pending = PendingIntent.getActivity(
            context, ID, intent, PendingIntent.FLAG_CANCEL_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val notice = Notification.Builder(context, CHANNEL)
            .setSmallIcon(android.R.drawable.ic_menu_view)
            .setContentTitle("Arteam 请求按需共享屏幕")
            .setContentText("点击授权本次画面共享，用完后会自动彻底释放")
            .setContentIntent(pending)
            .setAutoCancel(true)
            .setTimeoutAfter(30_000)
            .addAction(Notification.Action.Builder(null, "授权本次共享", pending).build())
            .build()
        return runCatching { manager.notify(ID, notice) }.isSuccess
    }

    fun dismiss() {
        manager.cancel(ID)
    }

    companion object {
        private const val CHANNEL = "arteam-projection"
        private const val ID = 83
    }
}

internal class ProjectionRequestActivity : ComponentActivity() {
    private var resolved = false

    private val captureLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult(),
    ) { result ->
        resolved = true
        val data = result.data
        if (result.resultCode == Activity.RESULT_OK && data != null) {
            val intent = Intent(this, AndroidNodeService::class.java)
                .setAction(NodeIpc.PROJECTION)
                .putExtra("projection", data)
            runCatching { startForegroundService(intent) }
        } else {
            val intent = Intent(this, AndroidNodeService::class.java)
                .setAction(NodeIpc.PROJECTION_DENIED)
            runCatching { startService(intent) }
        }
        finish()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val manager = getSystemService(MediaProjectionManager::class.java)
        val request = if (Build.VERSION.SDK_INT >= 34) {
            manager.createScreenCaptureIntent(MediaProjectionConfig.createConfigForDefaultDisplay())
        } else {
            manager.createScreenCaptureIntent()
        }
        runCatching { captureLauncher.launch(request) }.onFailure {
            resolved = true
            runCatching {
                startService(Intent(this, AndroidNodeService::class.java).setAction(NodeIpc.PROJECTION_DENIED))
            }
            finish()
        }
    }

    override fun onDestroy() {
        if (!resolved && isFinishing) {
            runCatching {
                startService(Intent(this, AndroidNodeService::class.java).setAction(NodeIpc.PROJECTION_DENIED))
            }
        }
        super.onDestroy()
    }
}
