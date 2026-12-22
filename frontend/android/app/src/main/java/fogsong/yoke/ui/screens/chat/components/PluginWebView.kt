package fogsong.yoke.ui.screens.chat.components

import android.annotation.SuppressLint
import android.content.Context
import android.net.Uri
import android.view.View
import android.webkit.CookieManager
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebMessage
import android.webkit.WebMessagePort
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.viewinterop.AndroidView
import fogsong.yoke.core.UiText
import fogsong.yoke.data.model.PluginWidgetState
import fogsong.yoke.ui.theme.LocalBloomColors
import java.io.ByteArrayInputStream
import java.util.Locale
import java.util.UUID
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONObject

private data class WebRequest(
    val id: Long,
    val action: String? = null,
    val value: Any? = null,
    val chat: String? = null,
    val confirm: String? = null,
)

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

@SuppressLint("SetJavaScriptEnabled")
@Suppress("DEPRECATION")
private fun localWebView(
    context: Context,
    channel: WebChannel,
    receive: (String) -> Unit,
    unavailable: () -> Unit,
): WebView =
    WebView(context).apply {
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
                unavailable()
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
) {
    LaunchedEffect(workspaceId, widget.id, widget.hash, online, assets) {
        if (online && assets == null) {
            send(JSONObject().put("type", "plugin_web_app").put("workspaceId", workspaceId)
                .put("hash", widget.hash).put("widgetId", widget.id))
        }
    }
    if (!online || assets == null) {
        Text(if (online) UiText.plugin_loading else UiText.plugin_unavailable)
        return
    }
    val channel = remember(widget.id) { WebChannel() }
    var unavailable by remember(widget.id) { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val currentWidget by rememberUpdatedState(widget)
    val sendRequest by rememberUpdatedState(send)
    val giveToChat by rememberUpdatedState(sendChat)
    val colors = LocalBloomColors.current
    fun css(color: Color) = String.format(Locale.ROOT, "#%06x", color.toArgb() and 0xffffff)
    val theme by rememberUpdatedState(
        JSONObject().put("mode", if (colors.isDark) "dark" else "light").put("tokens",
            JSONObject().put("background", css(colors.bg)).put("surface", css(colors.pane))
                .put("text", css(colors.ink)).put("muted", css(colors.mute)).put("accent", css(colors.accent))
                .put("border", css(colors.rule)).put("danger", css(colors.error)))
    )
    var confirmation by remember(widget.id) { mutableStateOf<WebRequest?>(null) }
    var pending by remember(widget.id) { mutableStateOf<Pair<Long, String>?>(null) }
    val receipts = remember(widget.id) { mutableMapOf<String, String>() }
    fun reply(id: Long, error: String? = null, value: Any? = null) =
        channel.send(JSONObject().put("type", "reply").put("id", id).put("error", error).put("value", value ?: JSONObject.NULL))
    fun patch(current: PluginWidgetState) = JSONObject().put("revision", current.revision)
        .put("data", current.webApp?.opt("data") ?: JSONObject.NULL).put("actionId", current.lastActionId)

    fun perform(request: WebRequest, confirmed: Boolean) {
        if (request.chat != null) {
            scope.launch {
                val delivered = giveToChat?.invoke(request.chat, confirmed) == true
                reply(request.id, if (delivered) null else UiText.plugin_unavailable)
            }
            return
        }
        val current = currentWidget
        val key = "${current.revision}:${request.action}:${request.value}"
        if (receipts.size >= 32 && key !in receipts) receipts.clear()
        val id = receipts.getOrPut(key) { UUID.randomUUID().toString() }
        val sent = sendRequest(JSONObject().put("type", "widget_action").put("workspaceId", workspaceId)
            .put("widgetId", current.id).put("revision", current.revision).put("actionId", id)
            .put("nodeId", request.action).put("value", request.value)
            .put("confirmed", if (confirmed) true else null))
        if (!sent) {
            reply(request.id, UiText.plugin_unavailable)
            return
        }
        val waiting = request.id to id
        pending = waiting
        scope.launch {
            delay(65_000)
            if (pending == waiting) {
                pending = null
                reply(request.id, UiText.plugin_unavailable)
            }
        }
    }

    fun receive(data: String) {
        val frame = runCatching { JSONObject(data) }.getOrNull() ?: return
        if (frame.optString("type") == "ready") {
            if (channel.ready) return
            channel.ready = true
            channel.send(JSONObject().put("bundle", assets).put("theme", theme).put("patch", patch(currentWidget)))
            return
        }
        val id = frame.optLong("id").takeIf { it > 0 } ?: return
        val args = frame.optJSONArray("args")?.takeIf { it.length() == 2 } ?: return
        if (confirmation != null || pending != null) {
            reply(id, UiText.plugin_unavailable)
            return
        }
        val request = when (frame.optString("method")) {
            "call" -> {
                val actionId = args.opt(0) as? String ?: return
                val declared = currentWidget.webApp?.optJSONArray("actions") ?: return
                val action = (0 until declared.length()).asSequence().mapNotNull(declared::optJSONObject)
                    .firstOrNull { it.optString("id") == actionId }
                if (action == null) {
                    reply(id, UiText.plugin_unavailable)
                    return
                }
                WebRequest(id, action = actionId, value = args.opt(1),
                    confirm = action.optString("confirm").takeIf { it.isNotBlank() })
            }
            "sendChat" -> {
                if (giveToChat == null) {
                    reply(id, UiText.plugin_unavailable)
                    return
                }
                val text = (args.opt(0) as? String)?.trim()?.takeIf { it.isNotEmpty() && it.length <= 8000 } ?: return
                WebRequest(id, chat = text, confirm = text.takeIf { args.optJSONObject(1)?.optBoolean("send") == true })
            }
            else -> return
        }
        if (request.confirm != null) confirmation = request
        else perform(request, false)
    }

    DisposableEffect(channel) { onDispose { channel.close() } }
    LaunchedEffect(widget.revision) {
        if (channel.ready) channel.send(JSONObject().put("type", "patch").put("value", patch(widget)))
    }
    LaunchedEffect(actionReply) {
        pending?.takeIf { it.second == actionReply?.optString("actionId") }?.let {
            pending = null
            if (actionReply?.optString("type") == "widget_action_reply") reply(it.first, value = actionReply.opt("value"))
            else reply(it.first, actionReply?.optString("message") ?: UiText.plugin_unavailable)
        }
    }
    LaunchedEffect(colors) {
        if (channel.ready) channel.send(JSONObject().put("type", "theme").put("value", theme))
    }

    if (unavailable) Text(UiText.plugin_unavailable)
    else AndroidView(
        factory = { localWebView(it, channel, ::receive) { unavailable = true } },
        modifier = modifier,
        onRelease = { channel.close(); it.destroy() },
        update = {},
    )
    confirmation?.let { request ->
        val cancel = {
            confirmation = null
            reply(request.id, UiText.plugin_cancel)
        }
        AlertDialog(
            onDismissRequest = cancel,
            title = { Text(request.action ?: UiText.plugin_chat) },
            text = { Text(request.confirm.orEmpty()) },
            confirmButton = { TextButton(onClick = { confirmation = null; perform(request, true) }) { Text(UiText.plugin_confirm) } },
            dismissButton = { TextButton(onClick = cancel) { Text(UiText.plugin_cancel) } },
        )
    }
}
