package fogsong.yoke.logic.markdown

/**
 * Pure-Kotlin Markdown AST parser supporting:
 * - ATX / Setext headings, horizontal rules, paragraphs
 * - Fenced code blocks (``` / ~~~, including unclosed streaming fences)
 * - GFM tables with column alignments and escaped pipes
 * - Nested unordered / ordered / task lists (- [ ] / - [x])
 * - Blockquotes and GitHub Alerts (> [!NOTE|TIP|IMPORTANT|WARNING|CAUTION])
 * - Block math ($$...$$) and inline math ($...$)
 * - CJK-friendly bold (**中文**文字), italic, bold+italic, strikethrough, inline code
 * - Links, autolinks, images, and conservative clickable file references (matching fileRef.ts)
 */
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

internal object FileRefMatcher {
    private val FILE_EXT = Regex(
        """\.(tsx?|jsx?|mjs|cjs|json|jsonl|md|mdx|txt|log|cpp|cppm|cc|cxx|c|h|hpp|hh|hxx|ixx|cu|cuh|py|rs|go|java|kt|swift|rb|lua|sh|bash|zsh|fish|toml|ya?ml|ini|cfg|conf|css|scss|html?|xml|svg|sql|diff|patch|cmake|lock|csv|tex|bib|proto|zig|nix|png|jpe?g|gif|webp|pdf)$""",
        RegexOption.IGNORE_CASE,
    )
    private val FILE_NAME = Regex(
        """^(Makefile|GNUmakefile|Dockerfile|Containerfile|Justfile|LICENSE|README|CHANGELOG|\.gitignore|\.gitattributes|\.gitmodules|\.editorconfig|\.prettierrc|\.prettierignore|\.npmrc|\.nvmrc|\.clang-format|\.clang-tidy|\.clangd|\.env(\.\w+)?)$""",
    )
    private val DRIVE = Regex("""^[A-Za-z]:/""")
    private val NOT_A_PATH = Regex("""[\\*+?^$|(){}<>"'`,;]|^[A-Za-z]:/""")
    private val DOMAIN = Regex("""^[\w-]+(\.[\w-]+)*\.(com|org|net|io|dev|app|ai|co|cn|me|so)$""", RegexOption.IGNORE_CASE)
    private val SLASH_COMMAND = Regex("""^/[^/.]+$""")
    private val ANCHOR_LINE = Regex("""^(.+?)(?::(\d+)(?:-(\d+))?(?::\d+)?|#L?(\d+)(?:-L?(\d+))?)?$""")
    private val SECTION_SUFFIX = Regex("""#(?!L?\d+(?:-L?\d+)?$)[\w.-]*$""")
    private val SCHEME = Regex("""^[a-z][a-z0-9+-]*:(?!\d)""", RegexOption.IGNORE_CASE)

