package fogsong.yoke.ui.components

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.Base64
import android.util.LruCache
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.text.*
import androidx.compose.ui.text.font.*
import androidx.compose.ui.text.style.TextGeometricTransform
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.AnnotatedString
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
    pushStringAnnotation(FORMULA, source)
    append(source.replace('\n', ' ').replace('\r', ' '))
    pop()
}

private const val RENDERED = "yoke-rendered-math"

internal fun AnnotatedString.Builder.selectableFormula(source: String, label: String) {
    // subSequence clips annotation ranges but preserves the original item.
    pushStringAnnotation(RENDERED, label.length.toString() + ":" + source)
    append(label)
    pop()
}

internal fun AnnotatedString.withSelectedFormulas(): AnnotatedString {
    val result = StringBuilder(text)
    val spans = getStringAnnotations(FORMULA, 0, length) + getStringAnnotations(RENDERED, 0, length)
    if (spans.isEmpty()) return this
    for (span in spans.sortedByDescending { it.start }) {
        val rendered = span.tag == RENDERED
        val size = if (rendered) span.item.substringBefore(':').toInt() else span.item.length
        if (span.end - span.start == size) {
            result.replace(span.start, span.end, if (rendered) span.item.substringAfter(':') else span.item)
        }
    }
    return AnnotatedString(result.toString())
}

internal data class Typeset(val image: Bitmap, val label: String, val ends: List<Float>)

internal data class FormulaRun(val start: Int, val end: Int, val image: Bitmap)
internal data class FormulaText(val text: AnnotatedString, val runs: List<FormulaRun>)

// Keep the native text layout responsible for hit testing, selection and handles.
// Only the ink is replaced. No nested selectable or inline image placeholders.
@Composable
internal fun formulaText(text: AnnotatedString, maxEm: Float = Float.MAX_VALUE): FormulaText {
    val spans = remember(text) { text.getStringAnnotations(FORMULA, 0, text.length) }
    if (spans.isEmpty()) return FormulaText(text, emptyList())
    val context = LocalContext.current.applicationContext
    val images = mutableMapOf<String, Typeset>()
    for (source in spans.map { it.item }.distinct()) key(source) {
        val result by produceState(MathRenderer.cached(source), source) {
            if (value == null) value = MathRenderer.render(context, source)
        }
        result?.let { images[source] = it }
    }
    return remember(text, images, maxEm) { layoutFormulas(text, images, maxEm) }
}

internal fun layoutFormulas(text: AnnotatedString, images: Map<String, Typeset>, maxEm: Float): FormulaText {
    val spans = text.getStringAnnotations(FORMULA, 0, text.length)
    val runs = mutableListOf<FormulaRun>()
    val paint = android.graphics.Paint().apply { textSize = 100f }
    val annotated = buildAnnotatedString {
        var from = 0
        for (span in spans) {
            val result = images[span.item] ?: continue
            if (span.start > from) append(text.subSequence(from, span.start))
            val start = length
            val image = result.image
            val label = result.label
            selectableFormula(span.item, label)
            val width = minOf(image.width / 32f, maxEm.coerceAtLeast(1f))
            val height = (width * image.height / image.width / 1.2f).coerceAtLeast(0.8f)
            val count = label.codePointCount(0, label.length)
            var x = 0f
            var i = 0
            repeat(count) { index ->
                val next = i + Character.charCount(label.codePointAt(i))
                val right = if (index == count - 1) 1f else result.ends.getOrNull(index) ?: ((index + 1f) / count)
                val advance = paint.measureText(label, i, next).coerceAtLeast(1f) / 100f
                val scale = (right - x).coerceAtLeast(0.0001f) * width / (advance * height)
                addStyle(SpanStyle(color = Color.Transparent, fontFamily = FontFamily.SansSerif,
                    fontStyle = FontStyle.Normal, fontWeight = FontWeight.Normal,
                    fontSize = height.em, letterSpacing = 0.em,
                    textGeometricTransform = TextGeometricTransform(scaleX = scale)), start + i, start + next)
                x = right
                i = next
            }
            runs.add(FormulaRun(start, length, image))
            from = span.end
        }
        if (from < text.length) append(text.subSequence(from, text.length))
    }
    return FormulaText(annotated, runs)
}

internal fun Modifier.formulaInk(content: FormulaText, color: Color, layout: () -> TextLayoutResult?): Modifier {
    if (content.runs.isEmpty()) return this
    return drawWithContent {
        drawContent()
        val measured = layout() ?: return@drawWithContent
        if (measured.layoutInput.text.text != content.text.text) return@drawWithContent
        for ((start, end, bitmap) in content.runs) {
            val lines = measured.getLineForOffset(start)..measured.getLineForOffset(end - 1)
            val rects = lines.map { line ->
                val left = measured.getBoundingBox(maxOf(start, measured.getLineStart(line))).left
                val right = measured.getBoundingBox(minOf(end, measured.getLineEnd(line)) - 1).right
                androidx.compose.ui.geometry.Rect(left, measured.getLineTop(line), right, measured.getLineBottom(line))
            }
            val width = rects.sumOf { it.width.toDouble() }.toFloat()
            if (width <= 0f) continue
            var offset = 0f
            for (rect in rects) {
                val h = minOf(rect.height, bitmap.height * width / bitmap.width)
                val top = rect.center.y - h / 2f
                clipRect(rect.left, rect.top, rect.right, rect.bottom) {
                    withTransform({
                        translate(rect.left - offset, top)
                        scale(width / bitmap.width, h / bitmap.height, Offset.Zero)
                    }) { drawImage(bitmap.asImageBitmap(), colorFilter = ColorFilter.tint(color)) }
                }
                offset += rect.width
            }
        }
    }
}

// One offline typesetter for the whole process. Never attach a browser to a message.
private object MathRenderer {
    private val lock = Mutex()
    private val cache = object : LruCache<String, Typeset>(6 * 1024 * 1024) {
        override fun sizeOf(key: String, value: Typeset) = value.image.byteCount
    }
    fun cached(source: String): Typeset? = cache.get(source)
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

    suspend fun render(context: Context, source: String): Typeset? = lock.withLock {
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
                if (!result.startsWith('{')) return@withTimeout null
                withContext(Dispatchers.Default) {
                    val json = JSONObject(result)
                    val label = json.getString("label").replace('\n', ' ').replace('\r', ' ')
                    if (label.isBlank() || label.length > 1024) return@withContext null
                    val ends = json.getJSONArray("ends")
                    val bytes = Base64.decode(json.getString("png"), Base64.DEFAULT)
                    val bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size) ?: return@withContext null
                    Typeset(bitmap, label, List(ends.length()) { ends.getDouble(it).toFloat() })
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
