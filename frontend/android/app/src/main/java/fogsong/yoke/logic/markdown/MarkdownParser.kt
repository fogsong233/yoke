package fogsong.yoke.logic.markdown

import org.nibor.autolink.LinkExtractor
import org.nibor.autolink.LinkType
import org.commonmark.ext.gfm.strikethrough.Strikethrough
import org.commonmark.ext.gfm.strikethrough.StrikethroughExtension
import org.commonmark.ext.gfm.tables.TableBlock
import org.commonmark.ext.gfm.tables.TableBody
import org.commonmark.ext.gfm.tables.TableCell
import org.commonmark.ext.gfm.tables.TableHead
import org.commonmark.ext.gfm.tables.TablesExtension
import org.commonmark.ext.task.list.items.TaskListItemMarker
import org.commonmark.ext.task.list.items.TaskListItemsExtension
import org.commonmark.node.*
import org.commonmark.parser.Parser
import org.commonmark.parser.IncludeSourceSpans

internal object MarkdownParser {
    private val extensions = listOf(
        TablesExtension.create(), StrikethroughExtension.create(), TaskListItemsExtension.create(),
        MathExtension, DetailsExtension,
    )
    private val parser = Parser.builder().extensions(extensions).build()
    private val withSpans = Parser.builder().extensions(extensions)
        .includeSourceSpans(IncludeSourceSpans.BLOCKS_AND_INLINES).build()

    fun parse(source: String): List<MdBlock> {
        if (source.isBlank()) return emptyList()
        val prepared = MermaidFlowParser.preprocessBareFlowcharts(source)
        return try {
            blocks(document(prepared), 0)
        } catch (_: StackOverflowError) {
            // CommonMark visitors recurse over list/quote nesting before mapping starts.
            listOf(MdBlock.Paragraph(listOf(MdInline.Text(source))))
        }
    }

    // CommonMark's punctuation flanking rule otherwise leaves **中文。**后文 literal.
    // Reparse only unmatched markers in plain text. Leave code, escapes and TeX untouched.
    private const val JOIN = '\u2060'
    private val cjkEdge = Regex("""[\u2e80-\u9fff]\*{1,3}[“‘（《【「]|[，。！？：；”’）》】」]\*{1,3}[\u2e80-\u9fff]""")
    private fun document(source: String): Node {
        if ('*' !in source || JOIN in source || !cjkEdge.containsMatchIn(source)) return parser.parse(source)
        val root = withSpans.parse(source)
        val insertions = sortedSetOf<Int>()
        root.accept(object : AbstractVisitor() {
            override fun visit(text: Text) {
                if ('*' !in text.literal) return
                for (span in text.sourceSpans) {
                    val start = span.inputIndex
                    val part = source.substring(start, start + span.length)
                    for (edge in cjkEdge.findAll(part)) {
                        val at = if (edge.value.first() !in "，。！？：；”’）》】」") edge.range.last else edge.range.first + 1
                        insertions.add(start + at)
                    }
                }
            }
        })
        if (insertions.isEmpty()) return root
        val adjusted = buildString {
            var start = 0
            for (at in insertions) {
                append(source, start, at)
                append(JOIN)
                start = at
            }
            append(source, start, source.length)
        }
        return parser.parse(adjusted).also { doc ->
            doc.accept(object : AbstractVisitor() {
                override fun visit(text: Text) { text.literal = text.literal.replace(JOIN.toString(), "") }
            })
        }
    }

    private fun Node.children() = generateSequence(firstChild) { it.next }

    private fun blocks(parent: Node, depth: Int): List<MdBlock> = buildList {
        for (node in parent.children()) {
            if (node is DisplayMath && !node.closed && depth < 32) {
                // Do not let an unfinished math block hide the rest of a streamed reply.
                val raw = node.raw.toString()
                val literal = if (raw.startsWith("$$")) "\\$\\$" else "\\\\["
                addAll(blocks(parser.parse(literal + raw.drop(2)), depth + 1))
                continue
            }
            block(node, depth)?.let(::add)
        }
    }

    private fun block(node: Node, depth: Int): MdBlock? =
        when (node) {
            is Heading -> MdBlock.Heading(node.level, inline(node))
            is Paragraph -> {
                val body = inline(node)
                val image = body.singleOrNull() as? MdInline.Image
                if (image != null) MdBlock.StandaloneImage(image.alt, image.url) else MdBlock.Paragraph(body)
            }
            is ThematicBreak -> MdBlock.ThematicBreak
            is IndentedCodeBlock -> MdBlock.CodeBlock("", node.literal.removeSuffix("\n"))
            is FencedCodeBlock -> {
                val lang = node.info.orEmpty().takeWhile { !it.isWhitespace() }
                val code = node.literal.removeSuffix("\n")
                val closed = node.closingFenceLength != null
                if (lang.equals("math", true) && closed) MdBlock.MathBlock(code)
                else MdBlock.CodeBlock(lang, code, closed)
            }
            is ListBlock -> {
                val start = (node as? OrderedList)?.markerStartNumber
                MdBlock.ListBlock(start != null, start ?: 1, node.children().filterIsInstance<ListItem>()
                    .mapIndexed { index, entry ->
                        MdListItem(blocks(entry, depth + 1), (entry.firstChild as? TaskListItemMarker)?.isChecked,
                            start?.plus(index))
                    }.toList())
            }
            is BlockQuote -> quote(node, depth)
            is TableBlock -> table(node)
            is DisplayMath -> if (node.closed) MdBlock.MathBlock(node.tex()) else {
                MdBlock.Paragraph(listOf(MdInline.Text(node.raw.toString())))
            }
            is DetailsNode -> {
                val content = node.content()
                val nested = if (depth < 32) blocks(document(content), depth + 1)
                    else listOf(MdBlock.Paragraph(listOf(MdInline.Text(content))))
                MdBlock.Details(node.summary(), nested, node.open)
            }
            is HtmlBlock -> MdBlock.Paragraph(listOf(MdInline.Text(node.literal.trimEnd())))
            else -> null
        }

