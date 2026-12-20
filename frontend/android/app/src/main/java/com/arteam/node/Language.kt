package com.arteam.node

import android.app.Application
import android.app.LocaleManager
import android.content.Context
import android.content.res.Resources
import android.os.Build
import android.os.LocaleList
import java.util.Locale

internal class ArteamApplication : Application() {
    override fun onCreate() {
        super.onCreate()
        if (Build.VERSION.SDK_INT < 33) applyLegacyLanguage()
    }

    override fun onConfigurationChanged(newConfig: android.content.res.Configuration) {
        super.onConfigurationChanged(newConfig)
        if (Build.VERSION.SDK_INT < 33) applyLegacyLanguage()
    }
}

internal fun Context.languageTag(): String = if (Build.VERSION.SDK_INT >= 33) {
    getSystemService(LocaleManager::class.java).applicationLocales.toLanguageTags().substringBefore(',')
} else getSharedPreferences("language", Context.MODE_PRIVATE).getString("tag", "").orEmpty()

private fun Context.applyLegacyLanguage() {
    val tag = languageTag()
    Locale.setDefault(if (tag.isBlank()) Resources.getSystem().configuration.locales[0] else Locale.forLanguageTag(tag))
}

internal fun android.app.Activity.switchLanguage(tag: String) {
    if (Build.VERSION.SDK_INT >= 33) {
        getSystemService(LocaleManager::class.java).applicationLocales = LocaleList.forLanguageTags(tag)
    } else {
        getSharedPreferences("language", Context.MODE_PRIVATE).edit().putString("tag", tag).apply()
        applyLegacyLanguage()
        recreate()
    }
}

internal tailrec fun Context.hostActivity(): android.app.Activity? = when (this) {
    is android.app.Activity -> this
    is android.content.ContextWrapper -> baseContext.hostActivity()
    else -> null
}
