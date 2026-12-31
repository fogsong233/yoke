package fogsong.yoke.app

import android.content.Context
import fogsong.yoke.data.auth.AppearanceStore
import fogsong.yoke.logic.CenterClient
import fogsong.yoke.data.auth.CenterCookieJar
import fogsong.yoke.data.download.DownloadStore
import fogsong.yoke.data.media.ImageLoader
import fogsong.yoke.ui.screens.permissions.PermissionPrompts
import fogsong.yoke.ui.screens.chat.ChatOutbox
import fogsong.yoke.ui.screens.chat.OutboxJournal
import fogsong.yoke.ui.screens.chat.deliverTo
import kotlinx.coroutines.MainScope

/**
 * Process-local singleton container shared by MainActivity and SettingsActivity
 * inside the UI process (never initialized in the :node background process).
 * Ensures cookie/logout/download/image-cache state stays strictly synchronized across Activities.
 */
internal class NativeAppContainer private constructor(context: Context) {
    private val appContext = context.applicationContext
    val permissionPrompts = PermissionPrompts()
    val appearanceStore = AppearanceStore.create(appContext)
    val cookieJar = CenterCookieJar.create(appContext)
    lateinit var imageLoader: ImageLoader
        private set
    val outbox: ChatOutbox by lazy {
        ChatOutbox(MainScope(), OutboxJournal.open(appContext), drafts = appearanceStore) { item, rememberImages ->
            item.deliverTo(centerClient, appContext, rememberImages)
        }
    }
    val centerClient: CenterClient = CenterClient(
        cookieJar = cookieJar,
        onLoggedOut = {
            outbox.clear()
            if (::imageLoader.isInitialized) imageLoader.clearCache()
        },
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
