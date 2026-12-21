package com.arteam.node.core

import com.arteam.node.AndroidNodeService
import com.arteam.node.MainActivity
import com.arteam.node.R
import com.arteam.node.SettingsActivity
import com.arteam.node.control.LeaseHolder

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.PowerManager

internal class KeepAliveController(
    private val service: Service,
) : AutoCloseable {
    private val manager = service.getSystemService(NotificationManager::class.java)
    private val power = service.getSystemService(PowerManager::class.java)
    private var wake: PowerManager.WakeLock? = null
    private var foregroundTypes = -1
    private var status = UiText.waiting_for_local_tasks
    private var active = false
    private var control: LeaseHolder? = null
    private var center = CenterPhase.UNCONFIGURED

    init {
        manager.createNotificationChannel(NotificationChannel(CHANNEL, "Yoke", NotificationManager.IMPORTANCE_LOW))
    }

    fun foreground(capturing: Boolean) {
        val types = ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC or
            if (capturing) ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION else 0
        if (foregroundTypes == types) return
        if (Build.VERSION.SDK_INT >= 29) service.startForeground(NOTIFICATION_ID, notification(capturing), types)
        else service.startForeground(NOTIFICATION_ID, notification(capturing))
        foregroundTypes = types
    }

    fun task(running: Boolean, progress: String) {
        if (running == active && progress == status) return
        status = progress
        if (running != active) {
            active = running
            if (running) {
                wake = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "arteam:codex").apply {
                    setReferenceCounted(false)
                    acquire(30 * 60_000L)
                }
            } else {
                releaseWakeLock()
            }
        }
        publish()
    }

    fun control(holder: LeaseHolder?) {
        if (control == holder) return
        control = holder
        publish()
    }

    fun connection(phase: CenterPhase) {
        if (phase == center) return
        center = phase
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
            .setContentText(if (active) status else "Center ${center.label} · $status")
            .setContentIntent(open)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setProgress(0, 0, active)
            .addAction(Notification.Action.Builder(null, UiText.emergency_stop, stop).build())
            .apply {
                if (sharing) {
                    val stopSharing = PendingIntent.getService(service, 3,
                        Intent(service, AndroidNodeService::class.java).setAction(NodeIpc.STOP_PROJECTION), flags)
                    addAction(Notification.Action.Builder(null, UiText.stop_sharing, stopSharing).build())
                }
            }
            .addAction(Notification.Action.Builder(null, UiText.local_settings, settings).build())
            .build()
    }

    private fun releaseWakeLock() {
        wake?.let { if (it.isHeld) it.release() }
        wake = null
    }

    override fun close() = releaseWakeLock()

    companion object {
        private const val NOTIFICATION_ID = 81
        private const val CHANNEL = "arteam-node"
    }
}

internal fun nodeNotificationTitle(sharing: Boolean, holder: LeaseHolder?): String = listOfNotNull(
    "Yoke",
    when (holder) {
        LeaseHolder.AI -> UiText.ai_in_control
        LeaseHolder.HUMAN -> UiText.under_remote_control
        null -> null
    },
    if (sharing) UiText.sharing_screen else null,
).joinToString(" · ")
