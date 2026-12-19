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
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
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
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.OpenInNew
import androidx.compose.material.icons.rounded.AccessibilityNew
import androidx.compose.material.icons.rounded.AccountCircle
import androidx.compose.material.icons.rounded.BatteryChargingFull
import androidx.compose.material.icons.rounded.Cast
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.material.icons.rounded.ContentCopy
import androidx.compose.material.icons.rounded.DeveloperMode
import androidx.compose.material.icons.rounded.ExpandLess
import androidx.compose.material.icons.rounded.ExpandMore
import androidx.compose.material.icons.rounded.FolderOpen
import androidx.compose.material.icons.rounded.Hub
import androidx.compose.material.icons.rounded.Layers
import androidx.compose.material.icons.rounded.Memory
import androidx.compose.material.icons.rounded.Mic
import androidx.compose.material.icons.rounded.Notifications
import androidx.compose.material.icons.rounded.Psychology
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Security
import androidx.compose.material.icons.rounded.Tune
import androidx.compose.material.icons.rounded.VerifiedUser
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.ViewModelProvider
import java.util.UUID
import org.json.JSONObject

internal class SettingsActivity : ComponentActivity() {
    private val pairing by lazy { ViewModelProvider(this)[PairingDraft::class.java] }
    private val guide by lazy { DeviceSetupGuide(this) }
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

