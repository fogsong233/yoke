package fogsong.yoke

import fogsong.yoke.control.ShizukuBridge
import fogsong.yoke.control.ShizukuStatus
import fogsong.yoke.core.DeviceSetupGuide
import fogsong.yoke.core.NodeIpc
import fogsong.yoke.core.PairingDraft
import fogsong.yoke.core.SettingsSnapshot
import fogsong.yoke.core.UiText
import fogsong.yoke.runtime.CodexSelection
import fogsong.yoke.runtime.LoginMode
import fogsong.yoke.ui.configureImmersiveEdgeToEdge

import android.Manifest
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ComponentName
import android.content.Intent
import android.content.ServiceConnection
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.Message
import android.os.Messenger
import android.os.PersistableBundle
import android.os.RemoteException
import android.view.WindowManager
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.Logout
import androidx.compose.material.icons.automirrored.rounded.OpenInNew
import androidx.compose.material.icons.rounded.AccessibilityNew
import androidx.compose.material.icons.rounded.AccountCircle
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.AutoAwesome
import androidx.compose.material.icons.rounded.BatteryChargingFull
import androidx.compose.material.icons.rounded.Cast
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.CleaningServices
import androidx.compose.material.icons.rounded.Computer
import androidx.compose.material.icons.rounded.ContentCopy
import androidx.compose.material.icons.rounded.Delete
import androidx.compose.material.icons.rounded.DeveloperMode
import androidx.compose.material.icons.rounded.Devices
import androidx.compose.material.icons.rounded.Download
import androidx.compose.material.icons.rounded.FolderOpen
import androidx.compose.material.icons.rounded.Hub
import androidx.compose.material.icons.rounded.Layers
import androidx.compose.material.icons.rounded.Memory
import androidx.compose.material.icons.rounded.Notifications
import androidx.compose.material.icons.rounded.Palette
import androidx.compose.material.icons.rounded.Psychology
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Security
import androidx.compose.material.icons.rounded.Tune
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LargeTopAppBar
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.ViewModelProvider
import fogsong.yoke.data.auth.AppearancePrefs
import fogsong.yoke.data.auth.BloomTone
import fogsong.yoke.logic.CenterClient
import fogsong.yoke.data.download.DownloadFileHelper
import fogsong.yoke.data.download.DownloadStore
import fogsong.yoke.data.model.IssuedNodeCredentials
import fogsong.yoke.app.NativeAppContainer
import fogsong.yoke.data.model.RegisteredNode
import fogsong.yoke.data.model.RemoteSettingsSnapshot
import fogsong.yoke.data.auth.ThemeMode
import fogsong.yoke.ui.components.MarkdownView
import fogsong.yoke.ui.components.CircularRevealPulse
import fogsong.yoke.ui.screens.downloads.DownloadsScreen
import fogsong.yoke.ui.screens.settings.RemoteSettingsEditor
import fogsong.yoke.ui.theme.BloomExpressiveTheme
import fogsong.yoke.ui.theme.LocalSemanticColors
import fogsong.yoke.ui.theme.SettingsDivider
import fogsong.yoke.ui.theme.SettingsGroupCard
import fogsong.yoke.ui.theme.SettingsIconBadge
import fogsong.yoke.ui.theme.SettingsNavRow
import fogsong.yoke.ui.theme.SettingsSectionHeader
import fogsong.yoke.ui.theme.SettingsSliderRow
import fogsong.yoke.ui.theme.SettingsSwitchRow
import fogsong.yoke.ui.theme.StatusPill
import java.util.UUID
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import fogsong.yoke.app.singleViewModelFactory
import fogsong.yoke.ui.screens.permissions.PermissionPrompt
import fogsong.yoke.ui.screens.settings.SettingsPage
import fogsong.yoke.ui.screens.settings.SettingsRootScreen
import fogsong.yoke.ui.screens.settings.SettingsViewModel
import rikka.shizuku.Shizuku

