package com.arteam.node

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.ComponentName
import android.content.Context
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
import android.os.ParcelFileDescriptor
import android.os.RemoteException
import android.text.InputType
import android.view.Gravity
import android.view.WindowManager
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ImageButton
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.io.IOException
import java.net.URI
import java.util.Base64
import java.util.Locale
import java.util.UUID
import org.json.JSONArray
import org.json.JSONObject

internal data class CenterAddress(val url: String, val origin: String) {
    companion object {
        fun parse(value: String): CenterAddress? = runCatching {
            val uri = URI(value.trim())
            val scheme = requireNotNull(uri.scheme).lowercase(Locale.ROOT)
            val host = requireNotNull(uri.host).lowercase(Locale.ROOT)
            require(scheme == "https" || (scheme == "http" && host in setOf("127.0.0.1", "localhost")))
            require(uri.rawUserInfo == null && (uri.port == -1 || uri.port in 1..65535))
            val port = uri.port.takeIf { it != -1 && it != if (scheme == "https") 443 else 80 }
            CenterAddress(uri.toASCIIString(), "$scheme://$host${port?.let { ":$it" }.orEmpty()}")
        }.getOrNull()
    }
}

@Suppress("DEPRECATION", "OVERRIDE_DEPRECATION")
internal class MainActivity : Activity() {
    private data class Page(
        val id: String, val document: String, val bridge: JavaScriptReplyProxy, val lifetime: ParcelFileDescriptor,
    )

    private val preferences by lazy { getSharedPreferences("settings", Context.MODE_PRIVATE) }
    private val main = Handler(Looper.getMainLooper())
    private val reconnect = Runnable(::bindNode)
    private val guide by lazy { DeviceSetupGuide(this) }
    private lateinit var layout: FrameLayout
    private var connection: NodeConnection? = null
    private var closing = false
    private var hostId: String? = null
    private var center: CenterAddress? = null
    private var webView: WebView? = null
    private var page: Page? = null
    private var settingsDialog: AlertDialog? = null
    private var consentDialog: AlertDialog? = null
    private var visible = false
    private var resumed = false
    private inner class NodeConnection : ServiceConnection {
        val reply = Messenger(Handler(main.looper) { if (connection === this) receive(it) else true })
        var service: Messenger? = null

        override fun onServiceConnected(name: ComponentName, binder: IBinder) {
            if (connection !== this) return
            service = Messenger(binder)
            send(NodeIpc.DESCRIBE)
        }

        override fun onServiceDisconnected(name: ComponentName) {
            dropBinding(this)
        }

        override fun onBindingDied(name: ComponentName) {
            dropBinding(this)
        }

        override fun onNullBinding(name: ComponentName) {
            dropBinding(this)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        layout = FrameLayout(this)
        setContentView(layout)
        layout.addView(ImageButton(this).apply {
            setImageResource(android.R.drawable.ic_menu_preferences)
            contentDescription = "本机设置"
            setOnClickListener { showSettings() }
        }, FrameLayout.LayoutParams(dp(44), dp(44), Gravity.TOP or Gravity.END))
        center = preferences.getString("center", null)?.let(CenterAddress::parse)
        startNode(NodeIpc.START)
        bindNode()
        if (center == null || intent.action == NodeIpc.OPEN_SETTINGS) showSettings()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (intent.action == NodeIpc.OPEN_SETTINGS) showSettings()
    }

    override fun onResume() {
        super.onResume()
        resumed = true
    }

    override fun onStart() {
        super.onStart()
        updateNodeVisibility(true)
    }

    override fun onStop() {
        updateNodeVisibility(false)
        super.onStop()
    }

    private fun updateNodeVisibility(value: Boolean) {
        visible = value
        page?.let { current ->
            send(NodeIpc.VISIBILITY) {
                putString("page", current.id)
                putBoolean("visible", value)
            }
        }
    }

    override fun onPause() {
        resumed = false
        consentDialog?.dismiss()
        super.onPause()
    }

    override fun onBackPressed() {
        val view = webView
        if (view?.canGoBack() == true) view.goBack() else showSettings()
    }

    private fun receive(msg: Message): Boolean {
        val data = msg.data
        when (msg.what) {
            NodeIpc.READY -> {
                hostId = data.getString("hostId")
                openCenter()
            }
            NodeIpc.PACKET -> {
                val current = page ?: return true
                if (data.getString("page") != current.id) return true
                val payload = data.getString("text") ?: return true
                val seq = data.getLong("frame")
                val envelope = if (seq != 0L) jsonArray(listOf("frame", payload, seq)) else jsonArray(listOf("data", payload))
                if (!post(current, envelope)) closePage()
            }
            NodeIpc.ASK_CONSENT -> askConsent(data)
            NodeIpc.NATIVE_STATUS -> toast(data.getString("text").orEmpty())
            else -> return false
        }
        return true
    }

    private fun openCenter() {
        val address = center ?: return
        val host = hostId ?: return
        disposeWebView()
        val view = WebView(this)
        webView = view
        view.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = android.webkit.WebSettings.MIXED_CONTENT_NEVER_ALLOW
            setGeolocationEnabled(false)
        }
        view.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                if (!request.isForMainFrame) return false
                val destination = CenterAddress.parse(request.url.toString())
                if (destination?.origin == address.origin) return false
                if (request.url.scheme in setOf("https", "http")) {
                    runCatching { startActivity(Intent(Intent.ACTION_VIEW, request.url).addCategory(Intent.CATEGORY_BROWSABLE)) }
                }
                return true
            }

