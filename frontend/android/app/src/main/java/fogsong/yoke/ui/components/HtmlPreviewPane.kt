package fogsong.yoke.ui.components

import android.annotation.SuppressLint
import android.content.Context
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import fogsong.yoke.core.UiText
import fogsong.yoke.data.download.DownloadFileHelper
import fogsong.yoke.logic.markdown.FileRefMatcher
import fogsong.yoke.logic.markdown.ParsedFileRef
import fogsong.yoke.ui.screens.stage.LocalStageTouchCoordinator
import fogsong.yoke.ui.theme.BloomShape
import fogsong.yoke.ui.theme.LocalBloomColors
import java.io.ByteArrayInputStream
import java.net.URI
import java.util.Locale
import java.util.UUID
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.abs
import kotlinx.coroutines.runBlocking

internal const val MAX_HTML_PREVIEW_BYTES = 10 * 1024 * 1024
internal const val MAX_HTML_PREVIEW_ASSET_BYTES = 8 * 1024 * 1024
internal const val MAX_HTML_PREVIEW_TOTAL_BYTES = 16L * 1024L * 1024L
internal const val MAX_HTML_PREVIEW_ASSETS = 48
internal const val HTML_PREVIEW_HOST = "preview.invalid"
internal const val HTML_PREVIEW_ORIGIN = "https://$HTML_PREVIEW_HOST/"
internal const val HTML_PREVIEW_CSP =
    "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; " +
        "img-src 'self' data: blob:; font-src 'self' data: blob:; media-src 'self' data: blob:; " +
        "connect-src 'none'; form-action 'none'; base-uri 'none';"

private val HEAD_OPEN_REGEX = Regex("""<head(?:\s[^>]*)?>""", RegexOption.IGNORE_CASE)
private val DOCTYPE_PREFIX_REGEX = Regex("""^\uFEFF?\s*<!doctype[^>]*>\s*""", RegexOption.IGNORE_CASE)
private val WINDOWS_DRIVE_PREFIX = Regex("""^([A-Za-z]):/(.*)$""")
private val LINE_ANCHOR_FRAGMENT = Regex("""^L?\d+(?:-L?\d+)?$""")

private val PREVIEW_MIME_BY_EXT = mapOf(
    "css" to ("text/css" to "UTF-8"),
    "js" to ("application/javascript" to "UTF-8"),
    "mjs" to ("application/javascript" to "UTF-8"),
    "cjs" to ("application/javascript" to "UTF-8"),
    "json" to ("application/json" to "UTF-8"),
    "html" to ("text/html" to "UTF-8"),
    "htm" to ("text/html" to "UTF-8"),
    "svg" to ("image/svg+xml" to "UTF-8"),
    "png" to ("image/png" to null),
    "jpg" to ("image/jpeg" to null),
    "jpeg" to ("image/jpeg" to null),
    "gif" to ("image/gif" to null),
    "webp" to ("image/webp" to null),
    "ico" to ("image/x-icon" to null),
    "bmp" to ("image/bmp" to null),
    "avif" to ("image/avif" to null),
    "woff" to ("font/woff" to null),
    "woff2" to ("font/woff2" to null),
    "ttf" to ("font/ttf" to null),
    "otf" to ("font/otf" to null),
    "mp4" to ("video/mp4" to null),
    "webm" to ("video/webm" to null),
    "mp3" to ("audio/mpeg" to null),
    "wav" to ("audio/wav" to null),
    "ogg" to ("audio/ogg" to null),
    "vtt" to ("text/vtt" to "UTF-8"),
)

internal fun isHtmlPath(path: String): Boolean =
    path.endsWith(".html", ignoreCase = true) || path.endsWith(".htm", ignoreCase = true)

internal fun previewAssetMime(path: String): Pair<String, String?> {
    val clean = path.substringBefore('?').substringBefore('#')
    val ext = clean.substringAfterLast('.', "").lowercase(Locale.ROOT)
    return PREVIEW_MIME_BY_EXT[ext] ?: ("application/octet-stream" to null)
}