    private val notificationPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) {
        if (service != null) send(NodeIpc.SETTINGS_REFRESH)
    }

    private val audioPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { granted ->
        if (granted) {
            send(NodeIpc.SETTINGS_SET_SHARE_AUDIO) { putBoolean("enabled", true) }
        } else {
            send(NodeIpc.SETTINGS_SET_SHARE_AUDIO) { putBoolean("enabled", false) }
            toast("未授予音频权限，屏幕共享将仅传输画面")
        }
    }

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        configureImmersiveEdgeToEdge(this)
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        launchWhenReady = state?.getString("launchWhenReady")
        autoLogin = LoginMode.fromWeb(state?.getString("autoLogin") ?: intent.getStringExtra(NodeIpc.LOGIN_MODE))
        intent.removeExtra(NodeIpc.LOGIN_MODE)
        startNode(NodeIpc.START)

        setContent {
            ArteamTheme {
                SettingsScreen(
                    state = snapshot,
                    pairing = pairing,
                    developerHint = guide.developerHint,
                    onBack = ::finish,
                    onRefreshAll = { send(NodeIpc.SETTINGS_REFRESH) { putBoolean("account", true) } },
                    onStartLogin = ::startLogin,
                    onCancelLogin = {
                        launchWhenReady = null
                        send(NodeIpc.SETTINGS_CANCEL_LOGIN)
                    },
                    onOpenBrowser = ::openBrowser,
                    onCopyCode = ::copyDeviceCode,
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
                    onToggleTrustCenter = { enabled ->
                        send(NodeIpc.SETTINGS_SET_TRUST_CONTROL) { putBoolean("enabled", enabled) }
                    },
                    onToggleShareAudio = ::toggleShareAudio,
                )
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        autoLogin = LoginMode.fromWeb(intent.getStringExtra(NodeIpc.LOGIN_MODE))
        requestAutoLogin()
    }

    override fun onStart() {
        super.onStart()
        started = true
        bindNode()
    }

    override fun onResume() {
        super.onResume()
        if (service != null) send(NodeIpc.SETTINGS_REFRESH)
    }

    override fun onStop() {
        started = false
        main.removeCallbacks(retryBinding)
        if (service != null) send(NodeIpc.SETTINGS_UNSUBSCRIBE)
        binding?.let(::dropBinding)
        super.onStop()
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
        } && mode == LoginMode.CHATGPT) {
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

    private fun copyDeviceCode(code: String) {
        val clipboard = getSystemService(ClipboardManager::class.java)
        clipboard.setPrimaryClip(ClipData.newPlainText("Codex 设备码", code).apply {
            description.extras = PersistableBundle().apply { putBoolean("android.content.extra.IS_SENSITIVE", true) }
        })
        toast("设备码已复制")
    }

    private fun copyDiagnostics(lines: List<String>) {
        if (lines.isEmpty()) return
        val clipboard = getSystemService(ClipboardManager::class.java)
        clipboard.setPrimaryClip(ClipData.newPlainText("Arteam 诊断日志", lines.joinToString("\n")))
        toast("诊断日志已复制")
    }

    private fun toggleShareAudio(enabled: Boolean) {
        if (!enabled) {
            send(NodeIpc.SETTINGS_SET_SHARE_AUDIO) { putBoolean("enabled", false) }
            return
        }
        if (Build.VERSION.SDK_INT < 29) {
            toast("共享系统音频需要 Android 10 或更高版本")
            return
        }
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            send(NodeIpc.SETTINGS_SET_SHARE_AUDIO) { putBoolean("enabled", true) }
        } else {
            audioPermissionLauncher.launch(Manifest.permission.RECORD_AUDIO)
        }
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

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun SettingsScreen(
    state: SettingsSnapshot?,
    pairing: PairingDraft,
    developerHint: String?,
    onBack: () -> Unit,
    onRefreshAll: () -> Unit,
    onStartLogin: (LoginMode, String?) -> Unit,
    onCancelLogin: () -> Unit,
    onOpenBrowser: (String) -> Unit,
    onCopyCode: (String) -> Unit,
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
    onToggleTrustCenter: (Boolean) -> Unit,
    onToggleShareAudio: (Boolean) -> Unit,
) {
    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        contentWindowInsets = WindowInsets.safeDrawing,
        topBar = {
            TopAppBar(
                title = { Text("本机设置", fontWeight = FontWeight.SemiBold) },
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Rounded.ArrowBack, contentDescription = "返回")
                    }
                },
                actions = {
                    IconButton(onClick = onRefreshAll, enabled = state != null) {
                        Icon(Icons.Rounded.Refresh, contentDescription = "刷新账号与状态")
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = MaterialTheme.colorScheme.background),
            )
        },
    ) { padding ->
        Box(
            Modifier.fillMaxSize().padding(padding).consumeWindowInsets(padding).navigationBarsPadding().imePadding(),
            contentAlignment = Alignment.TopCenter,
        ) {
            if (state == null) {
                LinearProgressIndicator(Modifier.fillMaxWidth())
                return@Box
            }
            Column(
                modifier = Modifier.widthIn(max = 620.dp).fillMaxWidth()
                    .verticalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 12.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text(state.config.name, Modifier.weight(1f), style = MaterialTheme.typography.titleLarge,
                        maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Spacer(Modifier.width(8.dp))
                    when {
                        state.permissions.projection -> StatusBadge("屏幕共享中", StatusTone.SUCCESS)
                        state.permissions.projectionPending -> StatusBadge("等待共享确认", StatusTone.INFO)
                        state.busy -> StatusBadge("任务运行中", StatusTone.INFO)
                        state.codex.login != null -> StatusBadge("账号处理中", StatusTone.INFO)
                        else -> StatusBadge("节点待命", StatusTone.NEUTRAL)
                    }
                }
                PairingCard(state, pairing, onSaveCenter)
                CodexCard(state, onStartLogin, onCancelLogin, onOpenBrowser, onCopyCode, onSaveModel)
                PermissionsCard(
                    state = state,
                    onStopProjection = onStopProjection,
                    onAccessibility = onAccessibility,
                    onOverlay = onOverlay,
                    onFiles = onAllFilesAccess,
                    onNotifications = onNotifications,
                    onToggleTrustCenter = onToggleTrustCenter,
                    onToggleShareAudio = onToggleShareAudio,
                )
                AdvancedCard(state, developerHint, onCopyDiagnostics, onStartLogin, onBattery, onDeveloperOptions)
            }
        }
    }
}

