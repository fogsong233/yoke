package fogsong.yoke.core

import fogsong.yoke.ArteamAccessibilityService
import fogsong.yoke.control.AiControlScope
import fogsong.yoke.control.ShizukuBridge
import fogsong.yoke.control.ShizukuStatus
import fogsong.yoke.runtime.CodexSelection
import fogsong.yoke.runtime.CodexStatus

import android.Manifest
import android.app.NotificationManager
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import org.json.JSONObject

internal data class DevicePermissions(
    val accessibility: Boolean,
    val overlay: Boolean,
    val projection: Boolean,
    val allFilesAccess: Boolean,
    val notifications: Boolean,
    val batteryExempt: Boolean,
    val childProcessUnrestricted: Boolean?,
    val projectionPending: Boolean = false,
    val audioCapture: Boolean = false,
    val accessibilityConfigured: Boolean = accessibility,
    val shizukuStatus: ShizukuStatus = ShizukuStatus.NOT_INSTALLED,
    val writeSecureSettings: Boolean = false,
) {
    fun wire(native: Boolean) = json(
        "accessibility" to accessibility,
        "overlay" to overlay,
        "projection" to projection,
        "allFilesAccess" to allFilesAccess,
        "notifications" to notifications,
        "batteryExempt" to batteryExempt,
        "childProcessUnrestricted" to childProcessUnrestricted,
    ).apply {
        if (native) {
            put("projectionPending", projectionPending)
            put("audioCapture", audioCapture)
            put("accessibilityConfigured", accessibilityConfigured)
            put("shizukuStatus", shizukuStatus.name)
            put("writeSecureSettings", writeSecureSettings)
        }
    }

    companion object {
        fun read(context: Context, accessibility: Boolean, projection: Boolean, projectionPending: Boolean = false) =
            DevicePermissions(
                accessibility,
                Settings.canDrawOverlays(context),
                projection,
                hasAllFilesAccess(context),
                context.getSystemService(NotificationManager::class.java).areNotificationsEnabled(),
                context.getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(context.packageName),
                if (Build.VERSION.SDK_INT >= 34) childProcessFlag(context) else null,
                projectionPending,
                Build.VERSION.SDK_INT >= 29 &&
                    context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED,
                accessibility || runCatching {
                    val component = android.content.ComponentName(context, ArteamAccessibilityService::class.java)
                    Settings.Secure.getString(context.contentResolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES)
                        .orEmpty().split(':').any { android.content.ComponentName.unflattenFromString(it) == component }
                }.getOrDefault(false),
                ShizukuBridge.status(context),
                ShizukuBridge.hasWriteSecureSettings(context),
            )

        fun parse(json: JSONObject) = DevicePermissions(
            json.optBoolean("accessibility"),
            json.optBoolean("overlay"),
            json.optBoolean("projection"),
            json.optBoolean("allFilesAccess"),
            json.optBoolean("notifications"),
            json.optBoolean("batteryExempt"),
            json.opt("childProcessUnrestricted") as? Boolean,
            json.optBoolean("projectionPending"),
            json.optBoolean("audioCapture"),
            json.optBoolean("accessibilityConfigured", json.optBoolean("accessibility")),
            ShizukuStatus.parse(json.string("shizukuStatus")),
            json.optBoolean("writeSecureSettings"),
        )

        private fun childProcessFlag(context: Context): Boolean? = runCatching {
            when (Settings.Global.getString(context.contentResolver, "settings_enable_monitor_phantom_procs")) {
                "false", "0" -> true
                "true", "1" -> false
                else -> null
            }
        }.getOrNull()
    }
}

internal data class SettingsSnapshot(
    val config: CenterConfig,
    val center: CenterStatus,
    val codex: CodexStatus,
    val selection: CodexSelection,
    val permissions: DevicePermissions,
    val busy: Boolean,
    val trustCenterControl: Boolean = false,
    val shareSystemAudio: Boolean = false,
    val aiControlScope: AiControlScope = AiControlScope.THIS_TURN,
    val allowAgentControlSelf: Boolean = false,
    val shizukuKeepAlive: Boolean = false,
) {
    fun wire(native: Boolean): JSONObject {
        val model = codex.catalog.resolve(selection)
        return json(
            "hostId" to config.id,
            "busy" to busy,
            "center" to center.wire(),
            "codex" to codex.wire(native).put("effectiveModel", model.model ?: JSONObject.NULL)
                .put("effectiveEffort", model.effort ?: JSONObject.NULL),
            "permissions" to permissions.wire(native),
        ).apply {
            if (native) {
                put("config", config.wire())
                put("selection", selection.wire())
                put("trustCenterControl", trustCenterControl)
                put("shareSystemAudio", shareSystemAudio)
                put("aiControlScope", aiControlScope.name)
                put("allowAgentControlSelf", allowAgentControlSelf)
                put("shizukuKeepAlive", shizukuKeepAlive)
            }
        }
    }

    companion object {
        fun parse(value: JSONObject): SettingsSnapshot {
            val center = value.getJSONObject("center")
            val phase = CenterPhase.entries.firstOrNull { it.name.equals(center.string("state"), ignoreCase = true) }
                ?: CenterPhase.UNCONFIGURED
            return SettingsSnapshot(
                CenterConfig.parse(value.getJSONObject("config")),
                CenterStatus(phase, center.string("detail")),
                CodexStatus.parse(value.getJSONObject("codex")),
                CodexSelection.parse(value.optJSONObject("selection")),
                DevicePermissions.parse(value.getJSONObject("permissions")),
                value.optBoolean("busy"),
                value.optBoolean("trustCenterControl"),
                value.optBoolean("shareSystemAudio"),
                AiControlScope.parse(value.string("aiControlScope")) ?: AiControlScope.THIS_TURN,
                value.optBoolean("allowAgentControlSelf"),
                value.optBoolean("shizukuKeepAlive"),
            )
        }
    }
}
