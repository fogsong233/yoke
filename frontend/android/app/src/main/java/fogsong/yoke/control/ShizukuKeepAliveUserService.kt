package fogsong.yoke.control

import androidx.annotation.Keep
import kotlin.system.exitProcess

/**
 * Shizuku UserService running in the privileged adb/root process.
 * Strictly allowlists only two scoped operations: granting WRITE_SECURE_SETTINGS to Yoke
 * and updating enabled_accessibility_services so Yoke's AccessibilityService stays alive.
 */
@Keep
internal class ShizukuKeepAliveUserService : IShizukuKeepAlive.Stub() {
    override fun destroy() {
        exitProcess(0)
    }

    override fun grantWriteSecureSettings(packageName: String): Int {
        if (!PACKAGE_REGEX.matches(packageName)) return -1
        return runCommand(arrayOf("pm", "grant", packageName, "android.permission.WRITE_SECURE_SETTINGS"))
    }

    override fun enableAccessibilityService(enabledServicesCsv: String): Int {
        if (enabledServicesCsv.isBlank() || enabledServicesCsv.length > 4096 ||
            !SERVICES_REGEX.matches(enabledServicesCsv)
        ) {
            return -1
        }
        val putServices = runCommand(
            arrayOf("settings", "put", "secure", "enabled_accessibility_services", enabledServicesCsv),
        )
        if (putServices != 0) return putServices
        return runCommand(arrayOf("settings", "put", "secure", "accessibility_enabled", "1"))
    }

    private fun runCommand(args: Array<String>): Int = runCatching {
        val process = ProcessBuilder(*args).redirectErrorStream(true).start()
        process.inputStream.bufferedReader().use { it.readText() }
        process.waitFor()
    }.getOrDefault(-1)

    companion object {
        private val PACKAGE_REGEX = Regex("^[A-Za-z][A-Za-z0-9_]*(\\.[A-Za-z][A-Za-z0-9_]*)+$")
        private val SERVICES_REGEX = Regex("^[A-Za-z0-9_.:/$-]+$")
    }
}
