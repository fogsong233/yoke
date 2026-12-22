package fogsong.yoke.logic.markdown

// Compose-facing types. Keep rendering and selection independent of the parser backend.
internal enum class TableAlign { START, CENTER, END }

internal enum class AlertKind(val label: String) {
    NOTE("Note"),
    TIP("Tip"),
    IMPORTANT("Important"),
    WARNING("Warning"),
    CAUTION("Caution");

    companion object {
        fun parse(tag: String): AlertKind? = entries.firstOrNull { it.name.equals(tag, ignoreCase = true) }
    }
}

internal sealed interface MdInline {
    data class Text(val text: String) : MdInline
    data class Strong(val children: List<MdInline>) : MdInline
    data class Emphasis(val children: List<MdInline>) : MdInline
    data class Strike(val children: List<MdInline>) : MdInline
    data class Code(val code: String, val fileRef: String? = null) : MdInline
    data class Math(val latex: String) : MdInline
    data class Link(val children: List<MdInline>, val url: String, val fileRef: String? = null) : MdInline
    data class Image(val alt: String, val url: String) : MdInline
    data object HardBreak : MdInline
}

internal data class MdListItem(
    val children: List<MdBlock>,
    val checked: Boolean? = null,
    val number: Int? = null,
)

internal sealed interface MdBlock {
    data class Heading(val level: Int, val inlines: List<MdInline>) : MdBlock
    data class Paragraph(val inlines: List<MdInline>) : MdBlock
    data class CodeBlock(val language: String, val code: String, val closed: Boolean = true) : MdBlock
    data class MathBlock(val latex: String) : MdBlock
    data class BlockQuote(val blocks: List<MdBlock>, val alert: AlertKind? = null) : MdBlock
    data class ListBlock(val ordered: Boolean, val startNumber: Int = 1, val items: List<MdListItem>) : MdBlock
    data class Table(
        val headers: List<List<MdInline>>,
        val alignments: List<TableAlign>,
        val rows: List<List<List<MdInline>>>,
    ) : MdBlock
    data class Details(
        val summary: String,
        val blocks: List<MdBlock>,
        val defaultOpen: Boolean = false,
    ) : MdBlock
    data class StandaloneImage(val alt: String, val url: String) : MdBlock
    data object ThematicBreak : MdBlock
}