    fun inlineFileRef(raw: String): String? {
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) return null
        if (trimmed.startsWith("file://", ignoreCase = true) || trimmed.startsWith("sandbox:/", ignoreCase = true)) {
            return linkFileRef(trimmed)
        }
        val normalized = trimmed.replace('\\', '/')
        if (normalized.startsWith("//") || normalized.contains("://") || normalized.any { it.isWhitespace() }) return null
        if (DRIVE.containsMatchIn(normalized)) return withoutSection(normalized)
        if (NOT_A_PATH.containsMatchIn(normalized)) return null
        val path = ANCHOR_LINE.find(withoutSection(normalized))?.groupValues?.get(1) ?: return null
        if (SLASH_COMMAND.matches(path)) return null
        val anchored = path.startsWith("/") || path.startsWith("~/") || path.startsWith("./") || path.startsWith("../")
        val segments = path.split('/')
        val last = segments.lastOrNull().orEmpty()
        if (!anchored && segments.size > 1 && DOMAIN.matches(segments[0])) return null
        if (segments.size == 1 && last.startsWith(".") && !FILE_NAME.matches(last)) return null
        if (!anchored && !path.endsWith("/") && !FILE_EXT.containsMatchIn(last) && !FILE_NAME.matches(last)) return null
        return withoutSection(normalized)
    }

    fun linkFileRef(href: String): String? {
        var s = href.trim().replace(Regex("""\?[^#]*"""), "")
            .replace(Regex("""#(?!L?\d+(?:-L?\d+)?$).*$"""), "")
        s = runCatching { java.net.URLDecoder.decode(s, "UTF-8") }.getOrDefault(s)
        s = s.trim().replace('\\', '/')
        if (s.startsWith("file://", ignoreCase = true)) {
            s = s.substring(7).replace(Regex("""^localhost/""", RegexOption.IGNORE_CASE), "/")
            if (!s.startsWith("/") && !DRIVE.containsMatchIn(s)) return null
        } else {
            s = s.replace(Regex("""^(?:sandbox|file):(?=/)""", RegexOption.IGNORE_CASE), "")
        }
        s = s.replace(Regex("""^/(?=[a-z]:/)""", RegexOption.IGNORE_CASE), "")
        if (s.isEmpty() || s.startsWith("#") || s.startsWith("//") || s.any { it == '\u0000' || it == '\r' || it == '\n' }) return null
        if (!DRIVE.containsMatchIn(s) && SCHEME.containsMatchIn(s)) return null
        return s
    }

    private fun withoutSection(path: String): String =
        if (FILE_EXT.containsMatchIn(path)) path else SECTION_SUFFIX.replace(path, "")
}

internal object MarkdownParser {
    private val ATX_HEADING = Regex("""^(#{1,6})\s+(.*?)\s*#*\s*$""")
    private val SETEXT_RULE = Regex("""^\s*(=+|-+)\s*$""")
    private val THEMATIC_BREAK = Regex("""^\s*([*\-_])(?:\s*\1){2,}\s*$""")
    private val FENCE_OPEN = Regex("""^\s{0,3}(`{3,}|~{3,})\s*([^\s`]*).*$""")
    private val UNORDERED_ITEM = Regex("""^(\s*)([-*+])\s+(.*)$""")
    private val ORDERED_ITEM = Regex("""^(\s*)(\d{1,9})([.)])\s+(.*)$""")
    private val TASK_PREFIX = Regex("""^\[([ xX])]\s+(.*)$""")
    private val BLOCKQUOTE_LINE = Regex("""^\s{0,3}>\s?(.*)$""")
    private val ALERT_TAG = Regex("""^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)]\s*$""", RegexOption.IGNORE_CASE)
    private val STANDALONE_IMAGE = Regex("""^\s*!\[([^\]]*)]\(([^)\s]+)(?:\s+"[^"]*")?\)\s*$""")
    private val TABLE_SEP_CELL = Regex("""^:?-+:?$""")
    private val AUTOLINK = Regex("""https?://[^\s<>)\]]+""")
    private val DETAILS_OPEN = Regex("""^\s*<details(\s+open)?\s*>(.*)$""", RegexOption.IGNORE_CASE)
    private val DETAILS_CLOSE = Regex("""^\s*</details\s*>\s*$""", RegexOption.IGNORE_CASE)
    private val SUMMARY_INLINE = Regex("""<summary>([\s\S]*?)</summary>""", RegexOption.IGNORE_CASE)
    private val HTML_BR = Regex("""^<br\s*/?>""", RegexOption.IGNORE_CASE)

    fun parse(source: String): List<MdBlock> {
        if (source.isEmpty()) return emptyList()
        val lines = source.replace("\r\n", "\n").replace('\r', '\n').split('\n')
        return parseBlocks(lines)
    }

