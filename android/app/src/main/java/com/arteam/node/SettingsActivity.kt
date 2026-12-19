package com.arteam.node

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
import com.arteam.node.client.AppearancePrefs
import com.arteam.node.client.AppearanceStore
import com.arteam.node.client.BloomTone
import com.arteam.node.client.CenterClient
import com.arteam.node.client.CenterCookieJar
import com.arteam.node.client.DownloadFileHelper
import com.arteam.node.client.DownloadStore
import com.arteam.node.client.ImageLoader
import com.arteam.node.client.IssuedNodeCredentials
import com.arteam.node.client.RegisteredNode
import com.arteam.node.client.RemoteSettingsSnapshot
import com.arteam.node.client.ThemeMode
import com.arteam.node.ui.markdown.MarkdownView
import com.arteam.node.ui.motion.CircularRevealPulse
import com.arteam.node.ui.panels.DownloadsScreen
import com.arteam.node.ui.panels.RemoteSettingsEditor
import com.arteam.node.ui.theme.BloomExpressiveTheme
import com.arteam.node.ui.theme.LocalSemanticColors
import com.arteam.node.ui.theme.SettingsDivider
import com.arteam.node.ui.theme.SettingsGroupCard
import com.arteam.node.ui.theme.SettingsIconBadge
import com.arteam.node.ui.theme.SettingsNavRow
import com.arteam.node.ui.theme.SettingsSectionHeader
import com.arteam.node.ui.theme.SettingsSliderRow
import com.arteam.node.ui.theme.SettingsSwitchRow
import com.arteam.node.ui.theme.StatusPill
import java.util.UUID
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

private enum class SettingsPage(val title: String) {
    ROOT("设置"),
    APPEARANCE("外观与显示"),
    CENTER_GENERAL("Center 与工作区"),
    LOCAL_NODE("本机节点与 Codex"),
    DEVICES("设备管理与注册"),
    PERMISSIONS("屏幕共享与权限"),
    DOWNLOADS("下载管理"),
    ADVANCED("诊断与高级"),
}

internal class SettingsActivity : ComponentActivity() {
    private val pairing by lazy { ViewModelProvider(this)[PairingDraft::class.java] }
    private val guide by lazy { DeviceSetupGuide(this) }
    private val appearanceStore by lazy { AppearanceStore.create(this) }
    private val centerClient by lazy { CenterClient(CenterCookieJar.create(this)) }
    private val downloadStore by lazy { DownloadStore(this, { centerClient.httpClient }, { centerClient.currentOrigin }) }
    private val imageLoader by lazy { ImageLoader(this, { centerClient.httpClient }, { centerClient.currentOrigin }) }
    private val main = Handler(Looper.getMainLooper())
    private var snapshot by mutableStateOf<SettingsSnapshot?>(null)
    private var currentPage by mutableStateOf(SettingsPage.ROOT)
    private var launchWhenReady: String? = null
    private var autoLogin: LoginMode? = null
    private var askedNotifications = false
    private var started = false
    private var service: Messenger? = null
    private var binding: ServiceConnection? = null
    private val reply = Messenger(Handler(main.looper, ::receive))
    private val retryBinding = Runnable(::bindNode)

