package com.arteam.node

import android.app.Activity
import android.content.ComponentName
import android.content.Intent
import android.content.ServiceConnection
import android.graphics.Bitmap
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
import android.view.View
import android.view.WindowInsets
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.CloudOff
import androidx.compose.material.icons.rounded.Hub
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Security
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.platform.ViewCompositionStrategy
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.DialogProperties
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.io.IOException
import java.util.Base64
import java.util.UUID
import org.json.JSONArray
import org.json.JSONObject

internal class MainActivity : ComponentActivity() {
    private data class Page(
        val id: String,
        val document: String,
        val bridge: JavaScriptReplyProxy,
        val lifetime: ParcelFileDescriptor,
        val boundHostId: String?,
        val boundOrigin: String?,
    )

    internal sealed interface OverlayState {
        data object Loading : OverlayState
        data object Web : OverlayState
        data class Setup(val hostId: String?, val deviceName: String) : OverlayState
        data class Error(val origin: String, val message: String) : OverlayState
    }

    private data class ConsentPrompt(
        val page: Page,
        val consentId: String,
        val origin: String,
        val holderLabel: String,
        val seconds: Long,
        val workspace: String?,
    )

    private val main = Handler(Looper.getMainLooper())
    private val reconnect = Runnable(::bindNode)
    private var reconnectDelayMs = 250L
    private lateinit var layout: FrameLayout
    private lateinit var downloads: WebViewDownloadManager
    private var composeOverlay: ComposeView? = null
    private var overlayState by mutableStateOf<OverlayState>(OverlayState.Loading)
    private var consentPrompt by mutableStateOf<ConsentPrompt?>(null)
    private val expireConsent = Runnable { dismissConsent(allowed = false) }
    private var connection: NodeConnection? = null
    private var closing = false
    private var hostId: String? = null
    private var center: CenterAddress? = null
    private var failedUrl: String? = null
    private var webView: WebView? = null
    private var webHostId: String? = null
    private var webOrigin: String? = null
    private var page: Page? = null
    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private var lightSystemBars = false
    private var visible = false
    private var resumed = false