    private fun parseBlocks(lines: List<String>): List<MdBlock> {
        val blocks = ArrayList<MdBlock>()
        var i = 0
        while (i < lines.size) {
            val line = lines[i]
            if (line.isBlank()) {
                i++
                continue
            }

            // Fenced code block
            val fence = FENCE_OPEN.find(line)
            if (fence != null) {
                val marker = fence.groupValues[1]
                val markerChar = marker[0]
                val lang = fence.groupValues[2]
                val codeLines = ArrayList<String>()
                var closed = false
                i++
                while (i < lines.size) {
                    val trimmed = lines[i].trimStart()
                    if (trimmed.length >= marker.length &&
                        trimmed.takeWhile { it == markerChar }.length >= marker.length &&
                        trimmed.dropWhile { it == markerChar }.isBlank()
                    ) {
                        closed = true
                        i++
                        break
                    }
                    codeLines.add(lines[i])
                    i++
                }
                val body = codeLines.joinToString("\n")
                blocks.add(if (lang.equals("math", true) && closed) MdBlock.MathBlock(body)
                    else MdBlock.CodeBlock(lang, body, closed))
                continue
            }

            if (line.trimStart().startsWith("\\[")) {
                val end = (i until minOf(lines.size, i + 128)).firstOrNull { lines[it].trimEnd().endsWith("\\]") }
                if (end != null) {
                    val tex = lines.subList(i, end + 1).joinToString("\n").trim().drop(2).dropLast(2).trim()
                    if (tex.any { it in "\\^_{}=" }) {
                        blocks.add(MdBlock.MathBlock(tex))
                        i = end + 1
                        continue
                    }
                }
            }

            // Block math $$...$$
            if (line.trimStart().startsWith("$$")) {
                val trimmed = line.trimStart()
                if (trimmed.length > 4 && trimmed.endsWith("$$")) {
                    blocks.add(MdBlock.MathBlock(trimmed.removePrefix("$$").removeSuffix("$$").trim()))
                    i++
                    continue
                }
                val firstRemainder = trimmed.removePrefix("$$")
                val mathLines = ArrayList<String>()
                if (firstRemainder.isNotBlank()) mathLines.add(firstRemainder)
                i++
                while (i < lines.size) {
                    val cur = lines[i]
                    if (cur.trimEnd().endsWith("$$")) {
                        val before = cur.trimEnd().removeSuffix("$$")
                        if (before.isNotBlank()) mathLines.add(before)
                        i++
                        break
                    }
                    mathLines.add(cur)
                    i++
                }
                blocks.add(MdBlock.MathBlock(mathLines.joinToString("\n").trim()))
                continue
            }

            // <details><summary>...</summary>...</details> collapsible block (matching markdown.tsx#remarkDetails)
            val detailsMatch = DETAILS_OPEN.find(line)
            if (detailsMatch != null) {
                val defaultOpen = detailsMatch.groupValues[1].isNotBlank()
                var summary = "Details"
                val inner = ArrayList<String>()
                var remainder = detailsMatch.groupValues[2].trim()
                if (remainder.isNotEmpty()) {
                    val sm = SUMMARY_INLINE.find(remainder)
                    if (sm != null) {
                        summary = sm.groupValues[1].trim().ifEmpty { "Details" }
                        remainder = remainder.removeRange(sm.range).trim()
                    }
                    if (remainder.endsWith("</details>", ignoreCase = true)) {
                        val beforeClose = remainder.dropLast("</details>".length).trim()
                        if (beforeClose.isNotEmpty()) inner.add(beforeClose)
                        blocks.add(MdBlock.Details(summary, parseBlocks(inner), defaultOpen))
                        i++
                        continue
                    }
                    if (remainder.isNotEmpty()) inner.add(remainder)
                }
                i++
                var depth = 1
                while (i < lines.size && depth > 0) {
                    val cur = lines[i]
                    if (DETAILS_OPEN.matches(cur)) {
                        if (!cur.trimEnd().endsWith("</details>", ignoreCase = true)) {
                            depth++
                        }
                        inner.add(cur)
                        i++
                        continue
                    }
                    if (DETAILS_CLOSE.matches(cur)) {
                        depth--
                        i++
                        if (depth == 0) break
                        inner.add(cur)
                        continue
                    }
                    if (inner.isEmpty() && summary == "Details") {
                        val sm = SUMMARY_INLINE.find(cur)
                        if (sm != null) {
                            summary = sm.groupValues[1].trim().ifEmpty { "Details" }
                            val after = cur.removeRange(sm.range).trim()
                            if (after.isNotEmpty()) inner.add(after)
                            i++
                            continue
                        }
                    }
                    inner.add(cur)
                    i++
                }
                blocks.add(MdBlock.Details(summary, parseBlocks(inner), defaultOpen))
                continue
            }

            // ATX heading
            val heading = ATX_HEADING.find(line.trimStart())
            if (heading != null && line.indexOf('#') <= 3) {
                val level = heading.groupValues[1].length
                val text = heading.groupValues[2]
                blocks.add(MdBlock.Heading(level, parseInlines(text)))
                i++
                continue
            }

            // Thematic break
            if (THEMATIC_BREAK.matches(line)) {
                blocks.add(MdBlock.ThematicBreak)
                i++
                continue
            }

            // Blockquote / GitHub Alert
            if (BLOCKQUOTE_LINE.matches(line)) {
                val inner = ArrayList<String>()
                while (i < lines.size && BLOCKQUOTE_LINE.matches(lines[i])) {
                    inner.add(BLOCKQUOTE_LINE.find(lines[i])!!.groupValues[1])
                    i++
                }
                var alert: AlertKind? = null
                if (inner.isNotEmpty()) {
                    val match = ALERT_TAG.find(inner[0].trim())
                    if (match != null) {
                        alert = AlertKind.parse(match.groupValues[1])
                        inner.removeAt(0)
                    }
                }
                blocks.add(MdBlock.BlockQuote(parseBlocks(inner), alert))
                continue
            }

            // GFM Table
            if (i + 1 < lines.size && isTableLine(line) && isTableSeparator(lines[i + 1])) {
                val sepCells = splitTableRow(lines[i + 1])
                val alignments = sepCells.map { cell ->
                    val t = cell.trim()
                    when {
                        t.startsWith(":") && t.endsWith(":") -> TableAlign.CENTER
                        t.endsWith(":") -> TableAlign.END
                        else -> TableAlign.START
                    }
                }
                val headerCells = splitTableRow(line).normalizeWidth(alignments.size).map(::parseInlines)
                val bodyRows = ArrayList<List<List<MdInline>>>()
                i += 2
                while (i < lines.size && lines[i].isNotBlank() && isTableLine(lines[i])) {
                    bodyRows.add(splitTableRow(lines[i]).normalizeWidth(alignments.size).map(::parseInlines))
                    i++
                }
                blocks.add(MdBlock.Table(headerCells, alignments, bodyRows))
                continue
            }

            // Standalone image line
            val img = STANDALONE_IMAGE.find(line)
            if (img != null) {
                blocks.add(MdBlock.StandaloneImage(img.groupValues[1], img.groupValues[2]))
                i++
                continue
            }

            // Lists (unordered / ordered / task, with nesting!)
            if (UNORDERED_ITEM.matches(line) || ORDERED_ITEM.matches(line)) {
                val (listBlock, nextIdx) = parseList(lines, i)
                blocks.add(listBlock)
                i = nextIdx
                continue
            }

            // Paragraph (and Setext headings)
            val paraLines = ArrayList<String>()
            while (i < lines.size) {
                val cur = lines[i]
                if (cur.isBlank()) break
                if (paraLines.isNotEmpty() && SETEXT_RULE.matches(cur)) {
                    val level = if (cur.trim().startsWith('=')) 1 else 2
                    blocks.add(MdBlock.Heading(level, parseInlines(paraLines.joinToString(" "))))
                    paraLines.clear()
                    i++
                    break
                }
                if (paraLines.isNotEmpty() && isBlockStarter(lines, i)) break
                paraLines.add(cur)
                i++
            }
            if (paraLines.isNotEmpty()) {
                val joined = paraLines.joinToString("\n") { it.trimEnd() }
                blocks.add(MdBlock.Paragraph(parseInlines(joined)))
            }
        }
        return blocks
    }

