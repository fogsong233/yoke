package fogsong.yoke.ui.screens.chat.components

import android.annotation.SuppressLint
import android.content.Context
import android.net.Uri
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebMessage
import android.webkit.WebMessagePort
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import fogsong.yoke.core.UiText
import fogsong.yoke.data.model.PluginWidgetState
import fogsong.yoke.ui.screens.stage.LocalStageTouchCoordinator
import fogsong.yoke.ui.theme.BloomColors
import fogsong.yoke.ui.theme.BloomShape
import fogsong.yoke.ui.theme.LocalBloomColors
import java.io.ByteArrayInputStream
import java.util.Locale
import java.util.UUID
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.launch
import org.json.JSONObject

private const val MAX_CONCURRENT_RPC = 16

private data class WebRequest(
    val id: Long,
    val method: String,
    val action: String? = null,
    val value: Any? = null,
    val fetchUrl: String? = null,
    val fetchInit: JSONObject? = null,
    val chat: String? = null,
    val confirm: String? = null,
)

private data class PendingWebRpc(
    val rpcId: Long,
    val timeoutJob: Job,
)

internal fun formatCssHex(color: Color): String =
    String.format(Locale.ROOT, "#%06x", color.toArgb() and 0xffffff)

internal fun buildWebAppThemeJson(colors: BloomColors): JSONObject =
    JSONObject()
        .put("mode", if (colors.isDark) "dark" else "light")
        .put(
            "tokens",
            JSONObject()
                .put("background", formatCssHex(colors.bg))
                .put("surface", formatCssHex(colors.pane))
                .put("surface2", formatCssHex(colors.soft))
                .put("text", formatCssHex(colors.ink))
                .put("secondary", formatCssHex(colors.dim))
                .put("muted", formatCssHex(colors.mute))
                .put("border", formatCssHex(colors.rule))
                .put("accent", formatCssHex(colors.accent))
                .put("ok", formatCssHex(colors.ok))
                .put("danger", formatCssHex(colors.error))
                .put("warn", formatCssHex(colors.warning)),
        )

internal fun buildPluginFetchFrame(
    workspaceId: String,
    widgetId: String,
    hash: String,
    requestId: String,
    url: String,
    init: JSONObject?,
): JSONObject {
    val frame = JSONObject()
        .put("type", "plugin_fetch")
        .put("workspaceId", workspaceId)
        .put("widgetId", widgetId)
        .put("hash", hash)
        .put("requestId", requestId)
        .put("url", url)
    init?.optString("method")?.takeIf { it.isNotBlank() }?.let { frame.put("method", it) }
    init?.optJSONObject("headers")?.let { frame.put("headers", it) }
    if (init != null && !init.isNull("body")) {
        (init.opt("body") as? String)?.let { frame.put("body", it) }
    }
    return frame
}

private class WebChannel {
    private var port: WebMessagePort? = null
    var ready = false

    fun connect(view: WebView, receive: (String) -> Unit) {
        if (port != null) return
        val ports = view.createWebMessageChannel()
        port = ports[0].apply {
            setWebMessageCallback(object : WebMessagePort.WebMessageCallback() {
                override fun onMessage(port: WebMessagePort, message: WebMessage?) {
                    val data = message?.data ?: return
                    if (data.length <= 140_000) receive(data)
                }
            })
        }
        view.postWebMessage(WebMessage("yoke-web-app", arrayOf(ports[1])), Uri.EMPTY)
    }

    fun send(packet: JSONObject) {
        runCatching { port?.postMessage(WebMessage(packet.toString())) }
    }

    fun close() {
        ready = false
        runCatching { port?.close() }
        port = null
    }
}

/**
 * Isolated WebView subclass that keeps parent horizontal pager / drawer edge swipes responsive:
 * - Never blocks parent intercept unconditionally on ACTION_DOWN.
 * - Vertical drags claim parent intercept so in-page vertical scrolling stays 100% smooth.
 * - Horizontal drags ONLY claim parent intercept when outside the 40 dp edge guard AND the
 *   loaded web page can actually scroll horizontally in that direction.
 */