private fun encodePreviewSegment(segment: String): String {
    val bytes = segment.toByteArray(Charsets.UTF_8)
    val sb = StringBuilder(bytes.size)
    for (b in bytes) {
        val c = b.toInt() and 0xFF
        val unreserved = (c in 'A'.code..'Z'.code) ||
            (c in 'a'.code..'z'.code) ||
            (c in '0'.code..'9'.code) ||
            c == '-'.code || c == '_'.code || c == '.'.code || c == '~'.code
        if (unreserved) sb.append(c.toChar())
        else sb.append(String.format(Locale.ROOT, "%%%02X", c))
    }
    return sb.toString()
}

internal fun buildPreviewBaseUrl(currentPath: String?): String {
    val raw = currentPath?.trim()?.replace('\\', '/').orEmpty()
    if (raw.isEmpty() || raw == ".") return HTML_PREVIEW_ORIGIN
    val winMatch = WINDOWS_DRIVE_PREFIX.matchEntire(raw)
    val (prefix, body) = when {
        winMatch != null -> "win/${winMatch.groupValues[1].uppercase(Locale.ROOT)}" to winMatch.groupValues[2]
        raw.startsWith("/") -> "abs" to raw.trimStart('/')
        else -> "doc" to raw.removePrefix("./")
    }
    val encoded = body.split('/')
        .filter { it.isNotEmpty() && it != "." }
        .joinToString("/") { encodePreviewSegment(it) }
    return if (encoded.isEmpty()) "$HTML_PREVIEW_ORIGIN$prefix/" else "$HTML_PREVIEW_ORIGIN$prefix/$encoded"
}

internal fun parsePreviewVirtualPath(url: String, shared: Boolean = false): String? {
    val uri = runCatching { URI(url) }.getOrNull() ?: return null
    if (!uri.scheme.equals("https", ignoreCase = true)) return null
    if (!uri.host.equals(HTML_PREVIEW_HOST, ignoreCase = true)) return null
    if (uri.port != -1 || uri.rawUserInfo != null) return null
    val rawPath = uri.rawPath ?: return null
    val decodedSegments = ArrayList<String>()
    for (rawSeg in rawPath.split('/')) {
        if (rawSeg.isEmpty() || rawSeg == ".") continue
        val seg = FileRefMatcher.percentDecode(rawSeg)
        if (seg.isEmpty() || seg == "." || '/' in seg || '\\' in seg || '\u0000' in seg || '\r' in seg || '\n' in seg) {
            return null
        }
        if (seg == "..") {
            if (decodedSegments.isEmpty()) return null
            decodedSegments.removeAt(decodedSegments.lastIndex)
        } else {
            decodedSegments.add(seg)
        }
    }
    if (decodedSegments.size < 2) return null
    return when (decodedSegments[0]) {
        "doc" -> decodedSegments.drop(1).joinToString("/")
        "abs" -> if (shared) null else "/" + decodedSegments.drop(1).joinToString("/")
        "win" -> {
            if (shared || decodedSegments.size < 3) return null
            val drive = decodedSegments[1]
            if (drive.length != 1 || !drive[0].isLetter()) return null
            "${drive.uppercase(Locale.ROOT)}:/" + decodedSegments.drop(2).joinToString("/")
        }
        else -> null
    }
}

internal fun parsePreviewRelativeLink(url: String, shared: Boolean = false): ParsedFileRef? {
    val mapped = parsePreviewVirtualPath(url, shared) ?: return null
    val fragment = url.substringAfter('#', "")
    val target = if (fragment.isNotEmpty() && LINE_ANCHOR_FRAGMENT.matches(fragment)) "$mapped#$fragment" else mapped
    return FileRefMatcher.parseTarget(target)
}

internal fun injectHtmlPreviewCsp(html: String): String {
    val meta = """<meta http-equiv="Content-Security-Policy" content="$HTML_PREVIEW_CSP">"""
    val headMatch = HEAD_OPEN_REGEX.find(html)
    if (headMatch != null) {
        val insertAt = headMatch.range.last + 1
        return html.substring(0, insertAt) + meta + html.substring(insertAt)
    }
    val doctypeMatch = DOCTYPE_PREFIX_REGEX.find(html)
    if (doctypeMatch != null) {
        val insertAt = doctypeMatch.range.last + 1
        return html.substring(0, insertAt) + meta + html.substring(insertAt)
    }
    return meta + html
}