    private fun isBlockStarter(lines: List<String>, i: Int): Boolean {
        val line = lines[i]
        return FENCE_OPEN.matches(line) ||
            DETAILS_OPEN.matches(line) ||
            line.trimStart().startsWith("$$") || line.trimStart().startsWith("\\[") ||
            (ATX_HEADING.matches(line.trimStart()) && line.indexOf('#') <= 3) ||
            THEMATIC_BREAK.matches(line) ||
            BLOCKQUOTE_LINE.matches(line) ||
            UNORDERED_ITEM.matches(line) ||
            ORDERED_ITEM.matches(line) ||
            (i + 1 < lines.size && isTableLine(line) && isTableSeparator(lines[i + 1])) ||
            STANDALONE_IMAGE.matches(line)
    }

    private fun parseList(lines: List<String>, start: Int): Pair<MdBlock.ListBlock, Int> {
        val firstOrdered = ORDERED_ITEM.find(lines[start])
        val firstUnordered = UNORDERED_ITEM.find(lines[start])
        val ordered = firstOrdered != null
        val baseIndent = (firstOrdered?.groupValues?.get(1) ?: firstUnordered?.groupValues?.get(1)).orEmpty().length
        val startNum = firstOrdered?.groupValues?.get(2)?.toIntOrNull() ?: 1
        val items = ArrayList<MdListItem>()
        var i = start

        while (i < lines.size) {
            val cur = lines[i]
            if (cur.isBlank()) {
                val nextNonBlank = ((i + 1) until lines.size).firstOrNull { lines[it].isNotBlank() } ?: break
                val nextMatch = if (ordered) ORDERED_ITEM.find(lines[nextNonBlank]) else UNORDERED_ITEM.find(lines[nextNonBlank])
                val nextIndent = leadingSpaces(lines[nextNonBlank])
                if (nextIndent > baseIndent || (nextMatch != null && nextMatch.groupValues[1].length == baseIndent)) {
                    i++
                    continue
                }
                break
            }

            val m = if (ordered) ORDERED_ITEM.find(cur) else UNORDERED_ITEM.find(cur)
            if (m != null && m.groupValues[1].length == baseIndent) {
                val num = if (ordered) m.groupValues[2].toIntOrNull() else null
                var content = m.groupValues[3]
                if (ordered) content = m.groupValues[4]
                val taskMatch = if (!ordered) TASK_PREFIX.find(content) else null
                val checked = taskMatch?.let { it.groupValues[1].equals("x", ignoreCase = true) }
                val firstText = taskMatch?.groupValues?.get(2) ?: content
                val itemLines = ArrayList<String>()
                itemLines.add(firstText)
                i++
                while (i < lines.size) {
                    val sub = lines[i]
                    if (sub.isBlank()) {
                        val nextNonBlank = ((i + 1) until lines.size).firstOrNull { lines[it].isNotBlank() } ?: break
                        if (leadingSpaces(lines[nextNonBlank]) > baseIndent) {
                            itemLines.add("")
                            i++
                            continue
                        }
                        break
                    }
                    val subIndent = leadingSpaces(sub)
                    if (subIndent > baseIndent) {
                        itemLines.add(sub.drop(minOf(subIndent, baseIndent + 2)))
                        i++
                    } else {
                        val sameLevelNext = (if (ordered) ORDERED_ITEM else UNORDERED_ITEM).find(sub)
                        if (sameLevelNext != null && sameLevelNext.groupValues[1].length == baseIndent) break
                        if (isBlockStarter(lines, i)) break
                        itemLines.add(sub.trimStart())
                        i++
                    }
                }
                items.add(MdListItem(children = parseBlocks(itemLines), checked = checked, number = num))
            } else {
                break
            }
        }
        return MdBlock.ListBlock(ordered = ordered, startNumber = startNum, items = items) to i
    }

