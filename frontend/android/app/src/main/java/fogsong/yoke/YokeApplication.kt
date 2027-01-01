package fogsong.yoke

import android.app.Application
import android.os.Build
import fogsong.yoke.core.applyLegacyLanguage
import rikka.shizuku.ShizukuProvider

internal class YokeApplication : Application() {
    override fun onCreate() {
        super.onCreate()
        runCatching {
            val isMainProcess = if (Build.VERSION.SDK_INT >= 28) {
                getProcessName() == packageName
            } else {
                true
            }
            ShizukuProvider.enableMultiProcessSupport(isMainProcess)
        }
        if (Build.VERSION.SDK_INT < 33) applyLegacyLanguage()
    }

    override fun onConfigurationChanged(newConfig: android.content.res.Configuration) {
        super.onConfigurationChanged(newConfig)
        if (Build.VERSION.SDK_INT < 33) applyLegacyLanguage()
    }
}
