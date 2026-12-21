package com.arteam.node.app

import android.content.Context
import com.arteam.node.data.auth.AppearanceStore
import com.arteam.node.logic.CenterClient
import com.arteam.node.data.auth.CenterCookieJar
import com.arteam.node.data.download.DownloadStore
import com.arteam.node.data.media.ImageLoader

/**
 * Process-local singleton container shared by MainActivity and SettingsActivity
 * inside the UI process (never initialized in the :node background process).
 * Ensures cookie/logout/download/image-cache state stays strictly synchronized across Activities.
 */
internal class NativeAppContainer private constructor(context: Context) {
    private val appContext = context.applicationContext
    val appearanceStore = AppearanceStore.create(appContext)
    val cookieJar = CenterCookieJar.create(appContext)
    lateinit var imageLoader: ImageLoader
        private set
    val centerClient = CenterClient(
        cookieJar = cookieJar,
        onLoggedOut = { if (::imageLoader.isInitialized) imageLoader.clearCache() },
    )
    val downloadStore = DownloadStore(
        context = appContext,
        httpClient = { centerClient.httpClient },
        centerOrigin = { centerClient.currentOrigin },
        centerState = { centerClient.state.value },
    )

    init {
        imageLoader = ImageLoader(
            context = appContext,
            httpClient = { centerClient.httpClient },
            centerOrigin = { centerClient.currentOrigin },
        )
    }

    private var foregroundActivities = 0

    @Synchronized
    fun onActivityStarted() {
        foregroundActivities++
        if (foregroundActivities == 1) centerClient.setForeground(true)
    }

    @Synchronized
    fun onActivityStopped() {
        foregroundActivities = (foregroundActivities - 1).coerceAtLeast(0)
        if (foregroundActivities == 0) centerClient.setForeground(false)
    }

    companion object {
        @Volatile
        private var instance: NativeAppContainer? = null

        fun get(context: Context): NativeAppContainer =
            instance ?: synchronized(this) {
                instance ?: NativeAppContainer(context).also { instance = it }
            }
    }
}