    private fun leadingSpaces(line: String): Int {
        var count = 0
        for (ch in line) {
            when (ch) {
                ' ' -> count++
                '\t' -> count += 2
                else -> return count
            }
        }
        return count
    }

    private fun isTableLine(line: String): Boolean = '|' in line

    private fun isTableSeparator(line: String): Boolean {
        if ('|' !in line && '-' !in line) return false
        val cells = splitTableRow(line)
        return cells.isNotEmpty() && cells.all { TABLE_SEP_CELL.matches(it.trim()) }
    }

    private fun splitTableRow(line: String): List<String> {
        val trimmed = line.trim().removePrefix("|").removeSuffix("|")
        val cells = ArrayList<String>()
        val buf = StringBuilder()
        var escaped = false
        for (ch in trimmed) {
            if (escaped) {
                if (ch != '|') buf.append('\\')
                buf.append(ch)
                escaped = false
            } else if (ch == '\\') {
                escaped = true
            } else if (ch == '|') {
                cells.add(buf.toString().trim())
                buf.setLength(0)
            } else {
                buf.append(ch)
            }
        }
        if (escaped) buf.append('\\')
        cells.add(buf.toString().trim())
        return cells
    }

    private fun List<String>.normalizeWidth(width: Int): List<String> = when {
        size == width -> this
        size > width -> take(width)
        else -> this + List(width - size) { "" }
    }

