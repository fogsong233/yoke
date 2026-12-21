package fogsong.yoke.ui.components

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.Base64
import android.util.LruCache
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.text.InlineTextContent
import androidx.compose.foundation.text.appendInlineContent
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.Placeholder
import androidx.compose.ui.text.PlaceholderVerticalAlign
import androidx.compose.ui.unit.em
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONObject
import kotlin.coroutines.resume

private const val FORMULA = "yoke-math"

internal fun AnnotatedString.Builder.formula(tex: String, display: Boolean = false) {
    val fence = if (display) "$$" else "$"
    val source = fence + tex + fence
    // The placeholder spans actual TeX, never an object replacement character.
    // Compose won't accept a placeholder crossing paragraph boundaries.
    pushStringAnnotation(FORMULA, source)
    appendInlineContent(source, source.replace('\n', ' ').replace('\r', ' '))
    pop()
}

internal fun AnnotatedString.withSelectedFormulas(): AnnotatedString {
    val spans = getStringAnnotations(FORMULA, 0, length)
    if (spans.isEmpty()) return this
    val result = StringBuilder(text)
    for (span in spans.asReversed()) {
        if (span.start < span.end) result.replace(span.start, span.end, span.item)
    }
    return AnnotatedString(result.toString())
}

@Composable
internal fun formulaContent(text: AnnotatedString, color: Color, maxEm: Float = Float.MAX_VALUE): Map<String, InlineTextContent> {
    val formulas = remember(text) { text.getStringAnnotations(FORMULA, 0, text.length).map { it.item }.distinct() }
    if (formulas.isEmpty()) return emptyMap()
    val context = LocalContext.current.applicationContext
    val content = mutableMapOf<String, InlineTextContent>()
    for (source in formulas) key(source) {
        val bitmap by produceState<Bitmap?>(MathRenderer.cached(source), source) {
            if (value == null) value = MathRenderer.render(context, source)
        }
        bitmap?.let { image ->
            val scale = minOf(1f / 32f, maxEm.coerceAtLeast(1f) / image.width)
            val size = Placeholder((image.width * scale).em, (image.height * scale).em, PlaceholderVerticalAlign.TextCenter)
            content[source] = InlineTextContent(size) {
                Image(image.asImageBitmap(), null, Modifier.fillMaxSize(), colorFilter = ColorFilter.tint(color))
            }
        }
    }
    return content
}

// One offline typesetter for the whole process. Never attach a browser to a message.
private object MathRenderer {
    private val lock = Mutex()
    private val cache = object : LruCache<String, Bitmap>(6 * 1024 * 1024) {
        override fun sizeOf(key: String, value: Bitmap) = value.byteCount
    }
    fun cached(source: String): Bitmap? = cache.get(source)
    private var engine: WebView? = null
    private val dispose = Runnable { engine?.destroy(); engine = null }
    private val main = android.os.Handler(android.os.Looper.getMainLooper())

    @SuppressLint("SetJavaScriptEnabled")
    private suspend fun create(context: Context): WebView {
        val html = withContext(Dispatchers.IO) { context.assets.open("math.html").bufferedReader().use { it.readText() } }
        val ready = CompletableDeferred<Unit>()
        val view = WebView(context)
        engine = view
        view.settings.apply {
            allowFileAccess = false
            allowContentAccess = false
            blockNetworkLoads = true
            javaScriptEnabled = true
        }
        view.webViewClient = object : WebViewClient() {
            override fun onPageFinished(view: WebView, url: String) { ready.complete(Unit) }
        }
        view.loadDataWithBaseURL("https://math.invalid/", html, "text/html", "UTF-8", null)
        ready.await()
        return view
    }

    private suspend fun WebView.eval(script: String) = suspendCancellableCoroutine<String> { continuation ->
        evaluateJavascript(script) { continuation.resume(it ?: "null") }
    }

    suspend fun render(context: Context, source: String): Bitmap? = lock.withLock {
        cached(source)?.let { return it }
        if (source.length > 8192) return null
        main.removeCallbacks(dispose)
        try {
            val display = source.startsWith("$$")
            val n = if (display) 2 else 1
            val tex = JSONObject.quote(source.substring(n, source.length - n))
            withTimeout(6000) {
                val view = engine ?: create(context)
                view.eval("window.png=null;typeset($tex,$display).then(v=>window.png=v,()=>window.png=false);void 0")
                var result: String
                do {
                    delay(25)
                    result = view.eval("window.png")
                } while (result == "null")
                if (!result.startsWith('"')) return@withTimeout null
                withContext(Dispatchers.Default) {
                    val bytes = Base64.decode(result.trim('"'), Base64.DEFAULT)
                    BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
                }?.also { cache.put(source, it) }
            }
        } catch (e: Exception) {
            dispose.run()
            currentCoroutineContext().ensureActive()
            null
        } finally {
            main.postDelayed(dispose, 60_000)
        }
    }
}
