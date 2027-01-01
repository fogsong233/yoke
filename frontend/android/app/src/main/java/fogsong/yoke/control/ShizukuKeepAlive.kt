package fogsong.yoke.control

import android.Manifest
import android.content.ComponentName
import android.content.Context
import android.content.ServiceConnection
import android.content.pm.PackageManager
import android.os.IBinder
import android.provider.Settings
import fogsong.yoke.ArteamAccessibilityService
import fogsong.yoke.BuildConfig
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit
import rikka.shizuku.Shizuku

internal enum class ShizukuStatus {
    NOT_INSTALLED,
    NOT_RUNNING,
    PERMISSION_REQUIRED,
    AUTHORIZED;

    companion object {
        fun parse(raw: String?): ShizukuStatus =
            entries.firstOrNull { it.name.equals(raw, ignoreCase = true) } ?: NOT_INSTALLED
    }
}

/**
 * Pure helper for safely appending Yoke's AccessibilityService component into Android's
 * colon-delimited `enabled_accessibility_services` setting without disturbing other apps.
 */
internal object AccessibilityServiceList {
    fun contains(existing: String?, target: ComponentName): Boolean =
        parseEntries(existing).any { sameComponent(it, target) }

    fun ensureEnabled(existing: String?, target: ComponentName): String {
        val entries = parseEntries(existing).toMutableList()
        if (entries.none { sameComponent(it, target) }) {
            entries.add(target.flattenToString())
        }
        return entries.joinToString(":")
    }

    private fun parseEntries(raw: String?): List<String> =
        raw.orEmpty().split(':').map(String::trim).filter(String::isNotEmpty)

    private fun sameComponent(flattened: String, target: ComponentName): Boolean {
        val parsed = ComponentName.unflattenFromString(flattened)
        return if (parsed != null) parsed == target
        else flattened == target.flattenToString() || flattened == target.flattenToShortString()
    }
}

internal object ShizukuBridge {
    const val PERMISSION_REQUEST_CODE = 0x594B
    private const val SHIZUKU_MANAGER_PACKAGE = "moe.shizuku.privileged.api"

    fun isInstalled(context: Context): Boolean = runCatching {
        context.packageManager.getPackageInfo(SHIZUKU_MANAGER_PACKAGE, 0)
        true
    }.getOrDefault(false)

    fun hasWriteSecureSettings(context: Context): Boolean = runCatching {
        context.checkSelfPermission(Manifest.permission.WRITE_SECURE_SETTINGS) == PackageManager.PERMISSION_GRANTED
    }.getOrDefault(false)

    fun status(context: Context): ShizukuStatus {
        val binderAlive = runCatching { Shizuku.pingBinder() }.getOrDefault(false)
        if (!binderAlive) {
            return if (isInstalled(context)) ShizukuStatus.NOT_RUNNING else ShizukuStatus.NOT_INSTALLED
        }
        val granted = runCatching {
            !Shizuku.isPreV11() && Shizuku.checkSelfPermission() == PackageManager.PERMISSION_GRANTED
        }.getOrDefault(false)
        return if (granted) ShizukuStatus.AUTHORIZED else ShizukuStatus.PERMISSION_REQUIRED
    }

    fun requestPermission(): Boolean = runCatching {
        if (!Shizuku.pingBinder() || Shizuku.isPreV11()) return false
        if (Shizuku.checkSelfPermission() == PackageManager.PERMISSION_GRANTED) return true
        Shizuku.requestPermission(PERMISSION_REQUEST_CODE)
        true
    }.getOrDefault(false)

    /**
     * Restores Yoke's AccessibilityService via direct WRITE_SECURE_SETTINGS if already granted,
     * otherwise via Shizuku's privileged UserService (which also grants WRITE_SECURE_SETTINGS
     * so future restores succeed even if Shizuku is temporarily asleep).
     */
    fun restoreAccessibility(context: Context): Boolean {
        val target = ComponentName(context, ArteamAccessibilityService::class.java)
        val current = runCatching {
            Settings.Secure.getString(context.contentResolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES)
        }.getOrNull()
        val updated = AccessibilityServiceList.ensureEnabled(current, target)
        val alreadyListed = AccessibilityServiceList.contains(current, target)
        val serviceLive = ArteamAccessibilityService.instance != null
        if (serviceLive && alreadyListed) return true

        if (hasWriteSecureSettings(context)) {
            if (writeDirect(context, updated, rebind = !serviceLive && alreadyListed, current = current, target = target)) {
                return true
            }
        }
        if (status(context) != ShizukuStatus.AUTHORIZED) return false

        val ok = runWithUserService(context) { svc ->
            svc.grantWriteSecureSettings(context.packageName)
            if (!serviceLive && alreadyListed) {
                val withoutSelf = current.orEmpty().split(':').map(String::trim)
                    .filter { it.isNotEmpty() && ComponentName.unflattenFromString(it) != target }
                    .joinToString(":")
                if (withoutSelf.isNotEmpty()) {
                    svc.enableAccessibilityService(withoutSelf)
                }
            }
            svc.enableAccessibilityService(updated) == 0
        }
        if (ok) return true
        return hasWriteSecureSettings(context) && writeDirect(context, updated, rebind = false, current = current, target = target)
    }

    private fun writeDirect(
        context: Context,
        updated: String,
        rebind: Boolean,
        current: String?,
        target: ComponentName,
    ): Boolean = runCatching {
        val cr = context.contentResolver
        if (rebind) {
            val withoutSelf = current.orEmpty().split(':').map(String::trim)
                .filter { it.isNotEmpty() && ComponentName.unflattenFromString(it) != target }
                .joinToString(":")
            Settings.Secure.putString(cr, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES, withoutSelf)
        }
        val wrote = Settings.Secure.putString(cr, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES, updated)
        val enabled = Settings.Secure.putInt(cr, Settings.Secure.ACCESSIBILITY_ENABLED, 1)
        wrote && enabled
    }.getOrDefault(false)

    private fun runWithUserService(context: Context, action: (IShizukuKeepAlive) -> Boolean): Boolean {
        val args = Shizuku.UserServiceArgs(
            ComponentName(context.packageName, ShizukuKeepAliveUserService::class.java.name),
        )
            .daemon(false)
            .processNameSuffix("shizuku_keepalive")
            .debuggable(BuildConfig.DEBUG)
            .version(BuildConfig.VERSION_CODE)

        val bound = CompletableFuture<IShizukuKeepAlive?>()
        val conn = object : ServiceConnection {
            override fun onServiceConnected(name: ComponentName?, service: IBinder?) {
                val stub = if (service != null && service.pingBinder()) {
                    IShizukuKeepAlive.Stub.asInterface(service)
                } else null
                bound.complete(stub)
            }

            override fun onServiceDisconnected(name: ComponentName?) {
                bound.complete(null)
            }
        }
        return try {
            Shizuku.bindUserService(args, conn)
            val svc = bound.get(6, TimeUnit.SECONDS) ?: return false
            action(svc)
        } catch (_: Exception) {
            false
        } finally {
            runCatching { Shizuku.unbindUserService(args, conn, true) }
        }
    }
}