/**
 * Isolated WebView subclass mirroring PluginSandboxWebView so Stage edge swipes
 * and horizontal swipe-back to Chat stay responsive when the HTML document doesn't scroll.
 */
private class SandboxHtmlWebView(context: Context) : WebView(context) {
    private val edgeGuardPx = 40f * resources.displayMetrics.density
    private val slopPx = ViewConfiguration.get(context).scaledTouchSlop.toFloat()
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
                    if (abs(dy) >= slopPx || abs(dx) >= slopPx) {
                        axisDecided = true
                        val inEdge = downX <= edgeGuardPx || (width > 0 && downX >= width - edgeGuardPx)
                        val vertical = abs(dy) >= abs(dx)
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

private class PreviewSandboxBridge {
    @Volatile var baseUrl: String = HTML_PREVIEW_ORIGIN
    @Volatile var shared: Boolean = false
    @Volatile var loadRelativeAsset: (suspend (String) -> ByteArray?)? = null
    @Volatile var onOpenRelativeLink: ((ParsedFileRef) -> Unit)? = null
    val assetCount = AtomicInteger(0)
    val totalBytes = AtomicLong(0L)

    fun resetBudget(nextBaseUrl: String) {
        baseUrl = nextBaseUrl
        assetCount.set(0)
        totalBytes.set(0L)
    }
}

private fun blockedResponse(status: Int = 403, reason: String = "Blocked"): WebResourceResponse =
    WebResourceResponse(
        "text/plain",
        "UTF-8",
        status,
        reason,
        mapOf("Cache-Control" to "no-store", "X-Content-Type-Options" to "nosniff"),
        ByteArrayInputStream(ByteArray(0)),
    )

@SuppressLint("SetJavaScriptEnabled")
@Suppress("DEPRECATION")
private fun createSandboxHtmlWebView(
    context: Context,
    backgroundColor: Int,
    bridge: PreviewSandboxBridge,
): WebView =
    SandboxHtmlWebView(context).apply {
        layoutParams = ViewGroup.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT,
        )
        setBackgroundColor(backgroundColor)
        overScrollMode = View.OVER_SCROLL_NEVER
        importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
        settings.apply {
            allowFileAccess = false
            allowContentAccess = false
            allowFileAccessFromFileURLs = false
            allowUniversalAccessFromFileURLs = false
            // External hosts are strictly blocked in shouldInterceptRequest; allowing virtual
            // preview.invalid loads lets Chromium route relative assets through our interceptor.
            blockNetworkLoads = bridge.loadRelativeAsset == null
            javaScriptEnabled = true
            javaScriptCanOpenWindowsAutomatically = false
            setSupportMultipleWindows(false)
            domStorageEnabled = false
            databaseEnabled = false
            useWideViewPort = true
            loadWithOverviewMode = true
            setSupportZoom(true)
            builtInZoomControls = true
            displayZoomControls = false
        }
        runCatching {
            val cookies = CookieManager.getInstance()
            cookies.setAcceptCookie(false)
            cookies.setAcceptThirdPartyCookies(this, false)
        }
        webViewClient = object : WebViewClient() {
            private fun handleUrlNavigation(view: WebView, url: String): Boolean {
                val baseNoHash = bridge.baseUrl.substringBefore('#')
                if ('#' in url && url.substringBefore('#') == baseNoHash) {
                    return false
                }
                val handler = bridge.onOpenRelativeLink
                if (handler != null) {
                    val ref = parsePreviewRelativeLink(url, bridge.shared)
                    if (ref != null) {
                        view.post { handler(ref) }
                        return true
                    }
                }
                return true
            }

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
                handleUrlNavigation(view, request.url.toString())

            @Deprecated("Deprecated in Java")
            override fun shouldOverrideUrlLoading(view: WebView, url: String): Boolean =
                handleUrlNavigation(view, url)

            override fun shouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest,
            ): WebResourceResponse? {
                val url = request.url.toString()
                if (url == bridge.baseUrl) return null
                val loader = bridge.loadRelativeAsset ?: return blockedResponse()
                val mapped = parsePreviewVirtualPath(url, bridge.shared) ?: return blockedResponse()
                if (bridge.assetCount.incrementAndGet() > MAX_HTML_PREVIEW_ASSETS) return blockedResponse()
                val bytes = runCatching { runBlocking { loader(mapped) } }.getOrNull()
                    ?: return blockedResponse(404, "Not Found")
                if (bytes.size > MAX_HTML_PREVIEW_ASSET_BYTES) return blockedResponse(413, "Payload Too Large")
                if (bridge.totalBytes.addAndGet(bytes.size.toLong()) > MAX_HTML_PREVIEW_TOTAL_BYTES) {
                    return blockedResponse(413, "Payload Too Large")
                }
                val (mime, encoding) = previewAssetMime(mapped)
                return WebResourceResponse(
                    mime,
                    encoding,
                    200,
                    "OK",
                    mapOf("Cache-Control" to "no-store", "X-Content-Type-Options" to "nosniff"),
                    ByteArrayInputStream(bytes),
                )
            }

            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean = true
        }
    }