@Composable
private fun PairingCard(state: SettingsSnapshot, draft: PairingDraft, onSave: (JSONObject) -> Unit) {
    val focus = LocalFocusManager.current
    val phase = state.center.phase
    val tone = when (phase) {
        CenterPhase.ONLINE -> StatusTone.SUCCESS
        CenterPhase.CONNECTING -> StatusTone.INFO
        CenterPhase.ERROR -> StatusTone.ERROR
        CenterPhase.UNCONFIGURED -> StatusTone.NEUTRAL
    }
    SectionCard("Center 与设备配对", Icons.Rounded.Hub, trailing = { StatusBadge(phase.label, tone) }) {
        if (phase == CenterPhase.ERROR) state.center.detail?.let { ErrorText(state.safeDiagnostic(it)) }
        Row(
            Modifier.fillMaxWidth().clickable(role = Role.Button) {
                focus.clearFocus()
                draft.editing = !draft.editing
            }.heightIn(min = 48.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(if (draft.editing) PAIRING_HINT else state.config.address?.origin ?: PAIRING_HINT,
                Modifier.weight(1f), style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant)
            Icon(if (draft.editing) Icons.Rounded.ExpandLess else Icons.Rounded.ExpandMore,
                contentDescription = if (draft.editing) "收起配对信息" else "编辑配对信息",
                tint = MaterialTheme.colorScheme.primary)
        }
        AnimatedVisibility(visible = draft.editing) {
            Column {
                CenterFormFields(
                    url = draft.url, onUrlChange = { draft.url = it },
                    deviceId = draft.id, onDeviceIdChange = { draft.id = it },
                    deviceName = draft.name, onDeviceNameChange = { draft.name = it },
                    token = draft.token, onTokenChange = { draft.token = it },
                )
                Spacer(Modifier.height(16.dp))
                Button(onClick = { focus.clearFocus(); onSave(draft.wire()) },
                    modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)) {
                    Text("保存并重连")
                }
            }
        }
    }
}

@Composable
private fun ErrorText(message: String) {
    Text(message, Modifier.fillMaxWidth().padding(top = 10.dp),
        color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall,
        maxLines = 3, overflow = TextOverflow.Ellipsis)
}

private enum class Picker { MODEL, EFFORT }

@Composable
private fun CodexCard(
    state: SettingsSnapshot,
    onLogin: (LoginMode, String?) -> Unit,
    onCancel: () -> Unit,
    onBrowser: (String) -> Unit,
    onCopy: (String) -> Unit,
    onSave: (CodexSelection) -> Unit,
) {
    val codex = state.codex
    val catalog = codex.catalog
    val selection = state.selection
    val model = catalog.selectedModel(selection)
    var picker by rememberSaveable { mutableStateOf<Picker?>(null) }
    val tone = when {
        codex.login != null -> StatusTone.INFO
        catalog.account != null -> StatusTone.SUCCESS
        codex.error != null -> StatusTone.ERROR
        else -> StatusTone.NEUTRAL
    }
    SectionCard("Codex 账号", Icons.Rounded.AccountCircle,
        trailing = { StatusBadge(codex.accountLabel, tone, Modifier.widthIn(max = 140.dp)) }) {
        codex.error?.let { ErrorText(state.safeDiagnostic(it)) }
        Spacer(Modifier.height(12.dp))
        when {
            codex.login != null -> LoginCard(codex.login, onBrowser, onCopy, onCancel)
            catalog.account != null -> Row(verticalAlignment = Alignment.CenterVertically) {
                Text(catalog.account.email ?: "已登录", Modifier.weight(1f),
                    style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1, overflow = TextOverflow.Ellipsis)
                TextButton(onClick = { onLogin(LoginMode.LOGOUT, null) }, enabled = !state.busy) { Text("退出登录") }
            }
            else -> {
                Button(onClick = { onLogin(LoginMode.CHATGPT, null) }, enabled = !state.busy,
                    modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)) {
                    Text("ChatGPT 订阅登录")
                    Spacer(Modifier.width(8.dp))
                    Icon(Icons.AutoMirrored.Rounded.OpenInNew, contentDescription = null, modifier = Modifier.size(18.dp))
                }
                TextButton(onClick = { onLogin(LoginMode.DEVICE, null) }, enabled = !state.busy,
                    modifier = Modifier.fillMaxWidth()) { Text("设备码登录") }
            }
        }
        HorizontalDivider(Modifier.padding(vertical = 6.dp))
        val effort = selection.effort?.takeIf { catalog.models.isEmpty() || model?.efforts?.contains(it) == true }
        val effortLabel = effort ?: model?.defaultEffort?.let { "自动 · $it" } ?: "跟随模型默认"
        SettingRow(Icons.Rounded.Memory, "默认模型", catalog.modelLabel(selection),
            click = if (catalog.models.isNotEmpty()) ({ picker = Picker.MODEL }) else null)
        SettingRow(Icons.Rounded.Psychology, "推理档位", effortLabel,
            click = if (!model?.efforts.isNullOrEmpty()) ({ picker = Picker.EFFORT }) else null)
    }

    when (picker) {
        Picker.MODEL -> SelectionBottomSheet(
            title = "默认模型",
            options = buildList<SheetOption<String?>> {
                add(SheetOption<String?>(null, "跟随 Codex 默认", catalog.defaultModel()?.label))
                if (selection.model != selection.baseModel && model?.name == selection.baseModel) {
                    add(SheetOption(selection.model, catalog.modelLabel(selection), selection.model))
                }
                for (option in catalog.models) {
                    add(SheetOption(option.name, option.label, option.name.takeIf { it != option.label }))
                }
            },
            selected = selection.model,
            onSelect = { onSave(catalog.switchTo(it, selection)) },
            onDismiss = { picker = null },
        )
        Picker.EFFORT -> SelectionBottomSheet(
            title = "推理档位",
            options = listOf(SheetOption<String?>(null, "跟随模型默认", model?.defaultEffort)) +
                model?.efforts.orEmpty().map { SheetOption(it, it) },
            selected = selection.effort,
            onSelect = { onSave(catalog.changeEffort(selection, it)) },
            onDismiss = { picker = null },
        )
        null -> Unit
    }
}

@OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)
@Composable
private fun LoginCard(login: LoginPrompt, onBrowser: (String) -> Unit, onCopy: (String) -> Unit, onCancel: () -> Unit) {
    val requester = remember { BringIntoViewRequester() }
    LaunchedEffect(login.id, login.code, login.url) {
        withFrameNanos { }
        requester.bringIntoView()
    }
    Surface(
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
        shape = MaterialTheme.shapes.medium,
        modifier = Modifier.fillMaxWidth().bringIntoViewRequester(requester),
    ) {
        Column(Modifier.padding(12.dp), horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (login.code != null) {
                Text("在激活页输入设备码", style = MaterialTheme.typography.labelLarge,
                    color = MaterialTheme.colorScheme.onSurfaceVariant)
                BoxWithConstraints(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                    val size = minOf(30f, maxWidth.value / (login.code.length * 0.72f * LocalDensity.current.fontScale))
                    SelectionContainer {
                        Text(login.code, color = MaterialTheme.colorScheme.primary, fontSize = size.sp,
                            fontFamily = FontFamily.Monospace, fontWeight = FontWeight.Bold, letterSpacing = 1.sp)
                    }
                }
                FilledTonalButton(onClick = { onCopy(login.code) }) {
                    Icon(Icons.Rounded.ContentCopy, contentDescription = null, modifier = Modifier.size(16.dp))
                    Spacer(Modifier.width(6.dp))
                    Text("复制设备码")
                }
                Button(onClick = { onBrowser(login.url ?: DeviceAuthOutput.VERIFICATION_URL) },
                    modifier = Modifier.fillMaxWidth()) { Text("打开激活页") }
            } else {
                LinearProgressIndicator(Modifier.fillMaxWidth())
                Text(
                    when {
                        login.mode == LoginMode.LOGOUT -> "正在退出登录…"
                        login.mode == LoginMode.DEVICE -> "正在获取设备码…"
                        login.url != null -> "请在浏览器中完成授权"
                        else -> "正在登录…"
                    },
                    style = MaterialTheme.typography.bodyMedium,
                    textAlign = TextAlign.Center,
                )
                if (login.url != null) {
                    Button(onClick = { onBrowser(login.url) }) { Text("打开浏览器") }
                }
            }
            if (login.mode == LoginMode.DEVICE || login.mode == LoginMode.CHATGPT) {
                TextButton(onClick = onCancel) { Text("取消登录") }
            }
        }
    }
}