    // --- Inline parser (supports CJK-friendly emphasis!) ---

    internal fun parseInlines(input: String): List<MdInline> {
        val out = ArrayList<MdInline>()
        val textBuf = StringBuilder()
        var i = 0

        fun flushText() {
            if (textBuf.isNotEmpty()) {
                appendTextWithAutolinks(unescapeHtml(textBuf.toString()), out)
                textBuf.setLength(0)
            }
        }

        while (i < input.length) {
            val ch = input[i]

            // Hard break on newline or <br> / <br/>
            if (ch == '\n') {
                flushText()
                out.add(MdInline.HardBreak)
                i++
                continue
            }
            if (ch == '<') {
                val br = HTML_BR.find(input.substring(i))
                if (br != null) {
                    flushText()
                    out.add(MdInline.HardBreak)
                    i += br.value.length
                    continue
                }
            }

            val close = when {
                input.startsWith("\\(", i) -> "\\)"
                input.startsWith("$$", i) -> "$$"
                else -> null
            }
            if (close != null) {
                val end = input.indexOf(close, i + 2)
                if (end > i + 2) {
                    flushText()
                    out.add(MdInline.Math(input.substring(i + 2, end)))
                    i = end + 2
                    continue
                }
            }

            // Backslash escape
            if (ch == '\\' && i + 1 < input.length && input[i + 1] in "\\`*_{}[]()#+-.!~|>$") {
                textBuf.append(input[i + 1])
                i += 2
                continue
            }

            // Inline code (multi-backtick aware)
            if (ch == '`') {
                val ticks = countRun(input, i, '`')
                val closeIdx = findClosingBackticks(input, i + ticks, ticks)
                if (closeIdx >= 0) {
                    flushText()
                    val rawCode = input.substring(i + ticks, closeIdx)
                    val trimmed = if (rawCode.length >= 2 && rawCode.startsWith(' ') && rawCode.endsWith(' ') && rawCode.any { it != ' ' }) {
                        rawCode.substring(1, rawCode.length - 1)
                    } else rawCode
                    out.add(MdInline.Code(trimmed, FileRefMatcher.inlineFileRef(trimmed)))
                    i = closeIdx + ticks
                    continue
                }
            }

            // Inline math $...$ (single dollar, non-whitespace edge, avoiding currency like "$10 and $20")
            if (ch == '$' && i + 1 < input.length && input[i + 1] != '$' && !input[i + 1].isWhitespace()) {
                val end = findClosingMath(input, i + 1)
                if (end > i + 1) {
                    val expr = input.substring(i + 1, end)
                    if (looksLikeMath(expr, input.getOrNull(i - 1), input.getOrNull(end + 1))) {
                        flushText()
                        out.add(MdInline.Math(expr))
                        i = end + 1
                        continue
                    }
                }
            }

            // Image ![alt](url)
            if (ch == '!' && i + 1 < input.length && input[i + 1] == '[') {
                val parsed = parseBracketedLink(input, i + 1)
                if (parsed != null) {
                    flushText()
                    out.add(MdInline.Image(parsed.label, parsed.url))
                    i = parsed.nextIndex
                    continue
                }
            }

            // Link [text](url)
            if (ch == '[') {
                val parsed = parseBracketedLink(input, i)
                if (parsed != null) {
                    flushText()
                    val fileRef = FileRefMatcher.linkFileRef(parsed.url)
                    out.add(MdInline.Link(parseInlines(parsed.label), parsed.url, fileRef))
                    i = parsed.nextIndex
                    continue
                }
            }

            // Strikethrough ~~text~~
            if (ch == '~' && i + 1 < input.length && input[i + 1] == '~') {
                val end = input.indexOf("~~", i + 2)
                if (end > i + 2) {
                    flushText()
                    out.add(MdInline.Strike(parseInlines(input.substring(i + 2, end))))
                    i = end + 2
                    continue
                }
            }

            // CJK-friendly ***bold+italic***, **bold**, *italic* (allows flanking CJK/punctuation without spaces!)
            if (ch == '*' || (ch == '_' && isWordBoundaryBefore(input, i))) {
                val run = countRun(input, i, ch)
                if (run >= 3) {
                    val marker = ch.toString().repeat(3)
                    val end = findClosingDelimiter(input, i + 3, marker, ch == '_')
                    if (end > i + 3) {
                        flushText()
                        out.add(MdInline.Strong(listOf(MdInline.Emphasis(parseInlines(input.substring(i + 3, end))))))
                        i = end + 3
                        continue
                    }
                }
                if (run >= 2) {
                    val marker = ch.toString().repeat(2)
                    val end = findClosingDelimiter(input, i + 2, marker, ch == '_')
                    if (end > i + 2) {
                        flushText()
                        out.add(MdInline.Strong(parseInlines(input.substring(i + 2, end))))
                        i = end + 2
                        continue
                    }
                }
                if (run == 1 && i + 1 < input.length && !input[i + 1].isWhitespace()) {
                    val end = findClosingSingle(input, i + 1, ch)
                    if (end > i + 1) {
                        flushText()
                        out.add(MdInline.Emphasis(parseInlines(input.substring(i + 1, end))))
                        i = end + 1
                        continue
                    }
                }
            }

            textBuf.append(ch)
            i++
        }
        flushText()
        return out
    }

