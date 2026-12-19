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
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.Logout
import androidx.compose.material.icons.automirrored.rounded.OpenInNew
import androidx.compose.material.icons.rounded.AccessibilityNew
import androidx.compose.material.icons.rounded.AccountCircle
import androidx.compose.material.icons.rounded.BatteryChargingFull
import androidx.compose.material.icons.rounded.Cast
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.ContentCopy
import androidx.compose.material.icons.rounded.DeveloperMode
import androidx.compose.material.icons.rounded.ErrorOutline
import androidx.compose.material.icons.rounded.ExpandLess
import androidx.compose.material.icons.rounded.ExpandMore
import androidx.compose.material.icons.rounded.FolderOpen
import androidx.compose.material.icons.rounded.Hub
import androidx.compose.material.icons.rounded.Key
import androidx.compose.material.icons.rounded.Layers
import androidx.compose.material.icons.rounded.Memory
import androidx.compose.material.icons.rounded.Notifications
import androidx.compose.material.icons.rounded.PhonelinkLock
import androidx.compose.material.icons.rounded.Psychology
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Security
import androidx.compose.material.icons.rounded.StopCircle
import androidx.compose.material.icons.rounded.Tune
import androidx.compose.material.icons.rounded.Visibility
import androidx.compose.material.icons.rounded.VisibilityOff
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedCard
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.util.UUID
import org.json.JSONObject

internal class SettingsActivity : ComponentActivity() {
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

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        configureDarkWindow(this)
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        launchWhenReady = state?.getString("launchWhenReady")
        autoLogin = LoginMode.fromWeb(state?.getString("autoLogin") ?: intent.getStringExtra(NodeIpc.LOGIN_MODE))
        intent.removeExtra(NodeIpc.LOGIN_MODE)
        startNode(NodeIpc.START)

        setContent {
            ArteamTheme {
                SettingsScreen(
                    state = snapshot,
                    developerHint = guide.developerHint,
                    onBack = ::finish,
                    onRefreshAll = { send(NodeIpc.SETTINGS_REFRESH) { putBoolean("account", true) } },
                    onStartLogin = ::startLogin,
                    onCancelLogin = { send(NodeIpc.SETTINGS_CANCEL_LOGIN) },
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
        if (started) main.postDelayed(retryBinding, 500)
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
        if (send(NodeIpc.SETTINGS_SAVE_MODEL) { putString("text", selection.wire().toString()) }) {
            toast("已保存模型设置")
        }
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
) {
    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        topBar = {
            TopAppBar(
                title = { Text("本机设置", fontWeight = FontWeight.SemiBold) },
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Rounded.ArrowBack, contentDescription = "返回")
                    }
                },
                actions = {
                    IconButton(onClick = onRefreshAll) {
                        Icon(Icons.Rounded.Refresh, contentDescription = "刷新账号与状态")
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = MaterialTheme.colorScheme.background,
                    titleContentColor = MaterialTheme.colorScheme.onBackground,
                ),
            )
        },
    ) { padding ->
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp, vertical = 12.dp),
        ) {
            Column(
                verticalArrangement = Arrangement.spacedBy(16.dp),
                modifier = Modifier
                    .fillMaxWidth()
                    .widthIn(max = 600.dp),
            ) {
                CodexAccountCard(
                    state = state,
                    onStartLogin = onStartLogin,
                    onCancelLogin = onCancelLogin,
                    onOpenBrowser = onOpenBrowser,
                    onCopyCode = onCopyCode,
                    onCopyDiagnostics = onCopyDiagnostics,
                    onSaveModel = onSaveModel,
                    onRefresh = onRefreshAll,
                )
                CenterConnectionCard(
                    state = state,
                    onSaveCenter = onSaveCenter,
                )
                PermissionsCard(
                    state = state,
                    developerHint = developerHint,
                    onStopProjection = onStopProjection,
                    onAccessibility = onAccessibility,
                    onOverlay = onOverlay,
                    onAllFilesAccess = onAllFilesAccess,
                    onNotifications = onNotifications,
                    onBattery = onBattery,
                    onDeveloperOptions = onDeveloperOptions,
                )
                Spacer(Modifier.height(16.dp))
            }
        }
    }
}

