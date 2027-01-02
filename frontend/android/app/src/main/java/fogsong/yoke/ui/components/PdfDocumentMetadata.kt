package fogsong.yoke.ui.components

import android.content.Context
import com.tom_roush.pdfbox.android.PDFBoxResourceLoader
import com.tom_roush.pdfbox.io.RandomAccessRead
import com.tom_roush.pdfbox.pdfparser.PDFParser
import com.tom_roush.pdfbox.pdmodel.PDDocument
import com.tom_roush.pdfbox.pdmodel.interactive.documentnavigation.outline.PDOutlineItem
import com.tom_roush.pdfbox.text.PDFTextStripper
import java.io.Closeable
import java.util.concurrent.atomic.AtomicBoolean

internal data class PdfOutlineEntry(
    val title: String,
    val page: Int?,
    val depth: Int,
)

internal data class PdfTextPassage(
    val text: String,
    val yRatio: Float,
)

/**
 * Extracts PDF outline bookmarks and per-page selectable passages on demand
 * via PDFBox backed by a sparse byte-range RandomAccessRead.
 */
internal class PdfDocumentMetadata(
    context: Context?,
    source: RandomAccessRead,
) : Closeable {
    private val document: PDDocument?

    init {
        if (context != null && initialized.compareAndSet(false, true)) {
            runCatching { PDFBoxResourceLoader.init(context.applicationContext) }
        }
        document = runCatching {
            val parser = PDFParser(source)
            parser.parse()
            parser.pdDocument
        }.getOrNull()
    }

    fun extractOutline(): List<PdfOutlineEntry> {
        val doc = document ?: return emptyList()
        val root = doc.documentCatalog?.documentOutline ?: return emptyList()
        val out = ArrayList<PdfOutlineEntry>()
        fun walk(first: PDOutlineItem?, depth: Int) {
            var current = first
            while (current != null && out.size < 500) {
                val page = runCatching {
                    val pdPage = current.findDestinationPage(doc) ?: return@runCatching null
                    val idx = doc.pages.indexOf(pdPage)
                    if (idx >= 0) idx + 1 else null
                }.getOrNull()
                val title = current.title?.trim().orEmpty().ifEmpty { "—" }
                out.add(PdfOutlineEntry(title = title, page = page, depth = depth))
                walk(current.firstChild, (depth + 1).coerceAtMost(8))
                current = current.nextSibling
            }
        }
        walk(root.firstChild, 0)
        return out
    }

    fun extractPassages(pageOneBased: Int): List<PdfTextPassage> {
        val doc = document ?: return emptyList()
        if (pageOneBased !in 1..doc.numberOfPages) return emptyList()
        return runCatching {
            val stripper = PDFTextStripper().apply {
                sortByPosition = true
                startPage = pageOneBased
                endPage = pageOneBased
            }
            val raw = stripper.getText(doc) ?: return@runCatching emptyList()
            val blocks = raw
                .replace("\r\n", "\n")
                .replace('\r', '\n')
                .split(Regex("\n\\s*\n+"))
                .map { it.trim() }
                .filter { it.isNotEmpty() }
            if (blocks.isEmpty()) return@runCatching emptyList()
            blocks.mapIndexed { idx, text ->
                val y = if (blocks.size == 1) 0.1f else (idx.toFloat() / blocks.size).coerceIn(0f, 0.95f)
                PdfTextPassage(text = text, yRatio = y)
            }
        }.getOrDefault(emptyList())
    }

    override fun close() {
        runCatching { document?.close() }
    }

    companion object {
        private val initialized = AtomicBoolean(false)
    }
}
