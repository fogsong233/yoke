package com.arteam.node.core

import android.app.LocaleManager
import android.content.Context
import android.content.res.Resources
import android.os.Build
import android.os.LocaleList
import java.util.Locale

internal fun Context.languageTag(): String = if (Build.VERSION.SDK_INT >= 33) {
    getSystemService(LocaleManager::class.java).applicationLocales.toLanguageTags().substringBefore(',')
} else getSharedPreferences("language", Context.MODE_PRIVATE).getString("tag", "").orEmpty()

internal fun Context.applyLegacyLanguage() {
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