@Composable
private fun CodexAccountCard(
    state: SettingsSnapshot?,
    onStartLogin: (LoginMode, String?) -> Unit,
    onCancelLogin: () -> Unit,
    onOpenBrowser: (String) -> Unit,
    onCopyCode: (String) -> Unit,
    onCopyDiagnostics: (List<String>) -> Unit,
    onSaveModel: (CodexSelection) -> Unit,
    onRefresh: () -> Unit,
) {
    val codex = state?.codex
    val account = codex?.catalog?.account
    val selection = state?.selection ?: CodexSelection()
    val effective = codex?.catalog?.resolve(selection)
    val selectedModelObj = codex?.catalog?.selectedModel(selection)
    val models = codex?.catalog?.models.orEmpty()
    val canSignIn = state != null && codex?.login == null && !state.busy

    var showModelSheet by remember { mutableStateOf(false) }
    var showEffortSheet by remember { mutableStateOf(false) }
    var showApiKeySection by remember { mutableStateOf(false) }
    var apiKey by remember { mutableStateOf("") }
    var showApiKeyText by remember { mutableStateOf(false) }

    val badgeText = when (account?.type) {
        "chatgpt" -> account.plan?.replaceFirstChar(Char::uppercase)?.let { "ChatGPT · $it" } ?: "ChatGPT 已登录"
        "apiKey" -> "API Key"
        null -> if (codex?.checked == true) "未登录" else "读取中"
        else -> account.type
    }
    val badgeTone = when {
        account != null -> StatusTone.SUCCESS
        codex?.login != null -> StatusTone.INFO
        codex?.error != null -> StatusTone.ERROR
        else -> StatusTone.NEUTRAL
    }

    SectionCard(
        title = "Codex 订阅账号",
        subtitle = account?.email ?: if (account != null) "凭据已持久化保存在本机" else "登录以在本机运行 Codex Agent",
        icon = Icons.Rounded.AccountCircle,
        trailing = { StatusBadge(badgeText, badgeTone) },
    ) {
        if (!codex?.error.isNullOrBlank()) {
            Surface(
                color = MaterialTheme.colorScheme.errorContainer,
                shape = RoundedCornerShape(14.dp),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Row(
                    verticalAlignment = Alignment.Top,
                    modifier = Modifier.padding(12.dp),
                ) {
                    Icon(
                        imageVector = Icons.Rounded.ErrorOutline,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.error,
                        modifier = Modifier.size(20.dp),
                    )
                    Spacer(Modifier.width(10.dp))
                    Text(
                        text = codex!!.error!!,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onErrorContainer,
                    )
                }
            }
            if (codex!!.diagnostics.isNotEmpty()) {
                Spacer(Modifier.height(10.dp))
                DiagnosticLogSection(
                    lines = codex.diagnostics,
                    onCopy = { onCopyDiagnostics(codex.diagnostics) },
                )
            }
            Spacer(Modifier.height(14.dp))
        }

        // First-class dual login entrypoints
        Row(
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Button(
                onClick = { onStartLogin(LoginMode.CHATGPT, null) },
                enabled = canSignIn,
                contentPadding = PaddingValues(horizontal = 12.dp, vertical = 12.dp),
                modifier = Modifier.weight(1f),
            ) {
                Icon(Icons.AutoMirrored.Rounded.OpenInNew, contentDescription = null, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(6.dp))
                Text("ChatGPT 订阅登录", maxLines = 1)
            }
            FilledTonalButton(
                onClick = { onStartLogin(LoginMode.DEVICE, null) },
                enabled = canSignIn,
                contentPadding = PaddingValues(horizontal = 12.dp, vertical = 12.dp),
                modifier = Modifier.weight(1f),
            ) {
                Icon(Icons.Rounded.PhonelinkLock, contentDescription = null, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(6.dp))
                Text("设备码登录", maxLines = 1)
            }
        }

        if (account != null) {
            Spacer(Modifier.height(10.dp))
            OutlinedButton(
                onClick = { onStartLogin(LoginMode.LOGOUT, null) },
                enabled = canSignIn,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Icon(Icons.AutoMirrored.Rounded.Logout, contentDescription = null, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(6.dp))
                Text("退出当前账号")
            }
        }

        // Active login / Device code card
        val login = codex?.login
        if (login != null) {
            Spacer(Modifier.height(14.dp))
            LoginPromptCard(
                login = login,
                onOpenBrowser = onOpenBrowser,
                onCopyCode = onCopyCode,
                onCancel = onCancelLogin,
            )
        }

        Spacer(Modifier.height(16.dp))
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
        Spacer(Modifier.height(12.dp))

        // Model & Effort selectors via ModalBottomSheet (zero native Spinner!)
        val modelDisplay = if (selection.model == null) {
            selectedModelObj?.let { "自动 · ${it.label}" } ?: "跟随 Codex 默认"
        } else {
            selectedModelObj?.label ?: selection.model
        }
        val efforts = selectedModelObj?.efforts.orEmpty()
        val effortDisplay = if (selection.effort == null) {
            selectedModelObj?.defaultEffort?.let { "自动 · $it" } ?: "跟随模型默认"
        } else {
            selection.effort
        }

        Text(
            text = "默认模型与推理档位",
            style = MaterialTheme.typography.labelLarge,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Spacer(Modifier.height(8.dp))
        OutlinedCard(
            shape = RoundedCornerShape(14.dp),
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
            colors = CardDefaults.outlinedCardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow),
            modifier = Modifier.fillMaxWidth(),
        ) {
            ListItem(
                headlineContent = { Text("模型") },
                supportingContent = {
                    Text(
                        text = if (models.isEmpty()) "登录后自动同步可用模型" else modelDisplay,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                },
                leadingContent = { Icon(Icons.Rounded.Memory, contentDescription = null, tint = MaterialTheme.colorScheme.primary) },
                trailingContent = { Icon(Icons.Rounded.ChevronRight, contentDescription = null) },
                colors = ListItemDefaults.colors(containerColor = Color.Transparent),
                modifier = Modifier.clickable(enabled = models.isNotEmpty()) { showModelSheet = true },
            )
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            ListItem(
                headlineContent = { Text("推理档位") },
                supportingContent = {
                    Text(
                        text = if (efforts.isEmpty()) "当前模型无可选推理档位" else effortDisplay,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                },
                leadingContent = { Icon(Icons.Rounded.Psychology, contentDescription = null, tint = MaterialTheme.colorScheme.primary) },
                trailingContent = { Icon(Icons.Rounded.ChevronRight, contentDescription = null) },
                colors = ListItemDefaults.colors(containerColor = Color.Transparent),
                modifier = Modifier.clickable(enabled = efforts.isNotEmpty()) { showEffortSheet = true },
            )
        }

        if (effective?.model != null) {
            Spacer(Modifier.height(6.dp))
            Text(
                text = listOfNotNull("当前生效：${selectedModelObj?.label ?: effective.model}", effective.effort)
                    .joinToString(" · "),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }

        Spacer(Modifier.height(10.dp))
        Row(
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.fillMaxWidth(),
        ) {
            TextButton(onClick = { showApiKeySection = !showApiKeySection }) {
                Icon(Icons.Rounded.Key, contentDescription = null, modifier = Modifier.size(16.dp))
                Spacer(Modifier.width(6.dp))
                Text("高级 · API Key 登录")
                Icon(
                    imageVector = if (showApiKeySection) Icons.Rounded.ExpandLess else Icons.Rounded.ExpandMore,
                    contentDescription = null,
                    modifier = Modifier.size(18.dp),
                )
            }
            TextButton(onClick = onRefresh) {
                Icon(Icons.Rounded.Refresh, contentDescription = null, modifier = Modifier.size(16.dp))
                Spacer(Modifier.width(4.dp))
                Text("刷新")
            }
        }

        AnimatedVisibility(visible = showApiKeySection) {
            Column(modifier = Modifier.fillMaxWidth()) {
                Spacer(Modifier.height(6.dp))
                OutlinedTextField(
                    value = apiKey,
                    onValueChange = { apiKey = it },
                    label = { Text("OpenAI API Key") },
                    placeholder = { Text("sk-...") },
                    singleLine = true,
                    visualTransformation = if (showApiKeyText) VisualTransformation.None else PasswordVisualTransformation(),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, autoCorrectEnabled = false),
                    trailingIcon = {
                        IconButton(onClick = { showApiKeyText = !showApiKeyText }) {
                            Icon(
                                imageVector = if (showApiKeyText) Icons.Rounded.VisibilityOff else Icons.Rounded.Visibility,
                                contentDescription = null,
                            )
                        }
                    },
                    modifier = Modifier.fillMaxWidth(),
                )
                Spacer(Modifier.height(8.dp))
                FilledTonalButton(
                    onClick = {
                        val trimmed = apiKey.trim()
                        if (trimmed.isNotEmpty()) {
                            onStartLogin(LoginMode.API_KEY, trimmed)
                            apiKey = ""
                            showApiKeySection = false
                        }
                    },
                    enabled = canSignIn && apiKey.isNotBlank(),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text("使用 API Key 登录")
                }
            }
        }
    }

    if (showModelSheet) {
        val defaultLabel = models.firstOrNull { it.default }?.label
        val modelOptions: List<SheetOption<String?>> = listOf(
            SheetOption<String?>(null, defaultLabel?.let { "自动 · $it" } ?: "跟随 Codex 默认", "由 Codex 自动选择推荐模型"),
        ) + models.map { model ->
            SheetOption<String?>(model.name, model.label, if (model.default) "官方默认模型" else model.name)
        }
        SelectionBottomSheet(
            title = "选择 Codex 模型",
            options = modelOptions,
            selected = selection.model,
            onSelect = { pickedModel ->
                val targetModel = models.firstOrNull { it.name == pickedModel } ?: models.firstOrNull { it.default }
                val keptEffort = selection.effort?.takeIf { targetModel?.efforts?.contains(it) == true }
                onSaveModel(CodexSelection(pickedModel, keptEffort))
            },
            onDismiss = { showModelSheet = false },
        )
    }

    if (showEffortSheet) {
        val effortsList = selectedModelObj?.efforts.orEmpty()
        val effortOptions: List<SheetOption<String?>> = listOf(
            SheetOption<String?>(
                null,
                selectedModelObj?.defaultEffort?.let { "自动 · $it" } ?: "跟随模型默认",
                "使用该模型的默认推理强度",
            ),
        ) + effortsList.map { effort ->
            SheetOption<String?>(effort, effort, null)
        }
        SelectionBottomSheet(
            title = "选择推理档位",
            options = effortOptions,
            selected = selection.effort,
            onSelect = { pickedEffort ->
                onSaveModel(CodexSelection(selection.model, pickedEffort))
            },
            onDismiss = { showEffortSheet = false },
        )
    }
}

@Composable
private fun LoginPromptCard(
    login: LoginPrompt,
    onOpenBrowser: (String) -> Unit,
    onCopyCode: (String) -> Unit,
    onCancel: () -> Unit,
) {
    val hasCode = !login.code.isNullOrBlank()
    OutlinedCard(
        shape = RoundedCornerShape(16.dp),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.primary.copy(alpha = 0.5f)),
        colors = CardDefaults.outlinedCardColors(
            containerColor = MaterialTheme.colorScheme.surfaceContainerLow,
        ),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            modifier = Modifier
                .fillMaxWidth()
                .padding(16.dp),
        ) {
            if (!hasCode) {
                LinearProgressIndicator(modifier = Modifier.fillMaxWidth())
                Spacer(Modifier.height(12.dp))
            }
            Text(
                text = when {
                    hasCode -> "请在浏览器输入下方设备码（15 分钟内有效）"
                    login.mode == LoginMode.DEVICE -> "正在向 OpenAI 请求设备码…"
                    login.url != null -> "请在浏览器完成 ChatGPT 授权，完成后将自动回调"
                    login.mode == LoginMode.LOGOUT -> "正在退出登录…"
                    else -> "正在启动登录流程…"
                },
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                textAlign = TextAlign.Center,
            )

            if (hasCode) {
                Spacer(Modifier.height(14.dp))
                Surface(
                    color = MaterialTheme.colorScheme.surfaceContainerLowest,
                    shape = RoundedCornerShape(14.dp),
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    SelectionContainer {
                        Text(
                            text = login.code!!,
                            style = MaterialTheme.typography.headlineMedium.copy(
                                fontFamily = FontFamily.Monospace,
                                letterSpacing = 3.sp,
                                fontWeight = FontWeight.Bold,
                            ),
                            color = MaterialTheme.colorScheme.primary,
                            textAlign = TextAlign.Center,
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(vertical = 18.dp, horizontal = 12.dp),
                        )
                    }
                }
                Spacer(Modifier.height(12.dp))
                Row(
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    FilledTonalButton(
                        onClick = { onCopyCode(login.code!!) },
                        modifier = Modifier.weight(1f),
                    ) {
                        Icon(Icons.Rounded.ContentCopy, contentDescription = null, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(6.dp))
                        Text("复制设备码")
                    }
                    Button(
                        onClick = { onOpenBrowser(login.url ?: DeviceAuthOutput.VERIFICATION_URL) },
                        modifier = Modifier.weight(1f),
                    ) {
                        Icon(Icons.AutoMirrored.Rounded.OpenInNew, contentDescription = null, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(6.dp))
                        Text("打开认证页")
                    }
                }
            } else if (!login.url.isNullOrBlank()) {
                Spacer(Modifier.height(12.dp))
                Button(
                    onClick = { onOpenBrowser(login.url) },
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Icon(Icons.AutoMirrored.Rounded.OpenInNew, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(6.dp))
                    Text("打开浏览器继续登录")
                }
            }

            if (login.mode == LoginMode.CHATGPT || login.mode == LoginMode.DEVICE) {
                Spacer(Modifier.height(6.dp))
                TextButton(onClick = onCancel) {
                    Icon(Icons.Rounded.Close, contentDescription = null, modifier = Modifier.size(16.dp))
                    Spacer(Modifier.width(4.dp))
                    Text("取消登录")
                }
            }
        }
    }
}