    private data class ParsedLink(val label: String, val url: String, val nextIndex: Int)

    private fun parseBracketedLink(input: String, openBracket: Int): ParsedLink? {
        var depth = 0
        var i = openBracket
        while (i < input.length) {
            when (input[i]) {
                '\\' -> i++
                '[' -> depth++
                ']' -> {
                    depth--
                    if (depth == 0) break
                }
            }
            i++
        }
        if (depth != 0 || i + 1 >= input.length || input[i + 1] != '(') return null
        val label = input.substring(openBracket + 1, i)
        var j = i + 2
        var parenDepth = 1
        while (j < input.length && parenDepth > 0) {
            when (input[j]) {
                '\\' -> j++
                '(' -> parenDepth++
                ')' -> parenDepth--
            }
            j++
        }
        if (parenDepth != 0) return null
        val rawInner = input.substring(i + 2, j - 1).trim()
        val url = rawInner.substringBefore(' ').trim().removePrefix("<").removeSuffix(">")
        if (url.isEmpty()) return null
        return ParsedLink(label, url, j)
    }

    private fun appendTextWithAutolinks(text: String, out: MutableList<MdInline>) {
        var last = 0
        for (m in AUTOLINK.findAll(text)) {
            if (m.range.first > last) out.add(MdInline.Text(text.substring(last, m.range.first)))
            val rawUrl = m.value.trimEnd('.', ',', ';', '!', '?', '。', '，', '；', '！', '？')
            out.add(MdInline.Link(listOf(MdInline.Text(rawUrl)), rawUrl, null))
            last = m.range.first + rawUrl.length
        }
        if (last < text.length) out.add(MdInline.Text(text.substring(last)))
    }