    private val notificationPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) {
        if (service != null) send(NodeIpc.SETTINGS_REFRESH)
    }

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        configureImmersiveEdgeToEdge(this)
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        launchWhenReady = state?.getString("launchWhenReady")
        autoLogin = LoginMode.fromWeb(state?.getString("autoLogin") ?: intent.getStringExtra(NodeIpc.LOGIN_MODE))
        intent.removeExtra(NodeIpc.LOGIN_MODE)
        intent.getStringExtra("page")?.let { name ->
            SettingsPage.entries.firstOrNull { it.name.equals(name, ignoreCase = true) }?.let { currentPage = it }
        }
        startNode(NodeIpc.START)

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (currentPage != SettingsPage.ROOT) {
                    currentPage = SettingsPage.ROOT
                } else {
                    isEnabled = false
                    onBackPressedDispatcher.onBackPressed()
                    isEnabled = true
                }
            }
        })

        setContent {
            val prefs by appearanceStore.state.collectAsState()
            BloomExpressiveTheme(prefs = prefs) {
                MergedSettingsApp(
                    page = currentPage,
                    onNavigate = { currentPage = it },
                    onBack = {
                        if (currentPage != SettingsPage.ROOT) currentPage = SettingsPage.ROOT else finish()
                    },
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
                    onAccessibility = guide::accessibility,
                    onOverlay = guide::overlay,
                    onAllFilesAccess = guide::allFilesAccess,
                    onNotifications = ::requestNotifications,
                    onBattery = guide::battery,
                    onDeveloperOptions = guide::developerOptions,
                    onClearImageCache = {
                        imageLoader.clearCache()
                        toast("图片缓存已清理")
                    },
                )
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        autoLogin = LoginMode.fromWeb(intent.getStringExtra(NodeIpc.LOGIN_MODE))
        if (autoLogin != null) currentPage = SettingsPage.LOCAL_NODE
        requestAutoLogin()
    }

    override fun onStart() {
        super.onStart()
        started = true
        appearanceStore.reload()
        centerClient.setForeground(true)
        bindNode()
    }

    override fun onResume() {
        super.onResume()
        if (service != null) send(NodeIpc.SETTINGS_REFRESH)
    }

    override fun onStop() {
        started = false
        centerClient.setForeground(false)
        main.removeCallbacks(retryBinding)
        if (service != null) send(NodeIpc.SETTINGS_UNSUBSCRIBE)
        binding?.let(::dropBinding)
        super.onStop()
    }

    override fun onDestroy() {
        centerClient.close()
        downloadStore.close()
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
        toast("本机节点正在连接，请稍后重试")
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
            .onFailure { toast("无法打开系统浏览器") }
    }

    private fun copySensitive(label: String, value: String) {
        val clipboard = getSystemService(ClipboardManager::class.java)
        clipboard.setPrimaryClip(
            ClipData.newPlainText(label, value).apply {
                description.extras = PersistableBundle().apply { putBoolean("android.content.extra.IS_SENSITIVE", true) }
            },
        )
        toast("${label}已复制")
    }

    private fun copyDiagnostics(lines: List<String>) {
        if (lines.isEmpty()) return
        val clipboard = getSystemService(ClipboardManager::class.java)
        clipboard.setPrimaryClip(ClipData.newPlainText("Arteam 诊断日志", lines.joinToString("\n")))
        toast("诊断日志已复制")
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

    private fun startNode(action: String) {
        val intent = Intent(this, AndroidNodeService::class.java).setAction(action)
        runCatching { startForegroundService(intent) }.onFailure { toast("无法启动本机节点") }
    }

    private fun toast(text: String) {
        if (text.isNotBlank()) Toast.makeText(this, text, Toast.LENGTH_SHORT).show()
    }
}

@Composable
private fun MergedSettingsApp(
    page: SettingsPage,
    onNavigate: (SettingsPage) -> Unit,
    onBack: () -> Unit,
    prefs: AppearancePrefs,
    onUpdatePrefs: ((AppearancePrefs) -> AppearancePrefs) -> Unit,
    nodeState: SettingsSnapshot?,
    pairing: PairingDraft,
    centerClient: CenterClient,
    downloadStore: DownloadStore,
    developerHint: String?,
    onRefreshAll: () -> Unit,
    onStartLogin: (LoginMode, String?) -> Unit,
    onCancelLogin: () -> Unit,
    onOpenBrowser: (String) -> Unit,
    onCopyText: (String, String) -> Unit,
    onCopyDiagnostics: (List<String>) -> Unit,
    onSaveModel: (CodexSelection) -> Unit,
    onSaveCenter: (JSONObject) -> Unit,
    onStopProjection: () -> Unit,
    onAccessibility: () -> Unit,
    onOverlay: () -> Unit,
    onAllFilesAccess: () -> Unit,
    onNotifications: () -> Unit,
    onBattery: () -> Unit,
    onDeveloperOptions: () -> Unit,
    onClearImageCache: () -> Unit,
) {
    AnimatedContent(
        targetState = page,
        transitionSpec = {
            val forward = targetState != SettingsPage.ROOT
            (fadeIn(tween(180)) + slideInHorizontally(tween(220)) { if (forward) it / 6 else -it / 6 }) togetherWith
                (fadeOut(tween(140)) + slideOutHorizontally(tween(180)) { if (forward) -it / 6 else it / 6 })
        },
        label = "settings_nav",
    ) { target ->
        when (target) {
            SettingsPage.ROOT -> RootSettingsPage(
                prefs = prefs,
                nodeState = nodeState,
                centerClient = centerClient,
                downloadStore = downloadStore,
                onBack = onBack,
                onNavigate = onNavigate,
                onRefresh = onRefreshAll,
            )
            SettingsPage.APPEARANCE -> AppearanceSettingsPage(prefs, onUpdatePrefs, onBack)
            SettingsPage.CENTER_GENERAL -> CenterGeneralSettingsPage(centerClient, nodeState, onBack)
            SettingsPage.LOCAL_NODE -> LocalNodeSettingsPage(
                state = nodeState,
                pairing = pairing,
                onBack = onBack,
                onRefresh = onRefreshAll,
                onSaveCenter = onSaveCenter,
                onStartLogin = onStartLogin,
                onCancelLogin = onCancelLogin,
                onOpenBrowser = onOpenBrowser,
                onCopyCode = { onCopyText("Codex 设备码", it) },
                onSaveModel = onSaveModel,
            )
            SettingsPage.DEVICES -> DevicesSettingsPage(centerClient, onCopyText, onBack)
            SettingsPage.PERMISSIONS -> PermissionsSettingsPage(
                state = nodeState,
                developerHint = developerHint,
                onBack = onBack,
                onStopProjection = onStopProjection,
                onAccessibility = onAccessibility,
                onOverlay = onOverlay,
                onAllFilesAccess = onAllFilesAccess,
                onNotifications = onNotifications,
                onBattery = onBattery,
                onDeveloperOptions = onDeveloperOptions,
            )
            SettingsPage.DOWNLOADS -> DownloadsScreen(store = downloadStore, onBack = onBack)
            SettingsPage.ADVANCED -> AdvancedSettingsPage(
                state = nodeState,
                developerHint = developerHint,
                onBack = onBack,
                onCopyDiagnostics = onCopyDiagnostics,
                onStartLogin = onStartLogin,
                onClearImageCache = onClearImageCache,
                onBattery = onBattery,
                onDeveloperOptions = onDeveloperOptions,
            )
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun RootSettingsPage(
    prefs: AppearancePrefs,
    nodeState: SettingsSnapshot?,
    centerClient: CenterClient,
    downloadStore: DownloadStore,
    onBack: () -> Unit,
    onNavigate: (SettingsPage) -> Unit,
    onRefresh: () -> Unit,
) {
    val semantic = LocalSemanticColors.current
    val centerState by centerClient.state.collectAsState()
    val downloads by downloadStore.entries.collectAsState()
    val scrollBehavior = TopAppBarDefaults.exitUntilCollapsedScrollBehavior()

    Scaffold(
        modifier = Modifier.nestedScroll(scrollBehavior.nestedScrollConnection),
        containerColor = MaterialTheme.colorScheme.background,
        contentWindowInsets = WindowInsets.safeDrawing,
        topBar = {
            LargeTopAppBar(
                title = { Text("设置", fontWeight = FontWeight.Medium) },
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Rounded.ArrowBack, contentDescription = "返回")
                    }
                },
                actions = {
                    IconButton(onClick = onRefresh) {
                        Icon(Icons.Rounded.Refresh, contentDescription = "刷新状态")
                    }
                },
                scrollBehavior = scrollBehavior,
                colors = TopAppBarDefaults.largeTopAppBarColors(
                    containerColor = MaterialTheme.colorScheme.background,
                    scrolledContainerColor = MaterialTheme.colorScheme.surfaceContainer,
                ),
            )
        },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .consumeWindowInsets(padding)
                .navigationBarsPadding()
                .verticalScroll(rememberScrollState())
                .padding(bottom = 24.dp),
        ) {
            SettingsSectionHeader("个性化")
            SettingsGroupCard {
                SettingsNavRow(
                    icon = Icons.Rounded.Palette,
                    title = "外观与显示",
                    summary = "${prefs.tone.label} · ${prefs.themeMode.label} · ${prefs.readingSizeSp.toInt()}sp",
                    onClick = { onNavigate(SettingsPage.APPEARANCE) },
                )
            }

            SettingsSectionHeader("连接与账号")
            SettingsGroupCard {
                val nodeSummary = nodeState?.let {
                    "${it.center.phase.label} · ${it.codex.accountLabel}"
                } ?: "正在连接本机节点…"
                SettingsNavRow(
                    icon = Icons.Rounded.AccountCircle,
                    title = "本机节点与 Codex",
                    summary = nodeSummary,
                    trailingBadge = {
                        nodeState?.let {
                            val (bg, fg) = when (it.center.phase) {
                                CenterPhase.ONLINE -> semantic.successContainer to semantic.success
                                CenterPhase.ERROR -> MaterialTheme.colorScheme.errorContainer to MaterialTheme.colorScheme.onErrorContainer
                                else -> MaterialTheme.colorScheme.surfaceContainerHighest to MaterialTheme.colorScheme.onSurfaceVariant
                            }
                            StatusPill(it.center.phase.label, bg, fg)
                        }
                    },
                    onClick = { onNavigate(SettingsPage.LOCAL_NODE) },
                )
                SettingsDivider()
                SettingsNavRow(
                    icon = Icons.Rounded.Hub,
                    title = "Center 与工作区",
                    summary = centerState.centerOrigin ?: "默认模型、归档与登录会话",
                    onClick = { onNavigate(SettingsPage.CENTER_GENERAL) },
                )
                SettingsDivider()
                val onlineHosts = centerState.hosts.count { it.connected }
                SettingsNavRow(
                    icon = Icons.Rounded.Devices,
                    title = "设备管理与注册",
                    summary = if (centerState.hosts.isNotEmpty()) "$onlineHosts/${centerState.hosts.size} 台设备在线 · 注册与吊销" else "管理设备令牌与 P2P 状态",
                    onClick = { onNavigate(SettingsPage.DEVICES) },
                )
            }

            SettingsSectionHeader("系统与存储")
            SettingsGroupCard {
                val permSummary = nodeState?.permissions?.let { p ->
                    when {
                        p.projection -> "屏幕共享中"
                        p.accessibility && p.overlay -> "无障碍与悬浮条已就绪"
                        else -> "点击配置屏幕共享与系统权限"
                    }
                } ?: "无障碍、悬浮急停条、文件访问"
                SettingsNavRow(
                    icon = Icons.Rounded.Security,
                    title = "屏幕共享与权限",
                    summary = permSummary,
                    onClick = { onNavigate(SettingsPage.PERMISSIONS) },
                )
                SettingsDivider()
                val dlSize = remember(downloads) { DownloadFileHelper.formatBytes(downloadStore.totalCompletedBytes()) }
                SettingsNavRow(
                    icon = Icons.Rounded.Download,
                    title = "下载管理",
                    summary = "${downloads.size} 项记录" + if (dlSize.isNotBlank()) " · $dlSize" else "",
                    onClick = { onNavigate(SettingsPage.DOWNLOADS) },
                )
            }

            SettingsSectionHeader("高级")
            SettingsGroupCard {
                SettingsNavRow(
                    icon = Icons.Rounded.Tune,
                    title = "诊断与高级",
                    summary = "脱敏日志、缓存清理、API Key 与后台保活",
                    onClick = { onNavigate(SettingsPage.ADVANCED) },
                )
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun AppearanceSettingsPage(
    prefs: AppearancePrefs,
    onUpdate: ((AppearancePrefs) -> AppearancePrefs) -> Unit,
    onBack: () -> Unit,
) {
    var revealOrigin by remember { mutableStateOf<Offset?>(null) }
    val revealKey = "${prefs.tone.index}:${prefs.themeMode.wire}:${prefs.dynamicColor}"
    CircularRevealPulse(
        triggerKey = revealKey,
        origin = revealOrigin,
        rippleColor = MaterialTheme.colorScheme.primary,
        modifier = Modifier.fillMaxSize(),
    ) {
        SettingsSubScaffold("外观与显示", onBack) {
            SettingsSectionHeader("主题模式")
            SettingsGroupCard {
                Box(modifier = Modifier.fillMaxWidth().padding(16.dp)) {
                    SingleChoiceSegmentedButtonRow(modifier = Modifier.fillMaxWidth()) {
                        ThemeMode.entries.forEachIndexed { idx, mode ->
                            SegmentedButton(
                                shape = SegmentedButtonDefaults.itemShape(idx, ThemeMode.entries.size),
                                onClick = { onUpdate { it.copy(themeMode = mode) } },
                                selected = prefs.themeMode == mode,
                            ) { Text(mode.label) }
                        }
                    }
                }
            }

            SettingsSectionHeader("Bloom 色板")
            SettingsGroupCard {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 14.dp),
                    horizontalArrangement = Arrangement.SpaceEvenly,
                ) {
                    BloomTone.entries.forEach { tone ->
                        val selected = prefs.tone == tone && !prefs.dynamicColor
                        var centerOffset by remember { mutableStateOf<Offset?>(null) }
                        Column(
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(6.dp),
                            modifier = Modifier
                                .onGloballyPositioned { coords ->
                                    val pos = coords.positionInRoot()
                                    centerOffset = Offset(pos.x + coords.size.width / 2f, pos.y + coords.size.height / 2f)
                                }
                                .clickable {
                                    revealOrigin = centerOffset
                                    onUpdate { it.copy(tone = tone, dynamicColor = false) }
                                },
                        ) {
                            Box(
                                modifier = Modifier
                                    .size(44.dp)
                                    .clip(CircleShape)
                                    .background(Color(tone.swatchHex))
                                    .border(
                                        width = if (selected) 3.dp else 0.dp,
                                        color = if (selected) MaterialTheme.colorScheme.onSurface else Color.Transparent,
                                        shape = CircleShape,
                                    ),
                                contentAlignment = Alignment.Center,
                            ) {
                                if (selected) Icon(Icons.Rounded.Check, contentDescription = null, tint = Color.White)
                            }
                            Text(
                                tone.label,
                                style = MaterialTheme.typography.labelMedium,
                                fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                            )
                        }
                    }
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    SettingsDivider()
                    SettingsSwitchRow(
                        icon = Icons.Rounded.AutoAwesome,
                        title = "Material You 动态取色",
                        summary = "从系统壁纸提取配色（Android 12+）",
                        checked = prefs.dynamicColor,
                        onCheckedChange = { checked -> onUpdate { it.copy(dynamicColor = checked) } },
                    )
                }
            }

            SettingsSectionHeader("阅读与交互")
            SettingsGroupCard {
                SettingsSliderRow(
                    icon = Icons.Rounded.Tune,
                    title = "阅读字号",
                    valueLabel = "${prefs.readingSizeSp.toInt()}sp",
                    value = prefs.readingSizeSp,
                    valueRange = 13f..18f,
                    steps = 4,
                    onValueChange = { v -> onUpdate { it.copy(readingSizeSp = v) } },
                )
                SettingsDivider()
                SettingsSwitchRow(
                    icon = Icons.Rounded.Layers,
                    title = "紧凑消息间距",
                    summary = "在同屏展示更多对话内容",
                    checked = prefs.compactMode,
                    onCheckedChange = { c -> onUpdate { it.copy(compactMode = c) } },
                )
                SettingsDivider()
                SettingsSwitchRow(
                    icon = Icons.Rounded.Download,
                    title = "流式输出自动滚底",
                    summary = "处于底部时跟随最新回复滚动",
                    checked = prefs.autoScroll,
                    onCheckedChange = { c -> onUpdate { it.copy(autoScroll = c) } },
                )
            }

            SettingsSectionHeader("实时预览")
            Surface(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
                shape = RoundedCornerShape(24.dp),
                color = MaterialTheme.colorScheme.surfaceContainerLow,
            ) {
                Box(Modifier.padding(16.dp)) {
                    MarkdownView(
                        markdown = "**Bloom 原生渲染**：支持 `inline code`、**中文加粗** 与数学公式 \$E = mc^2\$。",
                        selectable = false,
                    )
                }
            }
        }
    }
}

@Composable
private fun CenterGeneralSettingsPage(
    centerClient: CenterClient,
    nodeState: SettingsSnapshot?,
    onBack: () -> Unit,
) {
    val centerState by centerClient.state.collectAsState()
    val scope = rememberCoroutineScope()
    var statusMsg by remember { mutableStateOf<String?>(null) }

    SettingsSubScaffold("Center 与工作区", onBack) {
        SettingsSectionHeader("当前连接")
        SettingsGroupCard {
            val origin = centerState.centerOrigin ?: nodeState?.config?.address?.origin ?: "未配置"
            SettingsNavRow(
                icon = Icons.Rounded.Hub,
                title = "Center 地址",
                summary = origin,
                enabled = false,
                onClick = {},
            )
        }

        RemoteSettingsEditor(
            centerClient = centerClient,
            centerState = centerState,
            initialHostId = null,
        )

        statusMsg?.let {
            Text(it, color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(horizontal = 20.dp, vertical = 6.dp))
        }

        SettingsSectionHeader("会话与全局操作")
        SettingsGroupCard {
            SettingsNavRow(
                icon = Icons.Rounded.Refresh,
                title = "刷新全局模型目录",
                summary = "让在线节点重新发现最新可用模型",
                onClick = {
                    if (centerClient.refreshModels()) statusMsg = "已向在线节点发送刷新请求"
                },
            )
            SettingsDivider()
            SettingsNavRow(
                icon = Icons.AutoMirrored.Rounded.Logout,
                title = "退出 Center 登录",
                summary = "清除本机保存的会话 Cookie，不影响节点配对",
                iconBg = MaterialTheme.colorScheme.errorContainer,
                iconTint = MaterialTheme.colorScheme.onErrorContainer,
                onClick = {
                    scope.launch {
                        centerClient.logout()
                        statusMsg = "已退出 Center 登录"
                    }
                },
            )
        }
    }
}

@Composable
private fun LocalNodeSettingsPage(
    state: SettingsSnapshot?,
    pairing: PairingDraft,
    onBack: () -> Unit,
    onRefresh: () -> Unit,
    onSaveCenter: (JSONObject) -> Unit,
    onStartLogin: (LoginMode, String?) -> Unit,
    onCancelLogin: () -> Unit,
    onOpenBrowser: (String) -> Unit,
    onCopyCode: (String) -> Unit,
    onSaveModel: (CodexSelection) -> Unit,
) {
    SettingsSubScaffold("本机节点与 Codex", onBack, trailing = {
        IconButton(onClick = onRefresh, enabled = state != null) {
            Icon(Icons.Rounded.Refresh, contentDescription = "刷新")
        }
    }) {
        if (state == null) {
            LinearProgressIndicator(Modifier.fillMaxWidth())
            return@SettingsSubScaffold
        }
        val focus = LocalFocusManager.current
        SettingsSectionHeader("Center 配对")
        Surface(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
            shape = RoundedCornerShape(24.dp),
            color = MaterialTheme.colorScheme.surfaceContainerLow,
        ) {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(state.config.name + " · " + state.center.phase.label, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
                state.center.detail?.takeIf { state.center.phase == CenterPhase.ERROR }?.let {
                    Text(state.safeDiagnostic(it), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                }
                CenterFormFields(
                    url = pairing.url, onUrlChange = { pairing.url = it },
                    deviceId = pairing.id, onDeviceIdChange = { pairing.id = it },
                    deviceName = pairing.name, onDeviceNameChange = { pairing.name = it },
                    token = pairing.token, onTokenChange = { pairing.token = it },
                )
                Button(
                    onClick = { focus.clearFocus(); onSaveCenter(pairing.wire()) },
                    modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
                ) { Text("保存并重连") }
            }
        }

        SettingsSectionHeader("Codex 账号与默认模型")
        val codex = state.codex
        val catalog = codex.catalog
        val selection = state.selection
        val model = catalog.selectedModel(selection)
        var picker by rememberSaveable { mutableStateOf<String?>(null) }

        Surface(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
            shape = RoundedCornerShape(24.dp),
            color = MaterialTheme.colorScheme.surfaceContainerLow,
        ) {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(codex.accountLabel, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
                codex.error?.let {
                    Text(state.safeDiagnostic(it), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                }
                when {
                    codex.login != null -> {
                        val login = codex.login
                        if (login.code != null) {
                            SelectionContainer {
                                Text(login.code, color = MaterialTheme.colorScheme.primary, fontSize = 26.sp, fontFamily = FontFamily.Monospace, fontWeight = FontWeight.Bold)
                            }
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                FilledTonalButton(onClick = { onCopyCode(login.code) }) { Text("复制设备码") }
                                Button(onClick = { onOpenBrowser(login.url ?: DeviceAuthOutput.VERIFICATION_URL) }) { Text("打开激活页") }
                            }
                        } else {
                            LinearProgressIndicator(Modifier.fillMaxWidth())
                            login.url?.let { Button(onClick = { onOpenBrowser(it) }) { Text("打开浏览器完成授权") } }
                        }
                        TextButton(onClick = onCancelLogin) { Text("取消登录") }
                    }
                    catalog.account != null -> {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(catalog.account.email ?: "已登录", Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
                            TextButton(onClick = { onStartLogin(LoginMode.LOGOUT, null) }, enabled = !state.busy) { Text("退出登录") }
                        }
                    }
                    else -> {
                        Button(onClick = { onStartLogin(LoginMode.CHATGPT, null) }, enabled = !state.busy, modifier = Modifier.fillMaxWidth()) {
                            Text("ChatGPT 订阅登录")
                            Spacer(Modifier.width(6.dp))
                            Icon(Icons.AutoMirrored.Rounded.OpenInNew, contentDescription = null, modifier = Modifier.size(16.dp))
                        }
                        FilledTonalButton(onClick = { onStartLogin(LoginMode.DEVICE, null) }, enabled = !state.busy, modifier = Modifier.fillMaxWidth()) {
                            Text("设备码登录")
                        }
                    }
                }
                HorizontalDivider()
                SettingsNavRow(
                    icon = Icons.Rounded.Memory,
                    title = "默认模型",
                    summary = catalog.modelLabel(selection),
                    enabled = catalog.models.isNotEmpty(),
                    onClick = { picker = "model" },
                )
                SettingsNavRow(
                    icon = Icons.Rounded.Psychology,
                    title = "推理档位",
                    summary = selection.effort ?: model?.defaultEffort?.let { "自动 · $it" } ?: "跟随模型默认",
                    enabled = !model?.efforts.isNullOrEmpty(),
                    onClick = { picker = "effort" },
                )
            }
        }

        when (picker) {
            "model" -> SelectionBottomSheet(
                title = "默认模型",
                options = listOf(SheetOption<String?>(null, "跟随 Codex 默认", catalog.defaultModel()?.label)) +
                    catalog.models.map { SheetOption(it.name, it.label, it.name.takeIf { n -> n != it.label }) },
                selected = selection.model,
                onSelect = { onSaveModel(catalog.switchTo(it, selection)) },
                onDismiss = { picker = null },
            )
            "effort" -> SelectionBottomSheet(
                title = "推理档位",
                options = listOf(SheetOption<String?>(null, "跟随模型默认", model?.defaultEffort)) +
                    model?.efforts.orEmpty().map { SheetOption(it, it) },
                selected = selection.effort,
                onSelect = { onSaveModel(catalog.changeEffort(selection, it)) },
                onDismiss = { picker = null },
            )
        }
    }
}

@Composable
private fun DevicesSettingsPage(
    centerClient: CenterClient,
    onCopy: (String, String) -> Unit,
    onBack: () -> Unit,
) {
    val semantic = LocalSemanticColors.current
    val scope = rememberCoroutineScope()
    val centerState by centerClient.state.collectAsState()
    var nodes by remember { mutableStateOf<List<RegisteredNode>?>(null) }
    var unsupported by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var newId by remember { mutableStateOf("") }
    var newLabel by remember { mutableStateOf("") }
    var issued by remember { mutableStateOf<IssuedNodeCredentials?>(null) }
    var confirmRevoke by remember { mutableStateOf<String?>(null) }

    fun reload() {
        scope.launch {
            centerClient.listRegisteredNodes()
                .onSuccess { list ->
                    if (list == null) unsupported = true else {
                        nodes = list
                        error = null
                    }
                }
                .onFailure { error = it.message }
        }
    }

    LaunchedEffect(Unit) { reload() }

    SettingsSubScaffold("设备管理与注册", onBack, trailing = {
        IconButton(onClick = ::reload) { Icon(Icons.Rounded.Refresh, contentDescription = "刷新") }
    }) {
        SettingsSectionHeader("在线节点 (${centerState.hosts.size})")
        SettingsGroupCard {
            if (centerState.hosts.isEmpty()) {
                Text("暂无设备连接到当前 Center。", modifier = Modifier.padding(16.dp), color = MaterialTheme.colorScheme.onSurfaceVariant)
            } else {
                centerState.hosts.forEachIndexed { i, h ->
                    if (i > 0) SettingsDivider()
                    SettingsNavRow(
                        icon = Icons.Rounded.Computer,
                        title = h.label,
                        summary = h.id + (h.metrics?.let { " · CPU ${it.cpuUsage.toInt()}%" } ?: ""),
                        trailingBadge = {
                            StatusPill(
                                if (h.connected) "在线" else "离线",
                                if (h.connected) semantic.successContainer else MaterialTheme.colorScheme.surfaceContainerHighest,
                                if (h.connected) semantic.success else MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        },
                        enabled = false,
                        onClick = {},
                    )
                }
            }
        }

        if (!unsupported) {
            SettingsSectionHeader("注册新设备令牌")
            Surface(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
                shape = RoundedCornerShape(24.dp),
                color = MaterialTheme.colorScheme.surfaceContainerLow,
            ) {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    OutlinedTextField(
                        value = newId,
                        onValueChange = { newId = it },
                        label = { Text("设备 ID（字母/数字/_/-）") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    OutlinedTextField(
                        value = newLabel,
                        onValueChange = { newLabel = it },
                        label = { Text("显示名称（可选）") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    error?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall) }
                    Button(
                        enabled = newId.trim().matches(Regex("[A-Za-z0-9_-]{1,64}")),
                        onClick = {
                            scope.launch {
                                centerClient.registerNode(newId.trim(), newLabel.trim().ifEmpty { null })
                                    .onSuccess {
                                        issued = it
                                        newId = ""
                                        newLabel = ""
                                        reload()
                                    }
                                    .onFailure { error = it.message }
                            }
                        },
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Icon(Icons.Rounded.Add, contentDescription = null, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(6.dp))
                        Text("生成设备凭证")
                    }
                    issued?.let { creds ->
                        Surface(shape = RoundedCornerShape(14.dp), color = MaterialTheme.colorScheme.surfaceContainerHigh) {
                            Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                Text("已签发凭证（仅展示一次）", style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary)
                                Text("ID: ${creds.id}", fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall)
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    FilledTonalButton(onClick = { onCopy("设备 ID", creds.id) }) { Text("复制 ID") }
                                    FilledTonalButton(onClick = { onCopy("节点 Token", creds.token) }) { Text("复制 Token") }
                                }
                            }
                        }
                    }
                }
            }

            nodes?.takeIf { it.isNotEmpty() }?.let { list ->
                SettingsSectionHeader("已注册凭证 (${list.size})")
                SettingsGroupCard {
                    list.forEachIndexed { idx, node ->
                        if (idx > 0) SettingsDivider()
                        Row(
                            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            SettingsIconBadge(Icons.Rounded.Devices)
                            Spacer(Modifier.width(12.dp))
                            Column(Modifier.weight(1f)) {
                                Text(node.label ?: node.id, style = MaterialTheme.typography.bodyLarge)
                                Text("${node.id} · ${node.source}", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                            if (node.source == "dynamic") {
                                IconButton(onClick = { confirmRevoke = node.id }) {
                                    Icon(Icons.Rounded.Delete, contentDescription = "吊销", tint = MaterialTheme.colorScheme.error)
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    confirmRevoke?.let { target ->
        AlertDialog(
            onDismissRequest = { confirmRevoke = null },
            title = { Text("吊销设备「$target」？") },
            text = { Text("吊销后该设备 Token 将立即失效，需重新注册才可连接。") },
            confirmButton = {
                TextButton(onClick = {
                    confirmRevoke = null
                    scope.launch {
                        centerClient.revokeNode(target).onSuccess { reload() }.onFailure { error = it.message }
                    }
                }) { Text("确认吊销", color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = { TextButton(onClick = { confirmRevoke = null }) { Text("取消") } },
        )
    }
}

@Composable
private fun PermissionsSettingsPage(
    state: SettingsSnapshot?,
    developerHint: String?,
    onBack: () -> Unit,
    onStopProjection: () -> Unit,
    onAccessibility: () -> Unit,
    onOverlay: () -> Unit,
    onAllFilesAccess: () -> Unit,
    onNotifications: () -> Unit,
    onBattery: () -> Unit,
    onDeveloperOptions: () -> Unit,
) {
    val permissions = state?.permissions
    SettingsSubScaffold("屏幕共享与权限", onBack) {
        if (permissions == null) {
            LinearProgressIndicator(Modifier.fillMaxWidth())
            return@SettingsSubScaffold
        }
        SettingsSectionHeader("实时控制")
        SettingsGroupCard {
            SettingsNavRow(
                icon = Icons.Rounded.Cast,
                title = "屏幕共享",
                summary = permissions.sharingLabel,
                trailingBadge = if (permissions.projection) {
                    {
                        Button(
                            onClick = onStopProjection,
                            colors = ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.error),
                            contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
                        ) { Text("停止") }
                    }
                } else null,
                enabled = false,
                onClick = {},
            )
            SettingsDivider()
            SettingsNavRow(
                icon = Icons.Rounded.AccessibilityNew,
                title = "无障碍服务",
                summary = if (permissions.accessibility) "已开启" else "未开启",
                onClick = onAccessibility,
            )
            SettingsDivider()
            SettingsNavRow(
                icon = Icons.Rounded.Layers,
                title = "悬浮急停条",
                summary = if (permissions.overlay) "已开启" else "未开启",
                onClick = onOverlay,
            )
        }
        SettingsSectionHeader("文件、通知与后台")
        SettingsGroupCard {
            SettingsNavRow(
                icon = Icons.Rounded.FolderOpen,
                title = "所有文件访问权限",
                summary = if (permissions.allFilesAccess) "已开启" else "未开启",
                onClick = onAllFilesAccess,
            )
            SettingsDivider()
            SettingsNavRow(
                icon = Icons.Rounded.Notifications,
                title = "通知权限",
                summary = if (permissions.notifications) "已开启" else "未开启",
                onClick = onNotifications,
            )
            SettingsDivider()
            SettingsNavRow(
                icon = Icons.Rounded.BatteryChargingFull,
                title = "电池优化白名单",
                summary = if (permissions.batteryExempt) "已加入白名单" else "未加入",
                onClick = onBattery,
            )
            if (developerHint != null) {
                SettingsDivider()
                SettingsNavRow(
                    icon = Icons.Rounded.DeveloperMode,
                    title = "停用子进程限制",
                    summary = when (permissions.childProcessUnrestricted) {
                        true -> "已停用限制"
                        false -> "仍受限制"
                        null -> "前往开发者选项确认"
                    },
                    onClick = onDeveloperOptions,
                )
            }
        }
    }
}

@Composable
private fun AdvancedSettingsPage(
    state: SettingsSnapshot?,
    developerHint: String?,
    onBack: () -> Unit,
    onCopyDiagnostics: (List<String>) -> Unit,
    onStartLogin: (LoginMode, String?) -> Unit,
    onClearImageCache: () -> Unit,
    onBattery: () -> Unit,
    onDeveloperOptions: () -> Unit,
) {
    SettingsSubScaffold("诊断与高级", onBack) {
        SettingsSectionHeader("存储与维护")
        SettingsGroupCard {
            SettingsNavRow(
                icon = Icons.Rounded.CleaningServices,
                title = "清理图片缓存",
                summary = "移除本地缓存的聊天缩略图与原图",
                onClick = onClearImageCache,
            )
            SettingsDivider()
            SettingsNavRow(
                icon = Icons.Rounded.BatteryChargingFull,
                title = "电池优化设置",
                summary = "降低后台被系统回收的概率",
                onClick = onBattery,
            )
            if (developerHint != null) {
                SettingsDivider()
                SettingsNavRow(
                    icon = Icons.Rounded.DeveloperMode,
                    title = "开发者选项",
                    summary = developerHint,
                    onClick = onDeveloperOptions,
                )
            }
        }

        if (state != null) {
            val lines = remember(state) { state.diagnosticLines() }
            SettingsSectionHeader("诊断日志 · 已脱敏")
            Surface(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
                shape = RoundedCornerShape(24.dp),
                color = MaterialTheme.colorScheme.surfaceContainerLow,
            ) {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(if (lines.isEmpty()) "暂无日志" else "${lines.size} 条记录", Modifier.weight(1f), style = MaterialTheme.typography.labelLarge)
                        if (lines.isNotEmpty()) {
                            TextButton(onClick = { onCopyDiagnostics(lines) }) {
                                Icon(Icons.Rounded.ContentCopy, contentDescription = null, modifier = Modifier.size(16.dp))
                                Spacer(Modifier.width(4.dp))
                                Text("复制")
                            }
                        }
                    }
                    if (lines.isNotEmpty()) {
                        Surface(shape = RoundedCornerShape(12.dp), color = MaterialTheme.colorScheme.surfaceContainer) {
                            Text(
                                lines.joinToString("\n"),
                                modifier = Modifier.fillMaxWidth().heightIn(max = 220.dp)
                                    .verticalScroll(rememberScrollState()).horizontalScroll(rememberScrollState()).padding(12.dp),
                                fontFamily = FontFamily.Monospace,
                                style = MaterialTheme.typography.bodySmall,
                            )
                        }
                    }
                }
            }

            SettingsSectionHeader("OpenAI API Key 登录")
            Surface(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
                shape = RoundedCornerShape(24.dp),
                color = MaterialTheme.colorScheme.surfaceContainerLow,
            ) {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    var apiKey by remember { mutableStateOf("") }
                    SecretField("OpenAI API Key", apiKey) { apiKey = it }
                    FilledTonalButton(
                        onClick = {
                            onStartLogin(LoginMode.API_KEY, apiKey.trim())
                            apiKey = ""
                        },
                        enabled = apiKey.isNotBlank() && !state.busy && state.codex.login == null,
                        modifier = Modifier.fillMaxWidth(),
                    ) { Text("使用 API Key 登录") }
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun SettingsSubScaffold(
    title: String,
    onBack: () -> Unit,
    trailing: (@Composable () -> Unit)? = null,
    content: @Composable () -> Unit,
) {
    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        contentWindowInsets = WindowInsets.safeDrawing,
        topBar = {
            TopAppBar(
                title = { Text(title, fontWeight = FontWeight.SemiBold) },
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Rounded.ArrowBack, contentDescription = "返回")
                    }
                },
                actions = { trailing?.invoke() },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = MaterialTheme.colorScheme.background),
            )
        },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .consumeWindowInsets(padding)
                .navigationBarsPadding()
                .imePadding()
                .verticalScroll(rememberScrollState())
                .padding(bottom = 28.dp),
        ) {
            content()
        }
    }
}
