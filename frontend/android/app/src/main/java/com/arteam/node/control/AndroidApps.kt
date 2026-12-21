package com.arteam.node.control

import com.arteam.node.core.json
import com.arteam.node.core.jsonArray

import android.content.Intent
import android.content.pm.PackageManager
import java.util.Locale

internal data class LaunchableApp(val appName: String, val packageName: String) {
    fun wire() = json("appName" to appName, "packageName" to packageName)
}

internal class AndroidApps(private val packages: PackageManager) {
    @Suppress("DEPRECATION")
    private fun apps(): List<LaunchableApp> {
        val launcher = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
        return packages.queryIntentActivities(launcher, 0).mapNotNull { resolved ->
            val activity = resolved.activityInfo ?: return@mapNotNull null
            if (!activity.enabled || !activity.exported || !activity.applicationInfo.enabled) return@mapNotNull null
            LaunchableApp(resolved.loadLabel(packages).toString().ifBlank { activity.packageName }, activity.packageName)
        }.sortedWith(compareBy({ it.appName.lowercase(Locale.ROOT) }, { it.packageName }))
            .distinctBy { it.packageName }
    }

    fun list(query: String?) = apps().filter {
        query.isNullOrBlank() || it.appName.contains(query, ignoreCase = true) ||
            it.packageName.contains(query, ignoreCase = true)
    }.let { matches ->
        json("apps" to jsonArray(matches.take(LIMIT).map(LaunchableApp::wire)), "truncated" to (matches.size > LIMIT))
    }

    fun launch(packageName: String?, appName: String?): Pair<String, Intent> {
        val target = packageName ?: matchAppName(requireNotNull(appName) { "Provide packageName or appName" })
        val launch = requireNotNull(packages.getLaunchIntentForPackage(target)) { "No launchable Android app for $target" }
        return target to launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }

    private fun matchAppName(name: String): String {
        val matches = apps().filter { it.appName.contains(name, ignoreCase = true) }
        val preferred = matches.filter { it.appName.equals(name, ignoreCase = true) }.ifEmpty { matches }
        require(preferred.isNotEmpty()) { "No launchable Android app matches $name" }
        require(preferred.size == 1) {
            "App name matches several packages. Use packageName: ${preferred.take(6).joinToString { it.packageName }}"
        }
        return preferred.single().packageName
    }

    companion object {
        const val LIMIT = 80
    }
}
