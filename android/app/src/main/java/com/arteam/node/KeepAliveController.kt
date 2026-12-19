package com.arteam.node

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Handler
import android.os.PowerManager

internal class KeepAliveController(
    private val service: Service,
    private val main: Handler,
    private val idleRuntime: () -> Unit,
    private val heartbeat: () -> Unit,
) : AutoCloseable {
    private val manager = service.getSystemService(NotificationManager::class.java)
    private val power = service.getSystemService(PowerManager::class.java)
    private val wifi = service.applicationContext.getSystemService(WifiManager::class.java)
    private val wake = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "arteam:codex").apply {
        setReferenceCounted(false)
    }
    @Suppress("DEPRECATION")
    private val wifiLock = wifi.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "arteam:codex").apply {
        setReferenceCounted(false)
    }
    private var foregroundTypes = -1
    private var status = "等待本地任务"
    private var active = false
    private var control: LeaseHolder? = null
    private var center = CenterStatus()
    private val idle = Runnable { idleRuntime() }
    private val tick = object : Runnable {
        override fun run() {
            heartbeat()
            if (foregroundTypes != -1) main.postDelayed(this, 60_000)
        }
    }

    init {
        manager.createNotificationChannel(NotificationChannel(CHANNEL, "Arteam Node", NotificationManager.IMPORTANCE_LOW))
    }

    fun foreground(capturing: Boolean) {
        val types = ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC or
            if (capturing) ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION else 0
        if (foregroundTypes == types) return
        val first = foregroundTypes == -1
        if (Build.VERSION.SDK_INT >= 29) service.startForeground(NOTIFICATION_ID, notification(capturing), types)
        else service.startForeground(NOTIFICATION_ID, notification(capturing))
        foregroundTypes = types
        if (first) main.postDelayed(tick, 60_000)
    }

    fun task(running: Boolean, progress: String) {
        status = progress
        if (running != active) {
            active = running
            main.removeCallbacks(idle)
            if (running) {
                if (!wake.isHeld) wake.acquire(30 * 60_000L)
                if (wifi.isWifiEnabled && !wifiLock.isHeld) runCatching { wifiLock.acquire() }
            } else {
                releaseLocks()
                main.postDelayed(idle, 60_000)
            }
        }
        publish()
    }

    fun control(holder: LeaseHolder?) {
        if (control == holder) return
        control = holder
        publish()
    }

    fun connection(status: CenterStatus) {
        center = status
        if (!active) publish()
    }

    private fun publish() {
        if (foregroundTypes != -1) {
            val sharing = foregroundTypes and ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION != 0
            manager.notify(NOTIFICATION_ID, notification(sharing))
        }
    }

    private fun notification(sharing: Boolean): Notification {
        val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        val open = PendingIntent.getActivity(service, 0, Intent(service, MainActivity::class.java), flags)
        val stop = PendingIntent.getService(service, 1,
            Intent(service, AndroidNodeService::class.java).setAction(NodeIpc.EMERGENCY_STOP), flags)
        val settings = PendingIntent.getActivity(service, 2,
            Intent(service, SettingsActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP), flags)
        return Notification.Builder(service, CHANNEL)
            .setSmallIcon(android.R.drawable.ic_menu_view)
            .setContentTitle(nodeNotificationTitle(sharing, control))
            .setContentText(if (active) status else "Center ${center.phase.label} · $status")
            .setContentIntent(open)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setProgress(0, 0, active)
            .addAction(Notification.Action.Builder(null, "急停", stop).build())
            .apply {
                if (sharing) {
                    val stopSharing = PendingIntent.getService(service, 3,
                        Intent(service, AndroidNodeService::class.java).setAction(NodeIpc.STOP_PROJECTION), flags)
                    addAction(Notification.Action.Builder(null, "停止共享", stopSharing).build())
                }
            }
            .addAction(Notification.Action.Builder(null, "本机设置", settings).build())
            .build()
    }

    private fun releaseLocks() {
        if (wake.isHeld) wake.release()
        if (wifiLock.isHeld) wifiLock.release()
    }

    override fun close() {
        main.removeCallbacks(idle)
        main.removeCallbacks(tick)
        releaseLocks()
    }

    companion object {
        private const val NOTIFICATION_ID = 81
        private const val CHANNEL = "arteam-node"
    }
}

internal fun nodeNotificationTitle(sharing: Boolean, holder: LeaseHolder?): String = listOfNotNull(
    "Arteam",
    when (holder) {
        LeaseHolder.AI -> "AI 控制中"
        LeaseHolder.HUMAN -> "远程接管中"
        null -> null
    },
    if (sharing) "屏幕共享中" else null,
).joinToString(" · ")