@Composable
private fun PermissionsCard(
    state: SettingsSnapshot,
    onStopProjection: () -> Unit,
    onAccessibility: () -> Unit,
    onOverlay: () -> Unit,
    onFiles: () -> Unit,
    onNotifications: () -> Unit,
    onToggleTrustCenter: (Boolean) -> Unit,
    onToggleShareAudio: (Boolean) -> Unit,
) {
    val permissions = state.permissions
    val audioSupported = Build.VERSION.SDK_INT >= 29
    SectionCard("屏幕共享与系统权限", Icons.Rounded.Security) {
        Spacer(Modifier.height(8.dp))
        SettingRow(Icons.Rounded.Cast, "屏幕共享", permissions.sharingLabel, active = permissions.projection) {
            if (permissions.projection) {
                Button(
                    onClick = onStopProjection,
                    colors = ButtonDefaults.buttonColors(
                        containerColor = MaterialTheme.colorScheme.error,
                        contentColor = MaterialTheme.colorScheme.onError,
                    ),
                    contentPadding = PaddingValues(horizontal = 14.dp, vertical = 10.dp),
                ) { Text("停止共享") }
            }
        }
        HorizontalDivider(Modifier.padding(start = 36.dp))
        SettingRow(
            icon = Icons.Rounded.VerifiedUser,
            title = "允许当前已配对 Center 直接远程接管",
            detail = "设备已解锁且无障碍与屏幕共享就绪时，免确认接受人工接管。锁屏、急停条或断链仍会立即撤权；AI 控制仍需独立确认。",
            active = state.trustCenterControl,
            detailMaxLines = 3,
        ) {
            Switch(
                checked = state.trustCenterControl,
                onCheckedChange = onToggleTrustCenter,
            )
        }
        HorizontalDivider(Modifier.padding(start = 36.dp))
        SettingRow(
            icon = Icons.Rounded.Mic,
            title = "共享系统音频",
            detail = when {
                !audioSupported -> "需要 Android 10 或更高版本，当前仅推视频轨"
                state.shareSystemAudio && permissions.audioCapture -> "已开启，通过 WebRTC 发送设备播放音频"
                state.shareSystemAudio -> "未授予音频权限，已自动降级为纯视频"
                else -> "默认关闭；开启后将请求音频采集权限（仅共享系统声音）"
            },
            active = audioSupported && state.shareSystemAudio && permissions.audioCapture,
            detailMaxLines = 2,
        ) {
            Switch(
                checked = audioSupported && state.shareSystemAudio,
                onCheckedChange = onToggleShareAudio,
                enabled = audioSupported,
            )
        }
        PermissionRow(Icons.Rounded.AccessibilityNew, "无障碍服务", permissions.accessibility, onAccessibility)
        PermissionRow(Icons.Rounded.Layers, "悬浮急停条", permissions.overlay, onOverlay)
        PermissionRow(Icons.Rounded.FolderOpen, "所有文件访问权限", permissions.allFilesAccess, onFiles)
        PermissionRow(Icons.Rounded.Notifications, "通知权限", permissions.notifications, onNotifications)
    }
}

