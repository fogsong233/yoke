package com.arteam.node

import android.Manifest
import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ComponentName
import android.content.Intent
import android.content.ServiceConnection
import android.content.pm.PackageManager
import android.media.projection.MediaProjectionConfig
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.Message
import android.os.Messenger
import android.os.RemoteException
import android.text.InputType
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.AdapterView
import android.widget.ArrayAdapter
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.Spinner
import android.widget.TextView
import android.widget.Toast
import java.util.UUID
import org.json.JSONObject

@Suppress("DEPRECATION")
internal class SettingsActivity : Activity() {
    private data class PermissionRow(val detail: TextView, val status: TextView)

    private val ui by lazy { DarkUi(this) }
    private val guide by lazy { DeviceSetupGuide(this) }
    private val main = Handler(Looper.getMainLooper())
    private lateinit var accountSummary: TextView
    private lateinit var accountError: TextView
    private lateinit var defaultModel: TextView
    private lateinit var chatgpt: Button
    private lateinit var device: Button
    private lateinit var logout: Button
    private lateinit var applyKey: Button
    private lateinit var key: EditText
    private lateinit var promptBox: LinearLayout
    private lateinit var promptText: TextView
    private lateinit var deviceCode: TextView
    private lateinit var visit: Button
    private lateinit var copy: Button
    private lateinit var cancel: Button
    private lateinit var modelSelector: Spinner
    private lateinit var effortSelector: Spinner
    private lateinit var modelSave: Button
    private lateinit var centerStatus: TextView
    private lateinit var centerForm: CenterForm
    private lateinit var centerSave: Button
    private lateinit var accessibility: PermissionRow
    private lateinit var overlay: PermissionRow
    private lateinit var projection: PermissionRow
    private lateinit var directory: PermissionRow
    private lateinit var notifications: PermissionRow
    private lateinit var battery: PermissionRow
    private var developer: PermissionRow? = null
    private lateinit var revoke: Button
    private var snapshot: SettingsSnapshot? = null
    private var models = emptyList<CodexModel>()
    private var displayedSelection: CodexSelection? = null
    private var shownEfforts = emptyList<String>()
    private var launchWhenReady: String? = null
    private var autoLogin: LoginMode? = null
    private var pendingTree: Uri? = null
    private var askedNotifications = false
    private var started = false
    private var service: Messenger? = null
    private var binding: ServiceConnection? = null
    private val reply = Messenger(Handler(main.looper, ::receive))
    private val retryBinding = Runnable(::bindNode)

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        launchWhenReady = state?.getString("launchWhenReady")
        autoLogin = LoginMode.fromWeb(state?.getString("autoLogin") ?: intent.getStringExtra(NodeIpc.LOGIN_MODE))
        intent.removeExtra(NodeIpc.LOGIN_MODE)
        val root = ui.column()
        ui.window(root)
        setContentView(root)
        val toolbar = ui.row().apply {
            setPadding(ui.dp(18), ui.dp(8), ui.dp(18), ui.dp(6))
            addView(ui.action("‹") { finish() }.apply { contentDescription = "返回" })
            addView(ui.label("本机设置", 24f, strong = true), LinearLayout.LayoutParams(0, -2, 1f).apply {
                marginStart = ui.dp(13)
            })
        }
        root.addView(toolbar)
        val content = ui.column()
        root.addView(ui.scroll(content), LinearLayout.LayoutParams(-1, 0, 1f))
        ui.stack(content, accountCard(), 0)
        ui.stack(content, centerCard(), 14)
        ui.stack(content, permissionsCard(), 14)
        startNode(NodeIpc.START)
    }

    private fun accountCard() = ui.panel("Codex 订阅账号").apply {
        accountSummary = ui.label("正在读取 Codex 状态", color = ui.muted)
        defaultModel = ui.label("模型 · 跟随 Codex 默认", color = ui.muted)
        accountError = ui.label("", color = ui.red).apply { visibility = View.GONE }
        ui.stack(this, accountSummary)
        ui.stack(this, defaultModel, 6)
        ui.stack(this, accountError)
        chatgpt = ui.action("ChatGPT 订阅登录", true) { startLogin(LoginMode.CHATGPT) }
        device = ui.action("设备码登录") { startLogin(LoginMode.DEVICE) }
        logout = ui.action("退出登录") { startLogin(LoginMode.LOGOUT) }.apply { visibility = View.GONE }
        ui.stack(this, chatgpt, 15)
        ui.stack(this, device, 8)
        ui.stack(this, logout, 8)
        promptBox = ui.column().apply {
            setPadding(ui.dp(12), ui.dp(10), ui.dp(12), ui.dp(12))
            background = ui.shape(ui.background, 10, ui.border)
            promptText = ui.label("", color = ui.muted)
            deviceCode = ui.label("", 23f, ui.blue, strong = true).apply { setTextIsSelectable(true) }
            visit = ui.action("打开浏览器") { snapshot?.codex?.login?.url?.let(::openBrowser) }
            copy = ui.action("复制设备码") { copyDeviceCode() }
            cancel = ui.action("取消登录") { send(NodeIpc.SETTINGS_CANCEL_LOGIN) }
            ui.stack(this, promptText, 0)
            ui.stack(this, deviceCode, 9)
            ui.stack(this, visit, 8)
            ui.stack(this, copy, 8)
            ui.stack(this, cancel, 8)
            visibility = View.GONE
        }
        ui.stack(this, promptBox, 12)
        modelSelector = spinner()
        effortSelector = spinner()
        val modelLabel = ui.label("模型", 13f, ui.muted, strong = true).apply { labelFor = modelSelector.id }
        val effortLabel = ui.label("推理档位", 13f, ui.muted, strong = true).apply { labelFor = effortSelector.id }
        ui.stack(this, modelLabel, 16)
        ui.stack(this, modelSelector, 5)
        ui.stack(this, effortLabel, 12)
        ui.stack(this, effortSelector, 5)
        modelSave = ui.action("应用模型设置") { saveModel() }
        ui.stack(this, modelSave, 8)
        modelSelector.onItemSelectedListener = object : AdapterView.OnItemSelectedListener {
            override fun onNothingSelected(parent: AdapterView<*>?) = Unit
            override fun onItemSelected(parent: AdapterView<*>?, view: View?, position: Int, id: Long) {
                renderEffort()
            }
        }
        val advanced = ui.column().apply {
            key = ui.field("OpenAI API Key", InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD)
                .apply { importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO; isSaveEnabled = false }
            applyKey = ui.action("使用 API Key 登录") {
                val secret = key.text.toString().trim()
                if (secret.isBlank()) key.error = "请输入 API Key" else {
                    startLogin(LoginMode.API_KEY, secret)
                    key.text.clear()
                }
            }
            ui.stack(this, key, 0)
            ui.stack(this, applyKey, 8)
            visibility = View.GONE
        }
        ui.stack(this, ui.action("高级 · 使用 API Key") {
            advanced.visibility = if (advanced.visibility == View.VISIBLE) View.GONE else View.VISIBLE
        }, 12)
        ui.stack(this, advanced, 8)
        ui.stack(this, ui.action("刷新账号与模型") { send(NodeIpc.SETTINGS_REFRESH) { putBoolean("account", true) } }, 8)
        listOf(chatgpt, device, applyKey, modelSave).forEach { it.isEnabled = false }
    }

    private fun centerCard() = ui.panel("Arteam Center 连接").apply {
        centerStatus = ui.label("正在读取连接状态", color = ui.muted)
        ui.stack(this, centerStatus)
        centerForm = CenterForm(ui, this)
        centerSave = ui.action("保存并重连", true) {
            send(NodeIpc.SETTINGS_SAVE_CENTER) { putString("text", centerForm.value().toString()) }
        }.apply { isEnabled = false }
        ui.stack(this, centerSave, 14)
    }

    private fun permissionsCard() = ui.panel("权限与 Computer Use").apply {
        accessibility = permission(this, "无障碍服务", "读取屏幕控件与执行授权操作", guide::accessibility)
        this@SettingsActivity.overlay = permission(this, "悬浮急停条", "AI 控制期间可立刻撤权", guide::overlay)
        projection = permission(this, "屏幕分享", "开启屏幕分享") {
            if (snapshot?.permissions?.projection == true) startNode(NodeIpc.STOP_PROJECTION) else requestProjection()
        }
        directory = permission(this, "SAF 授权目录", "选择只读目录", ::chooseDirectory)
        revoke = ui.action("撤销目录授权") { send(NodeIpc.TREE) }.apply { visibility = View.GONE }
        ui.stack(this, revoke, 6)
        notifications = permission(this, "通知权限", "后台状态、急停与本机设置入口", ::requestNotifications)
        battery = permission(this, "电池优化白名单", "允许 Android 在后台保持节点连接", guide::battery)
        guide.developerHint?.let {
            developer = permission(this, "停用子进程限制", it, guide::developerOptions)
        }
    }

    private fun permission(panel: LinearLayout, title: String, detail: String, action: () -> Unit): PermissionRow {
        val text = ui.label(detail, 12f, ui.muted)
        val status = ui.label("", 12f, ui.muted, strong = true)
        ui.stack(panel, View(this).apply { setBackgroundColor(ui.border) }, 12)
        panel.getChildAt(panel.childCount - 1).layoutParams.height = ui.dp(1)
        val row = ui.row().apply {
            minimumHeight = ui.dp(54)
            isFocusable = true
            setOnClickListener { action() }
            addView(ui.column().apply {
                addView(ui.label(title, 15f, strong = true))
                addView(text)
            }, LinearLayout.LayoutParams(0, -2, 1f).apply { marginEnd = ui.dp(8) })
            addView(status)
        }
        ui.stack(panel, row, 5)
        ui.status(status, "读取中", ui.muted, pill = true)
        return PermissionRow(text, status)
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
        key.text.clear()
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
                flushDirectory()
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
                render(state)
                requestAutoLogin()
            }
            NodeIpc.READY -> Unit
            else -> return false
        }
        return true
    }

    private fun render(state: SettingsSnapshot) {
        val codex = state.codex
        val account = codex.catalog.account
        val status = when (account?.type) {
            "chatgpt" -> listOfNotNull(account.email ?: "ChatGPT 已登录", account.plan?.replaceFirstChar(Char::uppercase)).joinToString(" · ")
            "apiKey" -> "已使用 API Key 登录"
            null -> if (codex.checked) "未登录" else "正在读取 Codex 状态"
            else -> "已登录 · ${account.type}"
        }
        ui.status(accountSummary, status, if (account != null) ui.green else ui.muted)
        val model = codex.catalog.selectedModel(state.selection)
        val effective = codex.catalog.resolve(state.selection)
        defaultModel.text = listOfNotNull(model?.label ?: effective.model ?: "跟随 Codex 默认", effective.effort)
            .joinToString(" · ", prefix = "当前模型 · ")
        accountError.text = codex.error.orEmpty()
        accountError.visibility = if (codex.error != null) View.VISIBLE else View.GONE
        val canSignIn = codex.login == null && !state.busy
        listOf(chatgpt, device, logout, applyKey).forEach { it.isEnabled = canSignIn }
        logout.visibility = if (account == null) View.GONE else View.VISIBLE
        renderLogin(codex.login)
        renderModels(codex.catalog.models, state.selection)
        val phase = state.center.phase
        val color = when (phase) {
            CenterPhase.ONLINE -> ui.green
            CenterPhase.CONNECTING -> ui.blue
            CenterPhase.ERROR -> ui.red
            CenterPhase.UNCONFIGURED -> ui.muted
        }
        ui.status(centerStatus, state.center.detail?.let { "${phase.label} · $it" } ?: phase.label, color)
        centerForm.initial(state.config)
        centerSave.isEnabled = true
        val permissions = state.permissions
        renderPermission(accessibility, permissions.accessibility)
        renderPermission(overlay, permissions.overlay)
        renderPermission(projection, permissions.projection)
        projection.detail.text = if (permissions.projection) "停止屏幕分享" else "开启屏幕分享"
        renderPermission(directory, permissions.directoryGranted)
        directory.detail.text = permissions.directoryName ?: if (permissions.directoryGranted) "已授权只读目录" else "选择只读目录"
        revoke.visibility = if (permissions.directoryGranted) View.VISIBLE else View.GONE
        renderPermission(notifications, permissions.notifications)
        renderPermission(battery, permissions.batteryExempt)
        developer?.let { row ->
            permissions.childProcessUnrestricted?.let { renderPermission(row, it) }
                ?: ui.status(row.status, "待确认", ui.muted, pill = true)
        }
    }

    private fun renderPermission(row: PermissionRow, enabled: Boolean) {
        ui.status(row.status, if (enabled) "已开启" else "未开启", if (enabled) ui.green else ui.muted, pill = true)
    }

    private fun renderLogin(login: LoginPrompt?) {
        promptBox.visibility = if (login == null) View.GONE else View.VISIBLE
        if (login == null) return
        val hasCode = login.code != null
        promptText.text = when {
            hasCode -> "设备码在 15 分钟内有效\n${login.url}"
            login.url != null -> "请在浏览器完成登录，Codex 会自动更新账号状态"
            login.mode == LoginMode.LOGOUT -> "正在退出登录"
            else -> "正在准备登录"
        }
        deviceCode.text = login.code.orEmpty()
        deviceCode.visibility = if (hasCode) View.VISIBLE else View.GONE
        copy.visibility = deviceCode.visibility
        visit.visibility = if (login.url == null) View.GONE else View.VISIBLE
        cancel.visibility = if (login.mode in listOf(LoginMode.CHATGPT, LoginMode.DEVICE)) View.VISIBLE else View.GONE
        if (login.mode == LoginMode.CHATGPT && login.url != null && login.id == launchWhenReady) {
            launchWhenReady = null
            openBrowser(login.url)
        }
    }

    private fun renderModels(next: List<CodexModel>, selection: CodexSelection) {
        if (models != next || displayedSelection != selection) {
            models = next
            displayedSelection = selection
            val default = next.firstOrNull { it.default }?.label
            modelSelector.adapter = options(listOf(default?.let { "自动 · $it" } ?: "跟随 Codex 默认") + next.map { it.label })
            modelSelector.setSelection(next.indexOfFirst { it.name == selection.model } + 1)
            renderEffort(reset = true)
        }
        modelSelector.isEnabled = next.isNotEmpty()
        modelSave.isEnabled = next.isNotEmpty()
    }

    private fun renderEffort(reset: Boolean = false) {
        val model = models.getOrNull(modelSelector.selectedItemPosition - 1) ?: models.firstOrNull { it.default }
        val efforts = model?.efforts.orEmpty()
        if (!reset && efforts == shownEfforts) return
        shownEfforts = efforts
        effortSelector.adapter = options(listOf(model?.defaultEffort?.let { "自动 · $it" } ?: "跟随模型默认") + efforts)
        effortSelector.setSelection(efforts.indexOf(displayedSelection?.effort) + 1)
        effortSelector.isEnabled = efforts.isNotEmpty()
    }

    private fun saveModel() {
        val model = models.getOrNull(modelSelector.selectedItemPosition - 1)?.name
        val effort = shownEfforts.getOrNull(effortSelector.selectedItemPosition - 1)
        if (send(NodeIpc.SETTINGS_SAVE_MODEL) { putString("text", CodexSelection(model, effort).wire().toString()) }) {
            toast("正在应用模型设置")
        }
    }

    private fun spinner() = Spinner(this, Spinner.MODE_DROPDOWN).apply {
        id = View.generateViewId()
        minimumHeight = ui.dp(48)
        setPopupBackgroundDrawable(ui.shape(ui.card, 9, ui.border))
        background = ui.shape(ui.background, 9, ui.border)
    }

    private fun options(values: List<String>) = object : ArrayAdapter<String>(this, android.R.layout.simple_spinner_item, values) {
        override fun getView(position: Int, convertView: View?, parent: ViewGroup): View =
            ui.label("${getItem(position)}  ▾").apply { setPadding(ui.dp(12), ui.dp(13), ui.dp(12), ui.dp(13)) }

        override fun getDropDownView(position: Int, convertView: View?, parent: ViewGroup): View =
            ui.label(getItem(position).orEmpty()).apply { setPadding(ui.dp(14), ui.dp(13), ui.dp(14), ui.dp(13)) }
    }

    private fun requestAutoLogin() {
        if (service == null || snapshot == null) return
        autoLogin?.let { mode ->
            autoLogin = null
            if (snapshot?.codex?.login == null && snapshot?.busy == false) startLogin(mode)
        }
    }

    private fun startLogin(mode: LoginMode, key: String? = null) {
        val id = UUID.randomUUID().toString()
        if (send(NodeIpc.LOGIN) {
            putString("mode", mode.wire)
            putString("id", id)
            if (key != null) putString("key", key)
        } && mode == LoginMode.CHATGPT) launchWhenReady = id
    }

    private fun openBrowser(url: String) {
        runCatching { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addCategory(Intent.CATEGORY_BROWSABLE)) }
            .onFailure { toast("无法打开系统浏览器") }
    }

    private fun copyDeviceCode() {
        val code = snapshot?.codex?.login?.code ?: return
        val clipboard = getSystemService(ClipboardManager::class.java)
        clipboard.setPrimaryClip(ClipData.newPlainText("Codex 设备码", code).apply {
            description.extras = android.os.PersistableBundle().apply { putBoolean("android.content.extra.IS_SENSITIVE", true) }
        })
        if (Build.VERSION.SDK_INT < 33) toast("设备码已复制")
    }

    private fun requestProjection() {
        val manager = getSystemService(MediaProjectionManager::class.java)
        val request = if (Build.VERSION.SDK_INT >= 34) {
            manager.createScreenCaptureIntent(MediaProjectionConfig.createConfigForDefaultDisplay())
        } else manager.createScreenCaptureIntent()
        runCatching { startActivityForResult(request, CAPTURE) }.onFailure { toast("系统屏幕分享不可用") }
    }

    private fun chooseDirectory() {
        val picker = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
        runCatching { startActivityForResult(picker, PICK_TREE) }.onFailure { toast("系统目录选择器不可用") }
    }

    override fun onActivityResult(request: Int, result: Int, data: Intent?) {
        super.onActivityResult(request, result, data)
        if (result != RESULT_OK || data == null) return
        when (request) {
            CAPTURE -> startNode(NodeIpc.PROJECTION, data)
            PICK_TREE -> {
                val uri = data.data ?: return
                pendingTree = uri
                flushDirectory()
            }
        }
    }

    private fun flushDirectory() {
        val uri = pendingTree ?: return
        if (service == null) return
        pendingTree = null
        val existed = contentResolver.persistedUriPermissions.any { it.uri == uri && it.isReadPermission }
        runCatching {
            contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
            check(send(NodeIpc.TREE) { putString("uri", uri.toString()) })
        }.onFailure {
            if (!existed) runCatching { contentResolver.releasePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION) }
            toast("无法保存目录授权，请重新选择")
        }
    }

    private fun requestNotifications() {
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED &&
            (!askedNotifications || shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS))
        ) {
            askedNotifications = true
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), NOTIFICATIONS)
        } else guide.notifications()
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, results: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, results)
        if (requestCode == NOTIFICATIONS && service != null) send(NodeIpc.SETTINGS_REFRESH)
    }

    private fun startNode(action: String, projection: Intent? = null) {
        val intent = Intent(this, AndroidNodeService::class.java).setAction(action)
        if (projection != null) intent.putExtra("projection", projection)
        runCatching { startForegroundService(intent) }.onFailure { toast("无法启动本机节点") }
    }

    private fun toast(text: String) {
        if (text.isNotBlank()) Toast.makeText(this, text, Toast.LENGTH_SHORT).show()
    }

    companion object {
        private const val CAPTURE = 1
        private const val PICK_TREE = 2
        private const val NOTIFICATIONS = 3
    }
}
