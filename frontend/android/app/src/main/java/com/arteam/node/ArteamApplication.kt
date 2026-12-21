package com.arteam.node

import android.app.Application
import android.os.Build
import com.arteam.node.core.applyLegacyLanguage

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
