package com.arteam.node

import android.app.Activity
import android.app.AlertDialog
import android.content.ComponentName
import android.content.Intent
import android.content.ServiceConnection
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.Message
import android.os.Messenger
import android.os.ParcelFileDescriptor
import android.os.RemoteException
import android.view.View
import android.view.WindowManager
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.Toast
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.io.IOException
import java.util.Base64
import java.util.UUID
import org.json.JSONArray
import org.json.JSONObject

@Suppress("DEPRECATION", "OVERRIDE_DEPRECATION")
internal class MainActivity : Activity() {
    private data class Page(
        val id: String, val document: String, val bridge: JavaScriptReplyProxy, val lifetime: ParcelFileDescriptor,
    )

    private val ui by lazy { DarkUi(this) }
    private val main = Handler(Looper.getMainLooper())
    private val reconnect = Runnable(::bindNode)
    private lateinit var layout: FrameLayout
    private var connection: NodeConnection? = null
    private var closing = false
    private var hostId: String? = null
    private var center: CenterAddress? = null
    private var fallback: View? = null
    private var failedUrl: String? = null
    private var webView: WebView? = null
    private var page: Page? = null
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
        ui.window(layout)
        setContentView(layout)
        showFallback()
        startNode(NodeIpc.START)
        bindNode()
    }

    override fun onResume() {
        super.onResume()
        resumed = true
        send(NodeIpc.DESCRIBE)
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
        if (view == null) super.onBackPressed()
        else if (view.canGoBack()) view.goBack() else showSettings()
    }

    private fun receive(msg: Message): Boolean {
        val data = msg.data
        when (msg.what) {
            NodeIpc.READY -> {
                val host = data.getString("hostId") ?: return true
                val address = data.getString("center")?.let(CenterAddress::parse)
                val changed = hostId != host || center != address
                hostId = host
                center = address
                if (address == null) {
                    if (changed) showFallback(data.getString("name"))
                } else if (changed || (webView == null && failedUrl != address.url)) openCenter()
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
            NodeIpc.BRIDGE_STATUS -> {
                val current = page?.takeIf { it.id == data.getString("page") } ?: return true
                val payload = data.getString("text")?.let { runCatching { JSONObject(it) }.getOrNull() } ?: return true
                if (!post(current, jsonArray(listOf("native", data.getInt("request"), payload)))) closePage()
            }
            NodeIpc.NATIVE_STATUS -> toast(data.getString("text").orEmpty())
            else -> return false
        }
        return true
    }

    private fun openCenter() {
        val address = center ?: return
        val host = hostId ?: return
        clearFallback()
        disposeWebView()
        failedUrl = null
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

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (view === webView && request.isForMainFrame) loadFailed("暂时无法打开 Center，请检查网络和地址。")
            }

            override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) {
                val loginForm = response.statusCode == 401 && request.url.path == "/login"
                if (view === webView && request.isForMainFrame && !loginForm) {
                    loadFailed("Center 返回 HTTP ${response.statusCode}，请重试或检查本机设置。")
                }
            }

            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                if (view === webView) loadFailed("网页进程已退出，可以重新打开 Center。")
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

    private fun loadFailed(message: String) {
        failedUrl = center?.url
        showFallback(problem = message)
    }

    private fun showFallback(deviceName: String? = null, problem: String? = null) {
        disposeWebView()
        clearFallback()
        val content = ui.column()
        ui.stack(content, ui.label("Arteam", 32f, strong = true), 12)
        ui.stack(content, ui.label(problem ?: "连接 Center，在手机上打开 Arteam 工作台。", 15f, ui.muted), 8)
        val card = ui.panel(if (problem == null) "连接你的 Center" else "无法打开 Center")
        ui.stack(content, card, 20)
        if (problem == null) {
            window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
            val form = CenterForm(ui, card)
            val host = hostId
            form.initial(CenterConfig(null, host.orEmpty(), deviceName ?: "Android", ""))
            ui.stack(card, ui.action("保存并打开 Center", true) {
                if (!send(NodeIpc.SETTINGS_SAVE_CENTER) { putString("text", form.value().toString()) }) {
                    toast("本机节点正在启动")
                }
            }.apply { isEnabled = host != null }, 14)
        } else {
            ui.stack(card, ui.label(center?.origin.orEmpty(), color = ui.muted))
            ui.stack(card, ui.action("重新打开 Center", true, ::openCenter), 14)
        }
        ui.stack(card, ui.action("打开本机设置") { showSettings() }, 8)
        fallback = ui.scroll(content).also { layout.addView(it, FrameLayout.LayoutParams(-1, -1)) }
    }

    private fun clearFallback() {
        fallback?.let(layout::removeView)
        fallback = null
        window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
    }

    private fun showSettings(mode: LoginMode? = null): Boolean {
        consentDialog?.dismiss()
        return runCatching {
            startActivity(Intent(this, SettingsActivity::class.java).apply {
                mode?.let { putExtra(NodeIpc.LOGIN_MODE, it.wire) }
            })
        }.isSuccess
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
            "status", "openSettings", "startLogin" -> {
                val request = (event.opt(2) as? Number)?.toInt()?.takeIf { it > 0 } ?: return
                if (command == "status") {
                    if (!send(NodeIpc.BRIDGE_STATUS) { putString("page", current.id); putInt("request", request) }) {
                        nativeReply(current, request, false)
                    }
                } else {
                    val mode = LoginMode.fromWeb(event.opt(3) as? String)
                    val allowed = resumed && (command == "openSettings" || mode != null)
                    nativeReply(current, request, allowed && showSettings(mode))
                }
            }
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

    private fun nativeReply(page: Page, request: Int, ok: Boolean) {
        if (!post(page, jsonArray(listOf("native", request, ok)))) closePage()
    }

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
        if (!resumed || consentDialog?.isShowing == true) {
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

    private fun startNode(action: String) {
        val intent = Intent(this, AndroidNodeService::class.java).setAction(action)
        runCatching { startForegroundService(intent) }.onFailure { toast("无法启动本机节点") }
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
        consentDialog?.dismiss()
        disposeWebView()
        connection?.let(::dropBinding)
        super.onDestroy()
    }

}
