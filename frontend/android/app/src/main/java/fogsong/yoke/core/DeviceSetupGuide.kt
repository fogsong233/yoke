package fogsong.yoke.core

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.widget.Toast

internal class DeviceSetupGuide(private val activity: Activity) {
    private val app = Uri.parse("package:${activity.packageName}")

    fun battery() = open(
        Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, app),
        Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS),
    )

    fun accessibility() = open(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))

    fun overlay() = open(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, app))

    fun allFilesAccess() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            open(
                Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION, app),
                Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION),
                Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, app),
            )
        } else {
            open(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, app))
        }
    }

    fun notifications() = open(
        Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, activity.packageName),
        Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, app),
    )

    fun notificationChannel(channel: String) = open(
        Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS)
            .putExtra(Settings.EXTRA_APP_PACKAGE, activity.packageName)
            .putExtra(Settings.EXTRA_CHANNEL_ID, channel),
        Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, activity.packageName),
    )

    fun fullScreenNotifications() {
        if (Build.VERSION.SDK_INT >= 34) {
            open(Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, app),
                Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, activity.packageName))
        } else notifications()
    }

    fun developerOptions() = open(
        Intent(Settings.ACTION_APPLICATION_DEVELOPMENT_SETTINGS),
        Intent(Settings.ACTION_SETTINGS),
    )

    val developerHint: String?
        get() = if (Build.VERSION.SDK_INT >= 34) {
            UiText.if_android_keeps_stopping_codex_check_disable
        } else null

    private fun open(vararg intents: Intent) {
        for (intent in intents) {
            try {
                activity.startActivity(intent)
                return
            } catch (_: ActivityNotFoundException) {
                continue
            }
        }
        Toast.makeText(activity, UiText.this_setting_is_unavailable_on_this_device, Toast.LENGTH_SHORT).show()
    }
}