@Composable
private fun CenterConnectionCard(
    state: SettingsSnapshot?,
    onSaveCenter: (JSONObject) -> Unit,
) {
    var initialized by remember { mutableStateOf(false) }
    var url by remember { mutableStateOf("") }
    var deviceName by remember { mutableStateOf("") }
    var deviceId by remember { mutableStateOf("") }
    var token by remember { mutableStateOf("") }

    LaunchedEffect(state?.config) {
        val cfg = state?.config ?: return@LaunchedEffect
        if (!initialized) {
            initialized = true
            url = cfg.address?.url ?: RECOMMENDED_CENTER
            deviceName = cfg.name
            deviceId = cfg.id
            token = cfg.token
        }
    }

    val phase = state?.center?.phase ?: CenterPhase.UNCONFIGURED
    val tone = when (phase) {
        CenterPhase.ONLINE -> StatusTone.SUCCESS
        CenterPhase.CONNECTING -> StatusTone.INFO
        CenterPhase.ERROR -> StatusTone.ERROR
        CenterPhase.UNCONFIGURED -> StatusTone.NEUTRAL
    }

    SectionCard(
        title = "Arteam Center 连接",
        subtitle = state?.center?.detail ?: "配置持久化保存，后台自动静默重连",
        icon = Icons.Rounded.Hub,
        trailing = { StatusBadge(phase.label, tone) },
    ) {
        CenterFormFields(
            url = url,
            onUrlChange = { url = it },
            deviceName = deviceName,
            onDeviceNameChange = { deviceName = it },
            deviceId = deviceId,
            onDeviceIdChange = { deviceId = it },
            token = token,
            onTokenChange = { token = it },
        )
        Spacer(Modifier.height(14.dp))
        Button(
            onClick = {
                onSaveCenter(
                    json(
                        "url" to url,
                        "name" to deviceName,
                        "id" to deviceId,
                        "token" to token,
                    ),
                )
            },
            enabled = state != null,
            modifier = Modifier
                .fillMaxWidth()
                .height(48.dp),
        ) {
            Text("保存并重连")
        }
    }
}