private class PluginSandboxWebView(context: Context) : WebView(context) {
    private val edgeGuardPx = (40f * resources.displayMetrics.density)
    private val slopPx = android.view.ViewConfiguration.get(context).scaledTouchSlop.toFloat()
    private var downX = 0f
    private var downY = 0f
    private var axisDecided = false

    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(event: MotionEvent): Boolean {
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                downX = event.x
                downY = event.y
                axisDecided = false
                parent?.requestDisallowInterceptTouchEvent(false)
            }
            MotionEvent.ACTION_MOVE -> {
                if (!axisDecided) {
                    val dx = event.x - downX
                    val dy = event.y - downY
                    if (kotlin.math.abs(dy) >= slopPx || kotlin.math.abs(dx) >= slopPx) {
                        axisDecided = true
                        val inEdge = downX <= edgeGuardPx || (width > 0 && downX >= width - edgeGuardPx)
                        val vertical = kotlin.math.abs(dy) >= kotlin.math.abs(dx)
                        val canScrollX = !inEdge && dx != 0f && canScrollHorizontally(if (dx > 0f) -1 else 1)
                        parent?.requestDisallowInterceptTouchEvent(vertical || canScrollX)
                    }
                }
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                axisDecided = false
                parent?.requestDisallowInterceptTouchEvent(false)
            }
        }
        return super.onTouchEvent(event)
    }
}

@SuppressLint("SetJavaScriptEnabled")
@Suppress("DEPRECATION")
private fun localWebView(
    context: Context,
    backgroundColor: Int,
    channel: WebChannel,
    receive: (String) -> Unit,
    onCrashed: () -> Unit,
): WebView =
    PluginSandboxWebView(context).apply {
        layoutParams = ViewGroup.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT,
        )
        setBackgroundColor(backgroundColor)
        isVerticalScrollBarEnabled = true
        isHorizontalScrollBarEnabled = false
        overScrollMode = View.OVER_SCROLL_NEVER
        importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
        settings.apply {
            javaScriptEnabled = true
            javaScriptCanOpenWindowsAutomatically = false
            setSupportMultipleWindows(false)
            allowFileAccess = false
            allowContentAccess = false
            allowFileAccessFromFileURLs = false
            allowUniversalAccessFromFileURLs = false
            domStorageEnabled = false
            databaseEnabled = false
            blockNetworkLoads = true
            blockNetworkImage = true
            useWideViewPort = true
            loadWithOverviewMode = false
            setSupportZoom(false)
            builtInZoomControls = false
            displayZoomControls = false
            textZoom = 100
        }
        val cookies = CookieManager.getInstance()
        cookies.setAcceptCookie(false)
        cookies.setAcceptThirdPartyCookies(this, false)
        webViewClient = object : WebViewClient() {
            // The document and its approved scripts are supplied in memory.
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                if (request.url.scheme == "data" || request.url.toString() == "about:blank") return null
                return WebResourceResponse(
                    "text/plain", "UTF-8", 403, "Forbidden", emptyMap(),
                    ByteArrayInputStream(ByteArray(0)),
                )
            }

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true
            override fun shouldOverrideUrlLoading(view: WebView, url: String) = true

            override fun onPageFinished(view: WebView, url: String) {
                if (url == "about:blank") channel.connect(view, receive)
            }

            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                channel.close()
                onCrashed()
                return true
            }
        }
        val html = context.assets.open("yoke-plugin/index.html").bufferedReader().use { it.readText() }
        val runtime = context.assets.open("yoke-plugin/runtime.js").bufferedReader().use { it.readText() }
        val document = html.replace("YOKE_NONCE", UUID.randomUUID().toString())
            .replace("/* YOKE_RUNTIME */", runtime)
        loadDataWithBaseURL(null, document, "text/html", "UTF-8", null)
    }

