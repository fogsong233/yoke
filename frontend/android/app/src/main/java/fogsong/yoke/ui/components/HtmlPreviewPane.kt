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
import fogsong.yoke.ui.screens.stage.LocalStageTouchCoordinator
import fogsong.yoke.ui.theme.BloomShape
import fogsong.yoke.ui.theme.LocalBloomColors
import java.io.ByteArrayInputStream
import java.util.UUID
import kotlin.math.abs

internal const val MAX_HTML_PREVIEW_BYTES = 10 * 1024 * 1024
internal const val HTML_PREVIEW_ORIGIN = "https://preview.invalid/"
internal const val HTML_PREVIEW_CSP =
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; " +
        "img-src data: blob:; font-src data: blob:; media-src data: blob:; " +
        "connect-src 'none'; form-action 'none'; base-uri 'none';"

private val HEAD_OPEN_REGEX = Regex("""<head(?:\s[^>]*)?>""", RegexOption.IGNORE_CASE)
private val DOCTYPE_PREFIX_REGEX = Regex("""^\uFEFF?\s*<!doctype[^>]*>\s*""", RegexOption.IGNORE_CASE)

internal fun isHtmlPath(path: String): Boolean =
    path.endsWith(".html", ignoreCase = true) || path.endsWith(".htm", ignoreCase = true)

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

@SuppressLint("SetJavaScriptEnabled")
@Suppress("DEPRECATION")
private fun createSandboxHtmlWebView(context: Context, backgroundColor: Int): WebView =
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
            blockNetworkLoads = true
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
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true

            @Deprecated("Deprecated in Java")
            override fun shouldOverrideUrlLoading(view: WebView, url: String) = true

            override fun shouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest,
            ): WebResourceResponse? {
                if (request.url.toString() == HTML_PREVIEW_ORIGIN) return null
                return WebResourceResponse(
                    "text/plain",
                    "UTF-8",
                    403,
                    "Blocked",
                    emptyMap(),
                    ByteArrayInputStream(ByteArray(0)),
                )
            }

            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean = true
        }
    }

@Composable
internal fun HtmlPreviewPane(
    html: String,
    modifier: Modifier = Modifier,
) {
    val bloom = LocalBloomColors.current
    val surfaceArgb = bloom.pane.toArgb()
    val touchCoordinator = LocalStageTouchCoordinator.current
    val coordinatorKey = remember { "html-preview:${UUID.randomUUID()}" }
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

    AndroidView(
        factory = { ctx ->
            createSandboxHtmlWebView(ctx, surfaceArgb).also { webView ->
                mountedWebView = webView
                webView.tag = html
                webView.loadDataWithBaseURL(
                    HTML_PREVIEW_ORIGIN,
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
            if (webView.tag != html) {
                webView.tag = html
                webView.loadDataWithBaseURL(
                    HTML_PREVIEW_ORIGIN,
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
) {
    val bloom = LocalBloomColors.current
    if (!truncated) {
        HtmlPreviewPane(html = content, modifier = modifier)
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
        fullHtml != null -> HtmlPreviewPane(html = fullHtml!!, modifier = modifier)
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