@Composable
internal fun HtmlPreviewPane(
    html: String,
    modifier: Modifier = Modifier,
    currentPath: String? = null,
    shared: Boolean = false,
    loadRelativeAsset: (suspend (String) -> ByteArray?)? = null,
    onOpenRelativeLink: ((ParsedFileRef) -> Unit)? = null,
) {
    val bloom = LocalBloomColors.current
    val surfaceArgb = bloom.pane.toArgb()
    val touchCoordinator = LocalStageTouchCoordinator.current
    val coordinatorKey = remember { "html-preview:${UUID.randomUUID()}" }
    val baseUrl = remember(currentPath) { buildPreviewBaseUrl(currentPath) }
    val bridge = remember { PreviewSandboxBridge() }
    bridge.shared = shared
    bridge.loadRelativeAsset = loadRelativeAsset
    bridge.onOpenRelativeLink = onOpenRelativeLink
    var mountedWebView by remember(coordinatorKey) { mutableStateOf<WebView?>(null) }

    DisposableEffect(touchCoordinator, coordinatorKey, mountedWebView) {
        val view = mountedWebView
        if (touchCoordinator != null && view != null) {
            touchCoordinator.register(coordinatorKey, view)
        }
        onDispose {
            touchCoordinator?.unregister(coordinatorKey, view)
        }
    }

    val loadKey = remember(baseUrl, html) { baseUrl to html }

    AndroidView(
        factory = { ctx ->
            bridge.resetBudget(baseUrl)
            createSandboxHtmlWebView(ctx, surfaceArgb, bridge).also { webView ->
                mountedWebView = webView
                webView.tag = loadKey
                webView.loadDataWithBaseURL(
                    baseUrl,
                    injectHtmlPreviewCsp(html),
                    "text/html",
                    "UTF-8",
                    null,
                )
            }
        },
        modifier = modifier.fillMaxSize().background(bloom.pane),
        update = { webView ->
            if (mountedWebView !== webView) mountedWebView = webView
            webView.setBackgroundColor(surfaceArgb)
            webView.settings.blockNetworkLoads = loadRelativeAsset == null
            if (webView.tag != loadKey) {
                webView.tag = loadKey
                bridge.resetBudget(baseUrl)
                webView.loadDataWithBaseURL(
                    baseUrl,
                    injectHtmlPreviewCsp(html),
                    "text/html",
                    "UTF-8",
                    null,
                )
            }
        },
        onRelease = { webView ->
            if (mountedWebView === webView) mountedWebView = null
            touchCoordinator?.unregister(coordinatorKey, webView)
            webView.stopLoading()
            webView.destroy()
        },
    )
}