@Composable
private fun PermissionRow(icon: ImageVector, title: String, enabled: Boolean?, onClick: () -> Unit) {
    HorizontalDivider(Modifier.padding(start = 36.dp))
    SettingRow(
        icon, title,
        when (enabled) {
            true -> "已开启"
            false -> "未开启"
            null -> "待确认"
        },
        active = enabled == true, click = onClick,
    ) {
        if (enabled == false) {
            Text("去开启", style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary)
        } else {
            Icon(Icons.Rounded.ChevronRight, contentDescription = "管理", tint = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

@Composable
private fun SettingRow(
    icon: ImageVector, title: String, detail: String,
    active: Boolean = false, detailMaxLines: Int = 1, click: (() -> Unit)? = null, trailing: (@Composable () -> Unit)? = null,
) {
    val action = if (click != null) Modifier.clickable(role = Role.Button, onClick = click) else Modifier
    Row(Modifier.fillMaxWidth().then(action).heightIn(min = 68.dp).padding(vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically) {
        Icon(icon, contentDescription = null, modifier = Modifier.size(22.dp),
            tint = MaterialTheme.colorScheme.onSurfaceVariant)
        Spacer(Modifier.width(14.dp))
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(title, style = MaterialTheme.typography.bodyLarge)
            Text(detail,
                style = MaterialTheme.typography.bodySmall,
                color = if (active) MaterialTheme.colorScheme.tertiary else MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = detailMaxLines, overflow = TextOverflow.Ellipsis)
        }
        Spacer(Modifier.width(8.dp))
        if (trailing != null) trailing()
        else if (click != null) {
            Icon(Icons.Rounded.ChevronRight, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

@Composable
private fun AdvancedCard(
    state: SettingsSnapshot,
    developerHint: String?,
    onCopy: (List<String>) -> Unit,
    onLogin: (LoginMode, String?) -> Unit,
    onBattery: () -> Unit,
    onDeveloper: () -> Unit,
) {
    var expanded by rememberSaveable { mutableStateOf(false) }
    val error = state.center.phase == CenterPhase.ERROR || state.codex.error != null
    Surface(color = MaterialTheme.colorScheme.surfaceContainerLow, shape = MaterialTheme.shapes.large) {
        Column {
            Row(
                Modifier.fillMaxWidth().clickable(role = Role.Button) { expanded = !expanded }
                    .heightIn(min = 64.dp).padding(horizontal = 16.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(Icons.Rounded.Tune, contentDescription = null, tint = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.size(22.dp))
                Spacer(Modifier.width(10.dp))
                Text("诊断与高级", Modifier.weight(1f), style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold)
                if (error && !expanded) StatusBadge("查看错误", StatusTone.ERROR)
                Icon(if (expanded) Icons.Rounded.ExpandLess else Icons.Rounded.ExpandMore,
                    contentDescription = if (expanded) "收起" else "展开")
            }
            AnimatedVisibility(visible = expanded) {
                Column(Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, bottom = 16.dp)) {
                    val lines = remember(state) { state.diagnosticLines() }
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(if (lines.isEmpty()) "暂无诊断日志" else "诊断日志 · 已脱敏",
                            Modifier.weight(1f), style = MaterialTheme.typography.labelLarge)
                        if (lines.isNotEmpty()) {
                            TextButton(onClick = { onCopy(lines) }) {
                                Icon(Icons.Rounded.ContentCopy, contentDescription = null, modifier = Modifier.size(16.dp))
                                Spacer(Modifier.width(6.dp))
                                Text("复制")
                            }
                        }
                    }
                    if (lines.isNotEmpty()) {
                        Surface(color = MaterialTheme.colorScheme.surfaceContainer, shape = MaterialTheme.shapes.small) {
                            Text(lines.joinToString("\n"), modifier = Modifier.fillMaxWidth().heightIn(max = 200.dp)
                                .verticalScroll(rememberScrollState()).horizontalScroll(rememberScrollState()).padding(12.dp),
                                style = MaterialTheme.typography.bodySmall, fontFamily = FontFamily.Monospace,
                                color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                    Spacer(Modifier.height(12.dp))
                    PermissionRow(Icons.Rounded.BatteryChargingFull, "电池优化白名单",
                        state.permissions.batteryExempt, onBattery)
                    if (developerHint != null) {
                        PermissionRow(Icons.Rounded.DeveloperMode, "停用子进程限制",
                            state.permissions.childProcessUnrestricted, onDeveloper)
                        Text(developerHint, style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(start = 36.dp))
                    }
                    Spacer(Modifier.height(16.dp))
                    var apiKey by remember { mutableStateOf("") }
                    SecretField("OpenAI API Key", apiKey) { apiKey = it }
                    Spacer(Modifier.height(8.dp))
                    FilledTonalButton(
                        onClick = {
                            onLogin(LoginMode.API_KEY, apiKey.trim())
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