@Composable
internal fun PluginWebView(
    widget: PluginWidgetState,
    workspaceId: String,
    assets: JSONObject?,
    actionReply: JSONObject?,
    online: Boolean,
    send: (JSONObject) -> Boolean,
    sendChat: (suspend (String, Boolean) -> Boolean)?,
    modifier: Modifier = Modifier,
    pluginReplies: Flow<JSONObject> = emptyFlow(),
    reloadSignal: Int = 0,
    isActiveTab: Boolean = true,
    onRetryState: (() -> Unit)? = null,
) {
    var localReload by remember(widget.id, widget.hash) { mutableIntStateOf(0) }
    val instanceKey = reloadSignal + localReload
    val colors = LocalBloomColors.current
    val touchCoordinator = LocalStageTouchCoordinator.current
    val coordinatorKey = remember(workspaceId, widget.id, widget.hash, instanceKey) {
        "webview:$workspaceId:${widget.id}:${widget.hash}:$instanceKey"
    }
    var mountedWebView by remember(coordinatorKey) { mutableStateOf<WebView?>(null) }
    DisposableEffect(touchCoordinator, coordinatorKey, mountedWebView, isActiveTab) {
        val view = mountedWebView
        if (touchCoordinator != null && view != null && isActiveTab) {
            touchCoordinator.register(coordinatorKey, view)
        }
        onDispose {
            touchCoordinator?.unregister(coordinatorKey, view)
        }
    }
    val surfaceArgb = colors.pane.toArgb()

    LaunchedEffect(workspaceId, widget.id, widget.hash, online, assets, instanceKey) {
        if (online && assets == null) {
            send(
                JSONObject()
                    .put("type", "plugin_web_app")
                    .put("workspaceId", workspaceId)
                    .put("hash", widget.hash)
                    .put("widgetId", widget.id),
            )
        }
    }

    if (assets == null) {
        PluginStatePlaceholder(
            loading = online,
            message = if (online) UiText.plugin_loading else UiText.plugin_unavailable,
            onRetry = if (!online) {
                {
                    onRetryState?.invoke() ?: send(
                        JSONObject()
                            .put("type", "plugin_web_app")
                            .put("workspaceId", workspaceId)
                            .put("hash", widget.hash)
                            .put("widgetId", widget.id),
                    )
                }
            } else null,
            modifier = modifier.fillMaxSize().background(colors.pane),
        )
        return
    }

    val channel = remember(widget.id, widget.hash, instanceKey) { WebChannel() }
    var crashed by remember(widget.id, widget.hash, instanceKey) { mutableStateOf(false) }
    var runtimeError by remember(widget.id, widget.hash, instanceKey) { mutableStateOf<String?>(null) }
    var isReady by remember(widget.id, widget.hash, instanceKey) { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val currentWidget by rememberUpdatedState(widget)
    val sendRequest by rememberUpdatedState(send)
    val giveToChat by rememberUpdatedState(sendChat)
    val theme by rememberUpdatedState(buildWebAppThemeJson(colors))
    val confirmQueue = remember(widget.id, widget.hash, instanceKey) { mutableStateListOf<WebRequest>() }
    val pendingActions = remember(widget.id, widget.hash, instanceKey) { mutableMapOf<String, PendingWebRpc>() }
    val pendingFetches = remember(widget.id, widget.hash, instanceKey) { mutableMapOf<String, PendingWebRpc>() }
    val receipts = remember(widget.id, widget.hash, instanceKey) { mutableMapOf<String, String>() }

    fun reply(id: Long, error: String? = null, value: Any? = null) {
        channel.send(
            JSONObject()
                .put("type", "reply")
                .put("id", id)
                .put("error", error)
                .put("value", value ?: JSONObject.NULL),
        )
    }

    fun clearAllPending() {
        pendingActions.values.forEach { it.timeoutJob.cancel() }
        pendingActions.clear()
        pendingFetches.values.forEach { it.timeoutJob.cancel() }
        pendingFetches.clear()
    }

    fun patch(current: PluginWidgetState) = JSONObject()
        .put("revision", current.revision)
        .put("data", current.webApp?.opt("data") ?: JSONObject.NULL)
        .put("actionId", current.lastActionId)

    fun handleReplyFrame(frame: JSONObject) {
        if (frame.optString("workspaceId") != workspaceId) return
        when (frame.optString("type")) {
            "widget_action_reply", "widget_action_error" -> {
                val actionId = frame.optString("actionId")
                val waiting = pendingActions.remove(actionId) ?: return
                waiting.timeoutJob.cancel()
                if (frame.optString("type") == "widget_action_reply") {
                    reply(waiting.rpcId, value = frame.opt("value"))
                } else {
                    reply(waiting.rpcId, frame.optString("message").ifBlank { UiText.plugin_unavailable })
                }
            }
            "plugin_fetch_reply", "plugin_fetch_error" -> {
                val requestId = frame.optString("requestId")
                val waiting = pendingFetches.remove(requestId) ?: return
                waiting.timeoutJob.cancel()
                if (frame.optString("type") == "plugin_fetch_reply") {
                    reply(waiting.rpcId, value = frame.optJSONObject("response") ?: JSONObject())
                } else {
                    reply(waiting.rpcId, frame.optString("message").ifBlank { UiText.plugin_unavailable })
                }
            }
        }
    }

    fun perform(request: WebRequest, confirmed: Boolean) {
        if (request.method == "sendChat" && request.chat != null) {
            scope.launch {
                val delivered = giveToChat?.invoke(request.chat, confirmed) == true
                reply(request.id, if (delivered) null else UiText.plugin_unavailable)
            }
            return
        }
        if (pendingActions.size + pendingFetches.size >= MAX_CONCURRENT_RPC) {
            reply(request.id, "Too many concurrent requests")
            return
        }
        val current = currentWidget
        if (request.method == "fetch" && request.fetchUrl != null) {
            val origins = current.webApp?.optJSONArray("allowOrigins")
            if (origins == null || origins.length() == 0) {
                reply(request.id, "External network access is not enabled for this web app")
                return
            }
            val requestId = UUID.randomUUID().toString()
            val frame = buildPluginFetchFrame(
                workspaceId = workspaceId,
                widgetId = current.id,
                hash = current.hash,
                requestId = requestId,
                url = request.fetchUrl,
                init = request.fetchInit,
            )
            if (!sendRequest(frame)) {
                reply(request.id, UiText.plugin_unavailable)
                return
            }
            val timeoutJob = scope.launch {
                delay(20_000)
                if (pendingFetches.remove(requestId) != null) {
                    reply(request.id, "Network request timed out")
                }
            }
            pendingFetches[requestId] = PendingWebRpc(request.id, timeoutJob)
            return
        }

        val actionName = request.action ?: return
        val key = "${current.revision}:$actionName:${request.value}"
        if (receipts.size >= 64 && key !in receipts) receipts.clear()
        var actionId = receipts[key]
        if (actionId == null || actionId in pendingActions) {
            actionId = UUID.randomUUID().toString()
            receipts[key] = actionId
        }
        val sent = sendRequest(
            JSONObject()
                .put("type", "widget_action")
                .put("workspaceId", workspaceId)
                .put("widgetId", current.id)
                .put("revision", current.revision)
                .put("actionId", actionId)
                .put("nodeId", actionName)
                .put("value", request.value)
                .put("confirmed", if (confirmed) true else null),
        )
        if (!sent) {
            reply(request.id, UiText.plugin_unavailable)
            return
        }
        val timeoutJob = scope.launch {
            delay(65_000)
            if (pendingActions.remove(actionId) != null) {
                reply(request.id, UiText.plugin_unavailable)
            }
        }
        pendingActions[actionId] = PendingWebRpc(request.id, timeoutJob)
    }

    fun receive(data: String) {
        val frame = runCatching { JSONObject(data) }.getOrNull() ?: return
        when (frame.optString("type")) {
            "ready" -> {
                if (channel.ready) return
                channel.ready = true
                isReady = true
                channel.send(
                    JSONObject()
                        .put("bundle", assets)
                        .put("theme", theme)
                        .put("patch", patch(currentWidget)),
                )
                return
            }
            "runtime_error" -> {
                val msg = frame.optString("message").trim().take(300)
                runtimeError = msg.ifBlank { "Web app script error" }
                return
            }
            "reload" -> {
                clearAllPending()
                localReload += 1
                return
            }
        }
        val id = frame.optLong("id").takeIf { it > 0 } ?: return
        val args = frame.optJSONArray("args")?.takeIf { it.length() == 2 } ?: return
        val method = frame.optString("method")
        val request = when (method) {
            "call" -> {
                val actionId = args.opt(0) as? String ?: return
                val declared = currentWidget.webApp?.optJSONArray("actions") ?: return
                val action = (0 until declared.length())
                    .asSequence()
                    .mapNotNull(declared::optJSONObject)
                    .firstOrNull { it.optString("id") == actionId }
                if (action == null) {
                    reply(id, "Unknown web app action")
                    return
                }
                WebRequest(
                    id = id,
                    method = method,
                    action = actionId,
                    value = args.opt(1),
                    confirm = action.optString("confirm").takeIf { it.isNotBlank() },
                )
            }
            "fetch" -> {
                val url = (args.opt(0) as? String)?.trim()?.takeIf { it.isNotEmpty() && it.length <= 4096 }
                if (url == null) {
                    reply(id, "Invalid fetch URL")
                    return
                }
                val init = args.optJSONObject(1)
                WebRequest(id = id, method = method, fetchUrl = url, fetchInit = init)
            }
            "sendChat" -> {
                if (giveToChat == null) {
                    reply(id, "Chat is unavailable")
                    return
                }
                val text = (args.opt(0) as? String)?.trim()?.takeIf { it.isNotEmpty() && it.length <= 8000 } ?: return
                WebRequest(
                    id = id,
                    method = method,
                    chat = text,
                    confirm = text.takeIf { args.optJSONObject(1)?.optBoolean("send") == true },
                )
            }
            else -> return
        }
        if (request.confirm != null) {
            confirmQueue.add(request)
        } else {
            perform(request, false)
        }
    }

    DisposableEffect(channel) {
        onDispose {
            clearAllPending()
            channel.close()
        }
    }
    LaunchedEffect(widget.revision, widget.lastActionId) {
        if (channel.ready) {
            channel.send(JSONObject().put("type", "patch").put("value", patch(widget)))
        }
    }
    LaunchedEffect(pluginReplies, instanceKey) {
        pluginReplies.collect { frame -> handleReplyFrame(frame) }
    }
    LaunchedEffect(actionReply) {
        if (actionReply != null) handleReplyFrame(actionReply)
    }
    LaunchedEffect(colors) {
        if (channel.ready) {
            channel.send(JSONObject().put("type", "theme").put("value", theme))
        }
    }

    if (crashed) {
        PluginStatePlaceholder(
            loading = false,
            message = UiText.plugin_render_crashed,
            onRetry = {
                crashed = false
                localReload += 1
            },
            modifier = modifier.fillMaxSize().background(colors.pane),
        )
        return
    }

    Column(modifier = modifier.fillMaxSize().background(colors.pane)) {
        runtimeError?.let { errorText ->
            Surface(
                color = colors.error.copy(alpha = 0.12f),
                border = BorderStroke(1.dp, colors.error.copy(alpha = 0.45f)),
                shape = BloomShape(10.dp),
                modifier = Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 6.dp),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 7.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(
                        text = errorText,
                        color = colors.ink,
                        style = MaterialTheme.typography.bodySmall,
                        modifier = Modifier.weight(1f),
                    )
                    PluginButton(UiText.plugin_reload) {
                        runtimeError = null
                        localReload += 1
                    }
                    PluginButton(UiText.plugin_dismiss) {
                        runtimeError = null
                    }
                }
            }
        }
        Box(modifier = Modifier.weight(1f).fillMaxWidth().background(colors.pane)) {
            key(instanceKey) {
                AndroidView(
                    factory = { ctx ->
                        localWebView(ctx, surfaceArgb, channel, ::receive) {
                            crashed = true
                        }.also { mountedWebView = it }
                    },
                    modifier = Modifier.fillMaxSize(),
                    onRelease = {
                        if (mountedWebView === it) mountedWebView = null
                        touchCoordinator?.unregister(coordinatorKey, it)
                        clearAllPending()
                        channel.close()
                        it.destroy()
                    },
                    update = { webView ->
                        if (mountedWebView !== webView) mountedWebView = webView
                        webView.setBackgroundColor(surfaceArgb)
                    },
                )
            }
            if (!isReady) {
                PluginStatePlaceholder(
                    loading = true,
                    message = UiText.plugin_loading,
                    modifier = Modifier.fillMaxSize().background(colors.pane),
                )
            }
        }
    }

    confirmQueue.firstOrNull()?.let { request ->
        val cancel = {
            confirmQueue.remove(request)
            reply(request.id, UiText.plugin_cancel)
        }
        AlertDialog(
            onDismissRequest = cancel,
            containerColor = colors.pane,
            title = { Text(request.action ?: UiText.plugin_chat, color = colors.ink) },
            text = { Text(request.confirm.orEmpty(), color = colors.dim) },
            confirmButton = {
                TextButton(onClick = {
                    confirmQueue.remove(request)
                    perform(request, true)
                }) { Text(UiText.plugin_confirm) }
            },
            dismissButton = { TextButton(onClick = cancel) { Text(UiText.plugin_cancel) } },
        )
    }
}