@Composable
private fun PermissionsCard(
    state: SettingsSnapshot?,
    developerHint: String?,
    onStopProjection: () -> Unit,
    onAccessibility: () -> Unit,
    onOverlay: () -> Unit,
    onAllFilesAccess: () -> Unit,
    onNotifications: () -> Unit,
    onBattery: () -> Unit,
    onDeveloperOptions: () -> Unit,
) {
    val perms = state?.permissions
    SectionCard(
        title = "权限与 Computer Use",
        subtitle = "按需授权，屏幕共享绝不常驻状态栏",
        icon = Icons.Rounded.Security,
    ) {
        if (perms?.projection == true) {
            Surface(
                color = MaterialTheme.colorScheme.errorContainer,
                shape = RoundedCornerShape(14.dp),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(modifier = Modifier.padding(14.dp)) {
                    Text(
                        text = "当前正在共享屏幕画面",
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.SemiBold,
                        color = MaterialTheme.colorScheme.onErrorContainer,
                    )
                    Spacer(Modifier.height(4.dp))
                    Text(
                        text = "观看结束或 Computer Use 停止后会自动释放，也可立刻手动中止。",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onErrorContainer,
                    )
                    Spacer(Modifier.height(10.dp))
                    Button(
                        onClick = onStopProjection,
                        colors = ButtonDefaults.buttonColors(
                            containerColor = MaterialTheme.colorScheme.error,
                            contentColor = Color.White,
                        ),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Icon(Icons.Rounded.StopCircle, contentDescription = null, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(6.dp))
                        Text("停止当前投屏")
                    }
                }
            }
            Spacer(Modifier.height(12.dp))
        }

        OutlinedCard(
            shape = RoundedCornerShape(14.dp),
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
            colors = CardDefaults.outlinedCardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow),
            modifier = Modifier.fillMaxWidth(),
        ) {
            PermissionListRow(
                icon = Icons.Rounded.AccessibilityNew,
                title = "无障碍服务",
                subtitle = "读取界面控件与执行限时授权操作",
                enabled = perms?.accessibility,
                onClick = onAccessibility,
            )
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            PermissionListRow(
                icon = Icons.Rounded.Layers,
                title = "悬浮急停条",
                subtitle = "AI 控制期间悬浮显示，一键立刻撤权",
                enabled = perms?.overlay,
                onClick = onOverlay,
            )
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            PermissionListRow(
                icon = Icons.Rounded.FolderOpen,
                title = "所有文件访问权限",
                subtitle = "读取本机共享存储（相册、Download、Documents）",
                enabled = perms?.allFilesAccess,
                onClick = onAllFilesAccess,
            )
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            ListItem(
                headlineContent = { Text("屏幕画面（按需授权）") },
                supportingContent = {
                    Text(
                        text = if (perms?.projection == true) {
                            "当前活跃中；关闭远程画面或停止任务后将自动彻底释放"
                        } else {
                            "平时不申请、不常驻投屏图标；仅开启远程画面或视觉截屏时按需申请"
                        },
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                },
                leadingContent = {
                    Icon(
                        imageVector = Icons.Rounded.Cast,
                        contentDescription = null,
                        tint = if (perms?.projection == true) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary,
                    )
                },
                trailingContent = {
                    StatusBadge(
                        text = if (perms?.projection == true) "投屏中" else "空闲",
                        tone = if (perms?.projection == true) StatusTone.ERROR else StatusTone.NEUTRAL,
                    )
                },
                colors = ListItemDefaults.colors(containerColor = Color.Transparent),
            )
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            PermissionListRow(
                icon = Icons.Rounded.Notifications,
                title = "通知权限",
                subtitle = "后台状态栏、急停入口与远程控制确认",
                enabled = perms?.notifications,
                onClick = onNotifications,
            )
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            PermissionListRow(
                icon = Icons.Rounded.BatteryChargingFull,
                title = "电池优化白名单",
                subtitle = "允许节点在后台稳定保持连接",
                enabled = perms?.batteryExempt,
                onClick = onBattery,
            )
            if (developerHint != null) {
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                PermissionListRow(
                    icon = Icons.Rounded.DeveloperMode,
                    title = "停用子进程限制",
                    subtitle = developerHint,
                    enabled = perms?.childProcessUnrestricted,
                    unknownLabel = "待确认",
                    onClick = onDeveloperOptions,
                )
            }
        }
    }
}

@Composable
private fun PermissionListRow(
    icon: ImageVector,
    title: String,
    subtitle: String,
    enabled: Boolean?,
    unknownLabel: String = "读取中",
    onClick: () -> Unit,
) {
    val (label, tone) = when (enabled) {
        true -> "已开启" to StatusTone.SUCCESS
        false -> "未开启" to StatusTone.NEUTRAL
        null -> unknownLabel to StatusTone.NEUTRAL
    }
    ListItem(
        headlineContent = { Text(title) },
        supportingContent = { Text(subtitle, color = MaterialTheme.colorScheme.onSurfaceVariant) },
        leadingContent = { Icon(icon, contentDescription = null, tint = MaterialTheme.colorScheme.primary) },
        trailingContent = { StatusBadge(label, tone) },
        colors = ListItemDefaults.colors(containerColor = Color.Transparent),
        modifier = Modifier.clickable(onClick = onClick),
    )
}