    private val fileChooserLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult(),
    ) { result ->
        val callback = filePathCallback
        filePathCallback = null
        callback?.onReceiveValue(WebViewFileHelper.parseFileChooserResult(result.resultCode, result.data))
    }

    private val projectionLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult(),
    ) { result ->
        val data = result.data
        if (result.resultCode == Activity.RESULT_OK && data != null) {
            val intent = Intent(this, AndroidNodeService::class.java)
                .setAction(NodeIpc.PROJECTION)
                .putExtra("projection", data)
            runCatching { startForegroundService(intent) }
        } else {
            runCatching {
                startService(Intent(this, AndroidNodeService::class.java).setAction(NodeIpc.PROJECTION_DENIED))
            }
        }
    }

    private inner class NodeConnection : ServiceConnection {
        val reply = Messenger(Handler(main.looper) { if (connection === this) receive(it) else true })
        var service: Messenger? = null

        override fun onServiceConnected(name: ComponentName, binder: IBinder) {
            if (connection !== this) return
            service = Messenger(binder)
            reconnectDelayMs = 250
            sendNodeVisibility()
            send(NodeIpc.DESCRIBE)
        }

        override fun onServiceDisconnected(name: ComponentName) = dropBinding(this)
        override fun onBindingDied(name: ComponentName) = dropBinding(this)
        override fun onNullBinding(name: ComponentName) = dropBinding(this)
    }

    @Suppress("DEPRECATION")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        configureImmersiveEdgeToEdge(this)
        window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
        downloads = WebViewDownloadManager(this) { msg ->
            main.post { if (!closing) toast(msg) }
        }
        layout = FrameLayout(this).apply {
            setBackgroundColor(0xFF0D1117.toInt())
            if (Build.VERSION.SDK_INT >= 30) {
                setOnApplyWindowInsetsListener { view, insets ->
                    // Let WebView extend edge-to-edge under status/nav bars and receive full safe-area insets;
                    // only pad the bottom when the soft keyboard (IME) is open.
                    val imeBottom = insets.getInsets(WindowInsets.Type.ime()).bottom
                    view.setPadding(0, 0, 0, imeBottom)
                    insets
                }
            }
        }
        setContentView(layout)
        updateOverlay(OverlayState.Loading)

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                val view = webView
                if (view != null && view.canGoBack()) {
                    view.goBack()
                } else {
                    isEnabled = false
                    onBackPressedDispatcher.onBackPressed()
                    isEnabled = true
                }
            }
        })

        startNode(NodeIpc.START)
    }

    override fun onResume() {
        super.onResume()
        resumed = true
        webView?.onResume()
        send(NodeIpc.DESCRIBE)
    }

    override fun onStart() {
        super.onStart()
        visible = true
        reconnectDelayMs = 250
        sendNodeVisibility()
        bindNode()
    }

    override fun onStop() {
        visible = false
        sendNodeVisibility()
        main.removeCallbacks(reconnect)
        if (webView != null) runCatching { CookieManager.getInstance().flush() }
        super.onStop()
    }

    private fun sendNodeVisibility() {
        send(NodeIpc.VISIBILITY) {
            putString("page", page?.id)
            putBoolean("visible", visible)
        }
    }

    override fun onPause() {
        resumed = false
        webView?.onPause()
        dismissConsent(allowed = false)
        super.onPause()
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
                    if (changed || overlayState is OverlayState.Loading) {
                        disposeWebView()
                        updateOverlay(OverlayState.Setup(host, data.getString("name") ?: "Android"))
                    }
                } else if (changed || (webView == null && failedUrl != address.url)) {
                    openCenter()
                }
            }
            NodeIpc.DISCONNECT -> {
                val targetPage = data.getString("page")
                if (targetPage == null || page?.id == targetPage) detachPage()
            }
            NodeIpc.PACKET -> {
                val current = page ?: return true
                if (data.getString("page") != current.id) return true
                if (hostId != null && current.boundHostId != null && current.boundHostId != hostId) {
                    detachPage()
                    return true
                }
                val payload = data.getString("text") ?: return true
                val seq = data.getLong("frame")
                val envelope = if (seq != 0L) jsonArray(listOf("frame", payload, seq)) else jsonArray(listOf("data", payload))
                if (!post(current, envelope)) closePage()
            }
            NodeIpc.ASK_CONSENT -> askConsent(data)
            NodeIpc.REQUEST_PROJECTION -> {
                val current = page?.takeIf { it.id == data.getString("page") }
                if (resumed && (current != null || data.getString("page") == null)) {
                    launchProjectionRequest()
                } else {
                    runCatching {
                        startService(Intent(this, AndroidNodeService::class.java).setAction(NodeIpc.PROJECTION_DENIED))
                    }
                }
            }
            NodeIpc.BRIDGE_STATUS -> {
                val current = page?.takeIf { it.id == data.getString("page") } ?: return true
                if (hostId != null && current.boundHostId != null && current.boundHostId != hostId) {
                    detachPage()
                    return true
                }
                val payload = data.getString("text")?.let { runCatching { JSONObject(it) }.getOrNull() } ?: return true
                if (!post(current, jsonArray(listOf("native", data.getInt("request"), payload)))) closePage()
            }
            NodeIpc.NATIVE_STATUS -> toast(data.getString("text").orEmpty())
            else -> return false
        }
        return true
    }

    private fun launchProjectionRequest() {
        val manager = getSystemService(MediaProjectionManager::class.java)
        val request = if (Build.VERSION.SDK_INT >= 34) {
            manager.createScreenCaptureIntent(MediaProjectionConfig.createConfigForDefaultDisplay())
        } else {
            manager.createScreenCaptureIntent()
        }
        runCatching { projectionLauncher.launch(request) }.onFailure {
            toast("系统屏幕共享不可用")
            runCatching {
                startService(Intent(this, AndroidNodeService::class.java).setAction(NodeIpc.PROJECTION_DENIED))
            }
        }
    }

    private fun openCenter() {
        val address = center ?: return
        val host = hostId ?: return
        disposeWebView()
        failedUrl = null
        webHostId = host
        webOrigin = address.origin
        updateSystemBars(false)
        updateOverlay(OverlayState.Web)

        val view = WebView(this)
        webView = view
        if (!resumed) view.onPause()
        view.setBackgroundColor(0xFF0D1117.toInt())
        view.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            useWideViewPort = true
            loadWithOverviewMode = true
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            setGeolocationEnabled(false)
        }
        runCatching {
            val cookies = CookieManager.getInstance()
            cookies.setAcceptCookie(true)
            cookies.setAcceptThirdPartyCookies(view, true)
        }

        view.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(
                webView: WebView?,
                callback: ValueCallback<Array<Uri>>?,
                fileChooserParams: FileChooserParams?,
            ): Boolean {
                if (callback == null) return false
                cancelPendingFileChooser()
                filePathCallback = callback
                val intent = WebViewFileHelper.buildFileChooserIntent(
                    fileChooserParams?.acceptTypes,
                    fileChooserParams?.mode ?: FileChooserParams.MODE_OPEN,
                )
                return try {
                    fileChooserLauncher.launch(Intent.createChooser(intent, "选择文件"))
                    true
                } catch (_: Exception) {
                    cancelPendingFileChooser()
                    toast("系统文件选择器不可用")
                    true
                }
            }
        }

        view.setDownloadListener { url, userAgent, contentDisposition, mimetype, _ ->
            if (view !== webView) return@setDownloadListener
            downloads.handleDownload(url, userAgent, contentDisposition, mimetype, view.url, address.origin) { blobUrl, name, mime ->
                val js = "window.__arteamFetchBlobDownload && window.__arteamFetchBlobDownload(" +
                    "${JSONObject.quote(blobUrl)}, ${JSONObject.quote(name)}, ${JSONObject.quote(mime)});"
                view.evaluateJavascript(js, null)
            }
        }

        view.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                if (!request.isForMainFrame) return false
                val destination = CenterAddress.parse(request.url.toString())
                if (destination?.origin == address.origin) return false
                if (request.url.scheme in setOf("https", "http")) {
                    runCatching {
                        startActivity(Intent(Intent.ACTION_VIEW, request.url).addCategory(Intent.CATEGORY_BROWSABLE))
                    }
                }
                return true
            }

            override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
                if (view === webView) closePage()
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                runCatching { CookieManager.getInstance().flush() }
            }

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (view === webView && request.isForMainFrame) {
                    loadFailed("暂时无法打开 Center，请检查网络与地址。")
                }
            }

            override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) {
                val loginForm = response.statusCode == 401 && request.url.path == "/login"
                if (view === webView && request.isForMainFrame && !loginForm) {
                    loadFailed("Center 返回 HTTP ${response.statusCode}，请重试或检查本机设置。")
                }
            }

            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                if (view === webView) loadFailed("网页渲染进程已退出，可以重新打开 Center。")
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
        disposeWebView()
        updateOverlay(OverlayState.Error(center?.origin.orEmpty(), message))
    }

    private fun updateOverlay(next: OverlayState) {
        overlayState = next
        if (next != OverlayState.Web) updateSystemBars(false)
        syncComposeOverlayVisibility()
    }

    private fun updateSystemBars(isLight: Boolean) {
        lightSystemBars = isLight
        applySystemBarAppearance(this, isLight)
    }

    private fun syncComposeOverlayVisibility() {
        val needsSecure = overlayState is OverlayState.Setup || consentPrompt != null
        if (needsSecure) window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        else window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)

        val needsCompose = overlayState != OverlayState.Web || consentPrompt != null
        if (needsCompose) {
            val view = ensureComposeOverlay()
            view.visibility = View.VISIBLE
            view.filterTouchesWhenObscured = consentPrompt != null
            view.bringToFront()
        } else {
            composeOverlay?.let {
                layout.removeView(it)
                composeOverlay = null
            }
        }
    }

    private fun ensureComposeOverlay(): ComposeView {
        composeOverlay?.let { return it }
        return ComposeView(this).apply {
            setViewCompositionStrategy(ViewCompositionStrategy.DisposeOnViewTreeLifecycleDestroyed)
            setContent {
                ArteamTheme {
                    MainOverlayContent(
                        state = overlayState,
                        consent = consentPrompt,
                        onSaveCenter = { payload ->
                            if (!send(NodeIpc.SETTINGS_SAVE_CENTER) { putString("text", payload.toString()) }) {
                                toast("本机节点正在启动，请稍候重试")
                            }
                        },
                        onRetry = ::openCenter,
                        onOpenSettings = { showSettings() },
                        onConsentDecision = { allowed -> dismissConsent(allowed) },
                    )
                }
            }
            layout.addView(this, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
            composeOverlay = this
        }
    }

    private fun showSettings(mode: LoginMode? = null): Boolean {
        dismissConsent(allowed = false)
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
                val boundHost = webHostId
                val boundOrig = webOrigin
                page = Page(id, document, bridge, writer, boundHost, boundOrig)
                val sent = try {
                    send(NodeIpc.CONNECT) {
                        putString("page", id)
                        putBoolean("visible", visible)
                        putParcelable(NodeIpc.LIFETIME, reader)
                        if (boundHost != null) putString("hostId", boundHost)
                        if (boundOrig != null) putString("origin", boundOrig)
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
            "downloadStart" -> {
                val id = event.opt(2) as? String ?: return
                downloads.startBlob(id, event.opt(3) as? String, event.opt(4) as? String)
            }
            "downloadChunk" -> {
                val id = event.opt(2) as? String ?: return
                val chunk = event.opt(3) as? String ?: return
                downloads.appendBlobChunk(id, chunk)
            }
            "downloadEnd" -> {
                val id = event.opt(2) as? String ?: return
                downloads.finishBlob(id)
            }
            "downloadAbort" -> {
                val id = event.opt(2) as? String ?: return
                downloads.abortBlob(id)
            }
            "systemBars" -> {
                val isLight = event.opt(2) as? Boolean ?: return
                if (overlayState == OverlayState.Web) updateSystemBars(isLight)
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
        dismissConsent(allowed = false)
        return current
    }

    private fun askConsent(data: Bundle) {
        val current = page?.takeIf { it.id == data.getString("page") } ?: return
        val id = data.getString("consent") ?: return
        if (!resumed || consentPrompt != null) {
            send(NodeIpc.CONFIRM) {
                putString("page", current.id)
                putString("consent", id)
                putBoolean("allowed", false)
            }
            return
        }
        val holder = if (data.getString("holder") == "ai") "AI 控制" else "人工接管"
        val workspace = data.getString("workspace")
        val seconds = (data.getLong("ttl") + 999) / 1_000
        consentPrompt = ConsentPrompt(current, id, center?.origin.orEmpty(), holder, seconds, workspace)
        main.removeCallbacks(expireConsent)
        main.postDelayed(expireConsent, 30_000)
        syncComposeOverlayVisibility()
    }

    private fun dismissConsent(allowed: Boolean) {
        val prompt = consentPrompt ?: return
        consentPrompt = null
        main.removeCallbacks(expireConsent)
        syncComposeOverlayVisibility()
        if (page === prompt.page) {
            send(NodeIpc.CONFIRM) {
                putString("page", prompt.page.id)
                putString("consent", prompt.consentId)
                putBoolean("allowed", allowed && resumed)
            }
        }
    }

    private fun cancelPendingFileChooser() {
        val callback = filePathCallback ?: return
        filePathCallback = null
        callback.onReceiveValue(null)
    }

    private fun startNode(action: String) {
        val intent = Intent(this, AndroidNodeService::class.java).setAction(action)
        runCatching { startForegroundService(intent) }.onFailure { toast("无法启动本机节点") }
    }

    private fun bindNode() {
        if (closing || !visible || connection != null) return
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
        runCatching { unbindService(binding) }
        if (!closing && visible) {
            main.postDelayed(reconnect, reconnectDelayMs)
            reconnectDelayMs = (reconnectDelayMs * 2).coerceAtMost(4_000)
        }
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

    private fun toast(text: String) {
        if (text.isNotBlank()) Toast.makeText(this, text, Toast.LENGTH_LONG).show()
    }

    private fun disposeWebView() {
        cancelPendingFileChooser()
        closePage()
        webHostId = null
        webOrigin = null
        val view = webView ?: return
        webView = null
        layout.removeView(view)
        view.destroy()
    }

    override fun onDestroy() {
        closing = true
        main.removeCallbacks(reconnect)
        main.removeCallbacks(expireConsent)
        dismissConsent(allowed = false)
        disposeWebView()
        downloads.close()
        connection?.let(::dropBinding)
        super.onDestroy()
    }

    @Composable
    private fun MainOverlayContent(
        state: OverlayState,
        consent: ConsentPrompt?,
        onSaveCenter: (JSONObject) -> Unit,
        onRetry: () -> Unit,
        onOpenSettings: () -> Unit,
        onConsentDecision: (Boolean) -> Unit,
    ) {
        when (state) {
            OverlayState.Web -> Unit
            OverlayState.Loading -> {
                Surface(
                    modifier = Modifier.fillMaxSize(),
                    color = MaterialTheme.colorScheme.background,
                ) {
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .systemBarsPadding(),
                        contentAlignment = Alignment.Center,
                    ) {
                        Column(horizontalAlignment = Alignment.CenterHorizontally) {
                            CircularProgressIndicator(strokeWidth = 3.dp)
                            Spacer(Modifier.height(14.dp))
                            Text(
                                text = "正在启动 Arteam…",
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                }
            }
            is OverlayState.Setup -> {
                var url by remember(state.hostId) { mutableStateOf(RECOMMENDED_CENTER) }
                var deviceName by remember(state.hostId) { mutableStateOf(state.deviceName) }
                var deviceId by remember(state.hostId) { mutableStateOf(state.hostId.orEmpty()) }
                var token by remember(state.hostId) { mutableStateOf("") }

                Surface(
                    modifier = Modifier.fillMaxSize(),
                    color = MaterialTheme.colorScheme.background,
                ) {
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .systemBarsPadding()
                            .verticalScroll(rememberScrollState())
                            .padding(horizontal = 20.dp, vertical = 24.dp),
                        contentAlignment = Alignment.TopCenter,
                    ) {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .widthIn(max = 560.dp),
                        ) {
                            Text(
                                text = "Arteam",
                                style = MaterialTheme.typography.headlineLarge,
                                fontWeight = FontWeight.Bold,
                                color = MaterialTheme.colorScheme.onSurface,
                            )
                            Spacer(Modifier.height(6.dp))
                            Text(
                                text = "首次连接 Center 后，以后每次打开应用都会自动直达 Arteam 工作台。",
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                            Spacer(Modifier.height(20.dp))
                            SectionCard(
                                title = "连接你的 Center",
                                subtitle = "配置会自动持久化保存到本机",
                                icon = Icons.Rounded.Hub,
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
                                Spacer(Modifier.height(16.dp))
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
                                    enabled = state.hostId != null,
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .height(48.dp),
                                ) {
                                    Text("保存并打开 Center")
                                }
                                Spacer(Modifier.height(8.dp))
                                OutlinedButton(
                                    onClick = onOpenSettings,
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .height(48.dp),
                                ) {
                                    Icon(Icons.Rounded.Settings, contentDescription = null, modifier = Modifier.size(18.dp))
                                    Spacer(Modifier.size(8.dp))
                                    Text("打开本机设置")
                                }
                            }
                        }
                    }
                }
            }
            is OverlayState.Error -> {
                Surface(
                    modifier = Modifier.fillMaxSize(),
                    color = MaterialTheme.colorScheme.background,
                ) {
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .systemBarsPadding()
                            .padding(24.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        SectionCard(
                            title = "无法打开 Center",
                            subtitle = state.origin.ifBlank { null },
                            icon = Icons.Rounded.CloudOff,
                            modifier = Modifier.widthIn(max = 520.dp),
                        ) {
                            Text(
                                text = state.message,
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                            Spacer(Modifier.height(18.dp))
                            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                                Button(
                                    onClick = onRetry,
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .height(48.dp),
                                ) {
                                    Icon(Icons.Rounded.Refresh, contentDescription = null, modifier = Modifier.size(18.dp))
                                    Spacer(Modifier.size(8.dp))
                                    Text("重试")
                                }
                                OutlinedButton(
                                    onClick = onOpenSettings,
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .height(48.dp),
                                ) {
                                    Icon(Icons.Rounded.Settings, contentDescription = null, modifier = Modifier.size(18.dp))
                                    Spacer(Modifier.size(8.dp))
                                    Text("打开本机设置")
                                }
                            }
                        }
                    }
                }
            }
        }

        if (consent != null) {
            AlertDialog(
                onDismissRequest = { onConsentDecision(false) },
                properties = DialogProperties(dismissOnBackPress = true, dismissOnClickOutside = false),
                icon = { Icon(Icons.Rounded.Security, contentDescription = null, tint = MaterialTheme.colorScheme.primary) },
                title = { Text("允许控制 Android 屏幕？") },
                text = {
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        if (consent.origin.isNotBlank()) {
                            Text(consent.origin, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                        Text("${consent.holderLabel} · ${consent.seconds} 秒", style = MaterialTheme.typography.bodyMedium)
                        if (!consent.workspace.isNullOrBlank()) {
                            Text("工作区：${consent.workspace}", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                },
                confirmButton = {
                    Button(onClick = { onConsentDecision(true) }) {
                        Text("允许")
                    }
                },
                dismissButton = {
                    TextButton(onClick = { onConsentDecision(false) }) {
                        Text("拒绝")
                    }
                },
            )
        }
    }
}
