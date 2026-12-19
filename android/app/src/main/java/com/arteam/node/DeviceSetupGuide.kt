package com.arteam.node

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

    fun developerOptions() = open(
        Intent(Settings.ACTION_APPLICATION_DEVELOPMENT_SETTINGS),
        Intent(Settings.ACTION_SETTINGS),
    )

    val developerHint: String?
        get() = if (Build.VERSION.SDK_INT >= 34) {
            "若系统反复终止 Codex，可在开发者选项中查找「停用子进程限制」。菜单由设备厂商提供。"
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
        Toast.makeText(activity, "此设备没有对应的设置入口", Toast.LENGTH_SHORT).show()
    }
}