internal class SettingsActivity : ComponentActivity() {
    private val pairing by lazy { ViewModelProvider(this)[PairingDraft::class.java] }
    private val viewModel by lazy {
        ViewModelProvider(
            this,
            singleViewModelFactory { SettingsViewModel(app.centerClient) },
        )[SettingsViewModel::class.java]
    }
    private val guide by lazy { DeviceSetupGuide(this) }
    private val app by lazy { NativeAppContainer.get(this) }
    private val appearanceStore get() = app.appearanceStore
    private val centerClient get() = app.centerClient
    private val downloadStore get() = app.downloadStore
    private val imageLoader get() = app.imageLoader
    private val main = Handler(Looper.getMainLooper())
    private var snapshot by mutableStateOf<SettingsSnapshot?>(null)
    private var launchWhenReady: String? = null
    private var autoLogin: LoginMode? = null
    private var askedNotifications = false
    private var started = false
    private var service: Messenger? = null
    private var binding: ServiceConnection? = null
    private val reply = Messenger(Handler(main.looper, ::receive))
    private val retryBinding = Runnable(::bindNode)
    private val shizukuPermissionListener = Shizuku.OnRequestPermissionResultListener { requestCode, grantResult ->
        if (requestCode != ShizukuBridge.PERMISSION_REQUEST_CODE) return@OnRequestPermissionResultListener
        val granted = grantResult == PackageManager.PERMISSION_GRANTED
        toast(if (granted) UiText.shizuku_granted_toast else UiText.shizuku_denied_toast)
        if (service != null) {
            send(NodeIpc.SETTINGS_REFRESH)
            if (granted && snapshot?.shizukuKeepAlive == true) {
                send(NodeIpc.SETTINGS_SHIZUKU_RESTORE)
            }
        }
    }