@Composable
internal fun HtmlFilePreview(
    content: String,
    truncated: Boolean,
    size: Long,
    rawUrl: String?,
    fetchFullBytes: suspend (url: String, forceRefresh: Boolean) -> Result<ByteArray>,
    onViewSource: () -> Unit,
    onDownload: (() -> Unit)?,
    modifier: Modifier = Modifier,
    reloadTick: Int = 0,
    currentPath: String? = null,
    shared: Boolean = false,
    loadRelativeAsset: (suspend (String) -> ByteArray?)? = null,
    onOpenRelativeLink: ((ParsedFileRef) -> Unit)? = null,
) {
    val bloom = LocalBloomColors.current
    if (!truncated) {
        HtmlPreviewPane(
            html = content,
            modifier = modifier,
            currentPath = currentPath,
            shared = shared,
            loadRelativeAsset = loadRelativeAsset,
            onOpenRelativeLink = onOpenRelativeLink,
        )
        return
    }
    if (size >= MAX_HTML_PREVIEW_BYTES) {
        HtmlPreviewNoticeCard(
            message = UiText.html_preview_too_large(DownloadFileHelper.formatBytes(size)),
            onViewSource = onViewSource,
            onDownload = onDownload,
            onRetry = null,
            modifier = modifier,
        )
        return
    }

    var retryTick by remember(rawUrl, reloadTick) { mutableIntStateOf(0) }
    var fullHtml by remember(rawUrl, reloadTick, retryTick) { mutableStateOf<String?>(null) }
    var loadError by remember(rawUrl, reloadTick, retryTick) { mutableStateOf<String?>(null) }
    var loading by remember(rawUrl, reloadTick, retryTick) { mutableStateOf(rawUrl != null) }

    LaunchedEffect(rawUrl, reloadTick, retryTick) {
        if (rawUrl == null) {
            loading = false
            loadError = UiText.center_address_not_configured
            return@LaunchedEffect
        }
        loading = true
        loadError = null
        fetchFullBytes(rawUrl, reloadTick > 0 || retryTick > 0)
            .onSuccess { bytes ->
                fullHtml = bytes.toString(Charsets.UTF_8)
                loading = false
            }
            .onFailure { err ->
                loadError = err.message ?: UiText.could_not_read
                loading = false
            }
    }

    when {
        fullHtml != null -> HtmlPreviewPane(
            html = fullHtml!!,
            modifier = modifier,
            currentPath = currentPath,
            shared = shared,
            loadRelativeAsset = loadRelativeAsset,
            onOpenRelativeLink = onOpenRelativeLink,
        )
        loading -> Box(modifier.fillMaxSize().background(bloom.bg), contentAlignment = Alignment.Center) {
            CircularProgressIndicator(strokeWidth = 2.5.dp, color = bloom.accent)
        }
        else -> HtmlPreviewNoticeCard(
            message = loadError ?: UiText.could_not_read,
            onViewSource = onViewSource,
            onDownload = onDownload,
            onRetry = if (rawUrl != null) ({ retryTick++ }) else null,
            modifier = modifier,
        )
    }
}

@Composable
private fun HtmlPreviewNoticeCard(
    message: String,
    onViewSource: () -> Unit,
    onDownload: (() -> Unit)?,
    onRetry: (() -> Unit)?,
    modifier: Modifier = Modifier,
) {
    val bloom = LocalBloomColors.current
    Box(
        modifier = modifier.fillMaxSize().background(bloom.bg).padding(24.dp),
        contentAlignment = Alignment.Center,
    ) {
        Surface(
            shape = BloomShape(20.dp),
            color = bloom.pane,
        ) {
            Column(
                modifier = Modifier.padding(22.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(14.dp),
            ) {
                Text(
                    text = message,
                    style = MaterialTheme.typography.bodyMedium,
                    color = bloom.dim,
                    textAlign = TextAlign.Center,
                )
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    if (onRetry != null) {
                        Surface(
                            onClick = onRetry,
                            shape = BloomShape(16.dp),
                            color = bloom.accent,
                        ) {
                            Text(
                                text = UiText.retry,
                                color = bloom.on,
                                style = MaterialTheme.typography.labelLarge,
                                modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                            )
                        }
                    }
                    Surface(
                        onClick = onViewSource,
                        shape = BloomShape(16.dp),
                        color = bloom.soft,
                    ) {
                        Text(
                            text = UiText.source,
                            color = bloom.strong,
                            style = MaterialTheme.typography.labelLarge,
                            modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                        )
                    }
                    if (onDownload != null) {
                        Surface(
                            onClick = onDownload,
                            shape = BloomShape(16.dp),
                            color = bloom.accent,
                        ) {
                            Text(
                                text = UiText.download,
                                color = bloom.on,
                                style = MaterialTheme.typography.labelLarge,
                                modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                            )
                        }
                    }
                }
            }
        }
    }
}