    private fun countRun(s: String, start: Int, target: Char): Int {
        var n = 0
        while (start + n < s.length && s[start + n] == target) n++
        return n
    }

    private fun findClosingBackticks(s: String, start: Int, count: Int): Int {
        var i = start
        while (i < s.length) {
            if (s[i] == '`') {
                val run = countRun(s, i, '`')
                if (run == count) return i
                i += run
            } else i++
        }
        return -1
    }

    // Android ICU requires both literal braces escaped. A bare closing brace fails class initialization.
    private val textArgument = Regex("""\\(?:text(?:rm|bf|it|tt|sf|normal)?|mbox|mathrm|operatorname)\s*\{[^{}]*\}""")
    private fun looksLikeMath(expr: String, before: Char?, after: Char?): Boolean {
        val bare = textArgument.replace(expr, "")
        if (bare.any { it in '\u2e80'..'\u9fff' || it in "\"\u0060" }) return false
        if (expr.any { it in "\\^_" }) return true
        if (listOfNotNull(before, after).any { it.code < 128 && it.isLetterOrDigit() }) return false
        return expr.any { it in "+-=*/<>{}" } || expr.all { it.isLetterOrDigit() } && expr.any { it.isLetter() }
    }

    private fun findClosingMath(s: String, start: Int): Int {
        var i = start
        while (i < s.length) {
            if (s[i] == '\\') {
                i += 2
                continue
            }
            if (s[i] == '$' && !s[i - 1].isWhitespace()) return i
            i++
        }
        return -1
    }

    private fun isWordBoundaryBefore(s: String, idx: Int): Boolean =
        idx == 0 || !s[idx - 1].isLetterOrDigit()

    private fun isWordBoundaryAfter(s: String, idx: Int): Boolean =
        idx >= s.length || !s[idx].isLetterOrDigit()

    private fun findClosingDelimiter(s: String, start: Int, marker: String, wordBoundary: Boolean): Int {
        var i = start
        while (i <= s.length - marker.length) {
            if (s[i] == '\\') {
                i += 2
                continue
            }
            if (s[i] == '`') {
                val run = countRun(s, i, '`')
                val close = findClosingBackticks(s, i + run, run)
                if (close >= 0) {
                    i = close + run
                    continue
                }
            }
            if (s.startsWith(marker, i) && !s[i - 1].isWhitespace() && (!wordBoundary || isWordBoundaryAfter(s, i + marker.length))) {
                return i
            }
            i++
        }
        return -1
    }

    private fun findClosingSingle(s: String, start: Int, marker: Char): Int {
        var i = start
        while (i < s.length) {
            if (s[i] == '\\') {
                i += 2
                continue
            }
            if (s[i] == '`') {
                val run = countRun(s, i, '`')
                val close = findClosingBackticks(s, i + run, run)
                if (close >= 0) {
                    i = close + run
                    continue
                }
            }
            if (s[i] == marker) {
                if (i + 1 < s.length && s[i + 1] == marker) {
                    i += countRun(s, i, marker)
                    continue
                }
                if (!s[i - 1].isWhitespace() && (marker != '_' || isWordBoundaryAfter(s, i + 1))) {
                    return i
                }
            }
            i++
        }
        return -1
    }

    private fun unescapeHtml(s: String): String {
        if ('&' !in s) return s
        return s
            .replace("&amp;", "&")
            .replace("&lt;", "<")
            .replace("&gt;", ">")
            .replace("&quot;", "\"")
            .replace("&#39;", "'")
            .replace("&apos;", "'")
            .replace("&nbsp;", "\u00A0")
    }
}