    private val notificationPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) {
        if (service != null) send(NodeIpc.SETTINGS_REFRESH)
    }

    private val audioPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { granted ->
        if (service != null) send(NodeIpc.SETTINGS_SET_SHARE_AUDIO) { putBoolean("enabled", granted) }
        if (!granted) toast(UiText.audio_permission_denied_sharing_video_only)
    }

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        configureImmersiveEdgeToEdge(this)
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        launchWhenReady = state?.getString("launchWhenReady")
        autoLogin = LoginMode.fromWeb(state?.getString("autoLogin") ?: intent.getStringExtra(NodeIpc.LOGIN_MODE))
        intent.removeExtra(NodeIpc.LOGIN_MODE)
        intent.getStringExtra("page")?.let { name ->
            viewModel.navigateByName(name)
        }
        startNode(NodeIpc.START)

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (!viewModel.popBack()) {
                    isEnabled = false
                    onBackPressedDispatcher.onBackPressed()
                    isEnabled = true
                }
            }
        })

        setContent {
            val prefs by appearanceStore.state.collectAsState()
            val currentPage by viewModel.currentPage.collectAsState()
            BloomExpressiveTheme(prefs = prefs) {
                SettingsRootScreen(
                    page = currentPage,
                    onNavigate = viewModel::navigate,
                    onBack = { if (!viewModel.popBack()) finish() },
                    prefs = prefs,
                    onUpdatePrefs = { appearanceStore.update(it) },
                    nodeState = snapshot,
                    pairing = pairing,
                    centerClient = centerClient,
                    downloadStore = downloadStore,
                    developerHint = guide.developerHint,
                    onRefreshAll = { send(NodeIpc.SETTINGS_REFRESH) { putBoolean("account", true) } },
                    onStartLogin = ::startLogin,
                    onCancelLogin = {
                        launchWhenReady = null
                        send(NodeIpc.SETTINGS_CANCEL_LOGIN)
                    },
                    onOpenBrowser = ::openBrowser,
                    onCopyText = ::copySensitive,
                    onCopyDiagnostics = ::copyDiagnostics,
                    onSaveModel = ::saveModel,
                    onSaveCenter = { payload ->
                        send(NodeIpc.SETTINGS_SAVE_CENTER) { putString("text", payload.toString()) }
                    },
                    onStopProjection = { startNode(NodeIpc.STOP_PROJECTION) },
                    onAiControlScope = { scope -> send(NodeIpc.SETTINGS_SET_AI_CONTROL_SCOPE) { putString("scope", scope.name) } },
                    onToggleTrustControl = ::toggleTrustControl,
                    onToggleAllowSelfControl = ::toggleAllowSelfControl,
                    onToggleShizukuKeepAlive = ::toggleShizukuKeepAlive,
                    onShizukuAction = ::handleShizukuAction,
                    onToggleShareAudio = ::toggleShareAudio,
                    onAccessibility = guide::accessibility,
                    onOverlay = guide::overlay,
                    onAllFilesAccess = guide::allFilesAccess,
                    onNotifications = ::requestNotifications,
                    onFullScreenNotifications = if (Build.VERSION.SDK_INT >= 34) guide::fullScreenNotifications else null,
                    onBattery = guide::battery,
                    onDeveloperOptions = guide::developerOptions,
                    onClearImageCache = {
                        imageLoader.clearCache()
                        toast(UiText.image_cache_cleared)
                    },
                )
                PermissionPrompt(lifecycle, centerClient, app.permissionPrompts)
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        autoLogin = LoginMode.fromWeb(intent.getStringExtra(NodeIpc.LOGIN_MODE))
        if (autoLogin != null) viewModel.navigate(SettingsPage.LOCAL_NODE)
        requestAutoLogin()
    }

    override fun onStart() {
        super.onStart()
        started = true
        runCatching { Shizuku.addRequestPermissionResultListener(shizukuPermissionListener) }
        appearanceStore.reload()
        app.onActivityStarted()
        bindNode()
    }

    override fun onResume() {
        super.onResume()
        if (service != null) send(NodeIpc.SETTINGS_REFRESH)
    }

    override fun onStop() {
        started = false
        runCatching { Shizuku.removeRequestPermissionResultListener(shizukuPermissionListener) }
        app.onActivityStopped()
        main.removeCallbacks(retryBinding)
        if (service != null) send(NodeIpc.SETTINGS_UNSUBSCRIBE)
        binding?.let(::dropBinding)
        super.onStop()
    }

    override fun onDestroy() {
        super.onDestroy()
    }

    override fun onSaveInstanceState(out: Bundle) {
        out.putString("launchWhenReady", launchWhenReady)
        out.putString("autoLogin", autoLogin?.wire)
        super.onSaveInstanceState(out)
    }

    private fun bindNode() {
        if (!started || binding != null) return
        val next = object : ServiceConnection {
            override fun onServiceConnected(name: ComponentName, binder: IBinder) {
                if (binding !== this) return
                service = Messenger(binder)
                send(NodeIpc.SETTINGS_SUBSCRIBE)
            }

            override fun onServiceDisconnected(name: ComponentName) = dropBinding(this)
            override fun onBindingDied(name: ComponentName) = dropBinding(this)
            override fun onNullBinding(name: ComponentName) = dropBinding(this)
        }
        binding = next
        if (!bindService(Intent(this, AndroidNodeService::class.java), next, BIND_AUTO_CREATE)) {
            binding = null
            main.postDelayed(retryBinding, 500)
        }
    }

    private fun dropBinding(previous: ServiceConnection) {
        if (binding !== previous) return
        binding = null
        service = null
        unbindService(previous)
        if (started) {
            snapshot = null
            main.postDelayed(retryBinding, 500)
        }
    }

    private fun send(what: Int, data: Bundle.() -> Unit = {}): Boolean {
        val target = service
        if (target != null) try {
            target.send(Message.obtain(null, what).apply { replyTo = reply; this.data = Bundle().apply(data) })
            return true
        } catch (_: RemoteException) {
            binding?.let(::dropBinding)
        }
        toast(UiText.connecting_to_local_node_try_again_shortly)
        return false
    }

    private fun receive(message: Message): Boolean {
        if (!started) return true
        when (message.what) {
            NodeIpc.NATIVE_STATUS -> toast(message.data.getString("text").orEmpty())
            NodeIpc.SETTINGS_STATE -> {
                val text = message.data.getString("text") ?: return true
                val state = runCatching { SettingsSnapshot.parse(JSONObject(text)) }.getOrNull() ?: return true
                pairing.sync(state.config)
                snapshot = state
                centerClient.configure(state.config.address)
                val login = state.codex.login
                if (login != null && login.mode == LoginMode.CHATGPT && login.url != null && login.id == launchWhenReady) {
                    launchWhenReady = null
                    openBrowser(login.url)
                }
                requestAutoLogin()
            }
            NodeIpc.READY -> Unit
            else -> return false
        }
        return true
    }

    private fun requestAutoLogin() {
        if (service == null || snapshot == null) return
        autoLogin?.let { mode ->
            autoLogin = null
            if (snapshot?.codex?.login == null && snapshot?.busy == false) startLogin(mode, null)
        }
    }

    private fun startLogin(mode: LoginMode, key: String? = null) {
        val id = UUID.randomUUID().toString()
        if (send(NodeIpc.LOGIN) {
                putString("mode", mode.wire)
                putString("id", id)
                if (key != null) putString("key", key)
            } && mode == LoginMode.CHATGPT
        ) {
            launchWhenReady = id
        }
    }

    private fun saveModel(selection: CodexSelection) {
        send(NodeIpc.SETTINGS_SAVE_MODEL) { putString("text", selection.wire().toString()) }
    }

    private fun openBrowser(url: String) {
        runCatching { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addCategory(Intent.CATEGORY_BROWSABLE)) }
            .onFailure { toast(UiText.could_not_open_the_browser) }
    }

    private fun copySensitive(label: String, value: String) {
        val clipboard = getSystemService(ClipboardManager::class.java)
        clipboard.setPrimaryClip(
            ClipData.newPlainText(label, value).apply {
                description.extras = PersistableBundle().apply { putBoolean("android.content.extra.IS_SENSITIVE", true) }
            },
        )
        toast(UiText.copied(label))
    }

    private fun copyDiagnostics(lines: List<String>) {
        if (lines.isEmpty()) return
        val clipboard = getSystemService(ClipboardManager::class.java)
        clipboard.setPrimaryClip(ClipData.newPlainText(UiText.yoke_diagnostics, lines.joinToString("\n")))
        toast(UiText.diagnostics_copied)
    }

    private fun requestNotifications() {
        if (Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED &&
            (!askedNotifications || shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS))
        ) {
            askedNotifications = true
            notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
        } else {
            guide.notifications()
        }
    }

    private fun toggleTrustControl(enabled: Boolean) {
        send(NodeIpc.SETTINGS_SET_TRUST_CONTROL) { putBoolean("enabled", enabled) }
    }

    private fun toggleAllowSelfControl(enabled: Boolean) {
        send(NodeIpc.SETTINGS_SET_ALLOW_SELF_CONTROL) { putBoolean("enabled", enabled) }
    }

    private fun toggleShizukuKeepAlive(enabled: Boolean) {
        if (enabled && ShizukuBridge.status(this) == ShizukuStatus.PERMISSION_REQUIRED) {
            ShizukuBridge.requestPermission()
        }
        send(NodeIpc.SETTINGS_SET_SHIZUKU_KEEP_ALIVE) { putBoolean("enabled", enabled) }
    }

    private fun handleShizukuAction() {
        when (ShizukuBridge.status(this)) {
            ShizukuStatus.NOT_INSTALLED -> toast(UiText.shizuku_not_installed)
            ShizukuStatus.NOT_RUNNING -> {
                val launch = packageManager.getLaunchIntentForPackage("moe.shizuku.privileged.api")
                if (launch != null) runCatching { startActivity(launch) }
                else toast(UiText.shizuku_not_running)
            }
            ShizukuStatus.PERMISSION_REQUIRED -> {
                if (!ShizukuBridge.requestPermission()) toast(UiText.shizuku_not_running)
            }
            ShizukuStatus.AUTHORIZED -> {
                send(NodeIpc.SETTINGS_SHIZUKU_RESTORE)
            }
        }
    }

    private fun toggleShareAudio(enabled: Boolean) {
        if (!enabled) {
            send(NodeIpc.SETTINGS_SET_SHARE_AUDIO) { putBoolean("enabled", false) }
            return
        }
        if (Build.VERSION.SDK_INT < 29) {
            toast(UiText.system_audio_sharing_requires_android_10_or)
            return
        }
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            send(NodeIpc.SETTINGS_SET_SHARE_AUDIO) { putBoolean("enabled", true) }
        } else {
            audioPermissionLauncher.launch(Manifest.permission.RECORD_AUDIO)
        }
    }

    private fun startNode(action: String) {
        val intent = Intent(this, AndroidNodeService::class.java).setAction(action)
        runCatching { startForegroundService(intent) }.onFailure { toast(UiText.could_not_start_the_local_node) }
    }

    private fun toast(text: String) {
        if (text.isNotBlank()) Toast.makeText(this, text, Toast.LENGTH_SHORT).show()
    }
}