            override fun onPageStarted(view: WebView, url: String?, favicon: android.graphics.Bitmap?) {
                if (view === webView) closePage()
            }

            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                disposeWebView()
                layout.post { if (!isDestroyed) openCenter() }
                return true
            }
        }
        val supported = WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) &&
            WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)
        if (supported) {
            val origins = setOf(address.origin)
            WebViewCompat.addWebMessageListener(view, "arteamNative", origins) { source, message, origin, top, bridge ->
                if (source === webView && top && CenterAddress.parse(origin.toString())?.origin == address.origin) {
                    message.data?.let { fromWeb(it, bridge) }
                }
            }
            val script = assets.open("local-node.js").bufferedReader().use { it.readText() }
                .replace("__ARTEAM_HOST_ID__", JSONObject.quote(host))
            WebViewCompat.addDocumentStartJavaScript(view, script, origins)
        } else {
            toast("请更新 Android System WebView 以启用本机直连")
        }
        layout.addView(view, 0, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
        view.loadUrl(address.url)
    }

    private fun fromWeb(raw: String, bridge: JavaScriptReplyProxy) {
        if (raw.length > NodeIpc.PAYLOAD_LIMIT * 2) return
        val event = runCatching { JSONArray(raw) }.getOrNull() ?: return
        val command = event.optString(0)
        val document = event.optString(1)
        if (!document.matches(Regex("[0-9a-f]{32}"))) return
        if (command == "ready") {
            val current = page
            if (current != null && current.document != document) return
            if (current == null) {
                val (reader, writer) = try {
                    ParcelFileDescriptor.createPipe()
                } catch (_: IOException) {
                    runCatching { bridge.postMessage(jsonArray(listOf("disconnect")).toString()) }
                    return
                }
                val id = UUID.randomUUID().toString()
                page = Page(id, document, bridge, writer)
                val sent = try {
                    send(NodeIpc.CONNECT) {
                        putString("page", id)
                        putBoolean("visible", visible)
                        putParcelable(NodeIpc.LIFETIME, reader)
                    }
                } finally {
                    runCatching { reader.close() }
                }
                if (!sent) {
                    closePage()
                    return
                }
            }
            if (!post(requireNotNull(page), jsonArray(listOf("ready")))) closePage()
            return
        }
        val current = page?.takeIf { it.document == document } ?: return
        when (command) {
            "close" -> closePage()
            "ack" -> send(NodeIpc.FRAME_ACK) {
                putString("page", current.id)
                putLong("seq", event.optLong(2))
            }
            "text" -> {
                val text = event.opt(2) as? String ?: return
                if (text.length <= NodeIpc.PAYLOAD_LIMIT) send(NodeIpc.PACKET) {
                    putString("page", current.id)
                    putString("text", text)
                }
            }
            "binary" -> {
                val text = event.opt(2) as? String ?: return
                val bytes = runCatching { Base64.getDecoder().decode(text) }.getOrNull() ?: return
                if (bytes.size <= NodeIpc.PAYLOAD_LIMIT) send(NodeIpc.PACKET) {
                    putString("page", current.id)
                    putByteArray("bytes", bytes)
                }
            }
        }
    }

    private fun post(page: Page, message: JSONArray): Boolean =
        runCatching { page.bridge.postMessage(message.toString()) }.isSuccess

    private fun closePage() {
        val current = detachPage() ?: return
        send(NodeIpc.DISCONNECT) { putString("page", current.id) }
    }

    private fun detachPage(): Page? {
        val current = page ?: return null
        page = null
        runCatching { current.lifetime.close() }
        post(current, jsonArray(listOf("disconnect")))
        consentDialog?.dismiss()
        return current
    }

    private fun askConsent(data: Bundle) {
        val current = page?.takeIf { it.id == data.getString("page") } ?: return
        val id = data.getString("consent") ?: return
        fun respond(allowed: Boolean) {
            if (page !== current) return
            send(NodeIpc.CONFIRM) {
                putString("page", current.id)
                putString("consent", id)
                putBoolean("allowed", allowed)
            }
        }
        if (!resumed || settingsDialog?.isShowing == true || consentDialog?.isShowing == true) {
            respond(false)
            return
        }
        val holder = if (data.getString("holder") == "ai") "AI" else "人工接管"
        val workspace = data.getString("workspace")?.let { "\n工作区 $it" }.orEmpty()
        val seconds = (data.getLong("ttl") + 999) / 1_000
        var responded = false
        val dialog = AlertDialog.Builder(this)
            .setTitle("允许控制 Android 屏幕？")
            .setMessage("${center?.origin.orEmpty()}\n$holder · $seconds 秒$workspace")
            .setNegativeButton("拒绝", null)
            .setPositiveButton("允许") { _, _ ->
                responded = true
                respond(resumed && page === current)
            }
            .create()
        consentDialog = dialog
        dialog.setOnDismissListener {
            consentDialog = null
            if (!responded) respond(false)
        }
        dialog.window?.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        dialog.show()
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).filterTouchesWhenObscured = true
        dialog.window?.decorView?.postDelayed({ if (consentDialog === dialog) dialog.dismiss() }, 30_000)
    }

    private fun showSettings() {
        if (settingsDialog?.isShowing == true) return
        consentDialog?.dismiss()
        val panel = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20), dp(12), dp(20), dp(12))
        }
        val centerInput = EditText(this).apply {
            hint = "Center URL"
            setSingleLine()
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            setText(preferences.getString("center", ""))
        }
        panel.addView(centerInput)
        fun button(caption: String, click: () -> Unit) {
            panel.addView(Button(this).apply {
                text = caption
                isAllCaps = false
                setOnClickListener { click() }
            })
        }
        button("保存并打开 Center") {
            val address = CenterAddress.parse(centerInput.text.toString())
            if (address == null) {
                centerInput.error = "请输入 HTTPS 地址，或本机 HTTP 地址"
            } else {
                preferences.edit().putString("center", address.url).apply()
                center = address
                openCenter()
                settingsDialog?.dismiss()
            }
        }
        button("开启屏幕分享", ::requestProjection)
        button("停止屏幕分享") { startNode(NodeIpc.STOP_PROJECTION) }
        button("启用无障碍服务", guide::accessibility)
        button("允许悬浮急停", guide::overlay)
        button("选择只读目录") {
            startActivityForResult(Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).addFlags(
                Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION,
            ), PICK_TREE)
        }
        button("撤销目录授权") { send(NodeIpc.TREE) }
        button("配置 Codex API 密钥", ::showLogin)
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            button("允许后台任务通知") { requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 3) }
        }
        button("电池优化设置", guide::battery)
        button("应用设置与厂商自启动选项", guide::appDetails)
        guide.developerHint?.let { hint ->
            panel.addView(TextView(this).apply { text = hint })
            button("打开开发者选项", guide::developerOptions)
        }
        val dialog = AlertDialog.Builder(this)
            .setTitle("Arteam 本机设置")
            .setView(ScrollView(this).apply { addView(panel) })
            .setNegativeButton("关闭", null)
            .create()
        settingsDialog = dialog
        dialog.setOnDismissListener { settingsDialog = null }
        dialog.show()
    }

    private fun showLogin() {
        val key = EditText(this).apply {
            hint = "OpenAI API key"
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
            setSingleLine()
        }
        val dialog = AlertDialog.Builder(this).setTitle("Codex 登录")
            .setView(key)
            .setNegativeButton("取消", null)
            .setPositiveButton("保存") { _, _ ->
                val secret = key.text.toString().trim()
                if (secret.isNotEmpty()) {
                    if (!send(NodeIpc.LOGIN) { putString("key", secret) }) toast("本机 Node 正在启动")
                    key.text.clear()
                }
            }.create()
        dialog.window?.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        dialog.show()
    }

    private fun requestProjection() {
        val manager = getSystemService(MediaProjectionManager::class.java)
        val intent = if (Build.VERSION.SDK_INT >= 34) {
            manager.createScreenCaptureIntent(MediaProjectionConfig.createConfigForDefaultDisplay())
        } else manager.createScreenCaptureIntent()
        try {
            startActivityForResult(intent, CAPTURE)
        } catch (_: ActivityNotFoundException) {
            toast("系统屏幕分享不可用")
        }
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (resultCode != RESULT_OK || data == null) return
        when (requestCode) {
            CAPTURE -> startNode(NodeIpc.PROJECTION, data)
            PICK_TREE -> {
                val uri = data.data ?: return
                runCatching {
                    contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    check(send(NodeIpc.TREE) { putString("uri", uri.toString()) })
                }.onFailure { toast("无法保存目录授权，请重新选择。") }
            }
        }
    }

    private fun startNode(action: String, projection: Intent? = null) {
        val intent = Intent(this, AndroidNodeService::class.java).setAction(action)
        if (projection != null) intent.putExtra("projection", projection)
        startForegroundService(intent)
    }

    private fun bindNode() {
        if (closing || connection != null) return
        val next = NodeConnection()
        connection = next
        val intent = Intent(this, AndroidNodeService::class.java)
        if (!bindService(intent, next, BIND_AUTO_CREATE)) dropBinding(next)
    }

    private fun dropBinding(binding: NodeConnection) {
        if (connection !== binding) return
        connection = null
        hostId = null
        binding.service = null
        detachPage()
        unbindService(binding)
        if (!closing) main.postDelayed(reconnect, 250)
    }

    private fun send(what: Int, data: Bundle.() -> Unit = {}): Boolean {
        val binding = connection ?: return false
        val target = binding.service ?: return false
        return try {
            target.send(Message.obtain(null, what).apply {
                replyTo = binding.reply
                this.data = Bundle().apply(data)
            })
            true
        } catch (_: RemoteException) {
            dropBinding(binding)
            false
        }
    }

    private fun toast(text: String) = Toast.makeText(this, text, Toast.LENGTH_LONG).show()
    private fun dp(pixels: Int) = (pixels * resources.displayMetrics.density).toInt()

    private fun disposeWebView() {
        closePage()
        val view = webView ?: return
        webView = null
        layout.removeView(view)
        view.destroy()
    }

    override fun onDestroy() {
        closing = true
        main.removeCallbacks(reconnect)
        settingsDialog?.dismiss()
        consentDialog?.dismiss()
        disposeWebView()
        connection?.let(::dropBinding)
        super.onDestroy()
    }

    companion object {
        private const val CAPTURE = 1
        private const val PICK_TREE = 2
    }
}