    private fun quote(node: BlockQuote, depth: Int): MdBlock.BlockQuote {
        val body = blocks(node, depth + 1).toMutableList()
        val first = body.firstOrNull() as? MdBlock.Paragraph
        val text = (first?.inlines?.firstOrNull() as? MdInline.Text)?.text.orEmpty()
        val alert = if (text.startsWith("[!") && text.endsWith("]")) AlertKind.parse(text.drop(2).dropLast(1)) else null
        if (alert != null && first != null) {
            val rest = first.inlines.drop(1).dropWhile { it == MdInline.HardBreak || it == MdInline.Text(" ") }
            if (rest.isEmpty()) body.removeAt(0) else body[0] = MdBlock.Paragraph(rest)
        }
        return MdBlock.BlockQuote(body, alert)
    }

    private fun table(node: TableBlock): MdBlock.Table {
        val header = node.children().filterIsInstance<TableHead>().first().firstChild
            .children().filterIsInstance<TableCell>().toList()
        val alignments = header.map {
            when (it.alignment) {
                TableCell.Alignment.CENTER -> TableAlign.CENTER
                TableCell.Alignment.RIGHT -> TableAlign.END
                else -> TableAlign.START
            }
        }
        val rows = node.children().filterIsInstance<TableBody>().flatMap { it.children() }
            .map { row -> row.children().map(::inline).toList() }.toList()
        return MdBlock.Table(header.map(::inline), alignments, rows)
    }

    private fun inline(parent: Node, inLink: Boolean = false): List<MdInline> = buildList {
        val insideLink = inLink || parent is Link
        for (node in parent.children()) when (node) {
            is Text -> if (insideLink) add(MdInline.Text(node.literal)) else linkify(node.literal)
            is SoftLineBreak -> add(MdInline.Text(" "))
            is HardLineBreak -> add(MdInline.HardBreak)
            is HtmlInline -> if (node.literal.lowercase().filterNot(Char::isWhitespace) in setOf("<br>", "<br/>")) {
                add(MdInline.HardBreak)
            } else add(MdInline.Text(node.literal))
            is InlineMath -> add(MdInline.Math(node.tex))
            is Code -> add(MdInline.Code(node.literal, if (insideLink) null else FileRefMatcher.inlineFileRef(node.literal)))
            is StrongEmphasis -> add(MdInline.Strong(inline(node, insideLink)))
            is Emphasis -> add(MdInline.Emphasis(inline(node, insideLink)))
            is Strikethrough -> add(MdInline.Strike(inline(node, insideLink)))
            is Image -> add(MdInline.Image(plain(node), node.destination))
            is Link -> add(MdInline.Link(inline(node, true), node.destination, FileRefMatcher.linkFileRef(node.destination)))
        }
    }

    // Use the same extractor as commonmark-ext-autolink, splitting only bare
    // text at CJK boundaries. Explicit URLs may contain arbitrary Unicode paths.
    private val links = LinkExtractor.builder().linkTypes(LinkType.values().toSet()).build()
    private fun MutableList<MdInline>.linkify(text: String) {
        if ("://" !in text && "www." !in text && '@' !in text) {
            add(MdInline.Text(text))
            return
        }
        var offset = 0
        var start = 0
        for (end in 0..text.length) {
            if (end < text.length && !text[end].isWebBoundary()) continue
            if (end > start) for (link in links.extractLinks(text.substring(start, end))) {
                val from = start + link.beginIndex
                if (from > offset) add(MdInline.Text(text.substring(offset, from)))
                offset = start + link.endIndex
                val label = text.substring(from, offset)
                val url = when (link.type) {
                    LinkType.WWW -> "http://$label"
                    LinkType.EMAIL -> "mailto:$label"
                    else -> label
                }
                add(MdInline.Link(listOf(MdInline.Text(label)), url, FileRefMatcher.linkFileRef(url)))
            }
            start = end + 1
        }
        if (offset < text.length) add(MdInline.Text(text.drop(offset)))
    }

    private fun Char.isWebBoundary() = this in '\u2e80'..'\u9fff' || this in '\uff00'..'\uffef' ||
        this in '\uac00'..'\ud7af' || this in "“”‘’—…"

    private fun plain(node: Node): String = node.children().joinToString("") {
        when (it) {
            is Text -> it.literal
            is Code -> it.literal
            is InlineMath -> it.tex
            else -> plain(it)
        }
    }
}
