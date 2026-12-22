package fogsong.yoke.logic.markdown

import org.commonmark.node.CustomBlock
import org.commonmark.node.CustomNode
import org.commonmark.parser.Parser
import org.commonmark.parser.SourceLine
import org.commonmark.parser.beta.*
import org.commonmark.parser.block.*

internal class InlineMath(val tex: String) : CustomNode()
internal class DisplayMath : CustomBlock() {
    val raw = StringBuilder()
    var closed = false
    fun tex() = raw.toString().drop(2).dropLast(2).trim()
}

/** CommonMark owns escapes, code spans, fences and nesting. Only consume a complete TeX pair. */
internal object MathExtension : Parser.ParserExtension, InlineContentParserFactory {
    override fun extend(builder: Parser.Builder) {
        builder.customInlineContentParserFactory(this)
        builder.customBlockParserFactory(DisplayFactory)
    }

    override fun getTriggerCharacters() = setOf('$', '\\')
    override fun create() = InlineContentParser { state ->
        val scanner = state.scanner()
        val before = scanner.peekPreviousCodePoint().toChar()
        val close = when {
            scanner.next("\\(") -> "\\)"
            scanner.next("\\[") -> "\\]"
            scanner.next("$$") -> "$$"
            scanner.next('$') -> "$"
            else -> return@InlineContentParser null
        }
        if (close == "$" && scanner.peek().isWhitespace()) return@InlineContentParser null
        val start = scanner.position()
        var count = 0
        while (scanner.hasNext() && count++ < 8192 && scanner.peek() != '\n' && scanner.peek() != '\u0060') {
            val end = scanner.position()
            if (scanner.next(close)) {
                val tex = scanner.getSource(start, end).content
                if (tex.isBlank() || close == "\\]" && !tex.looksLikeTex() ||
                    close == "$" && !singleDollar(tex, before, scanner.peek())) return@InlineContentParser null
                return@InlineContentParser ParsedInline.of(InlineMath(tex.trim()), scanner.position())
            }
            if (scanner.next('\\')) {
                if (!scanner.hasNext()) break
                // A repeated opener cannot close this pair. Avoid rescanning an
                // entire streamed paragraph for every unfinished opener.
                if (close == "\\)" && scanner.peek() == '(' || close == "\\]" && scanner.peek() == '[') break
            }
            scanner.next()
        }
        null
    }

    // Same exclusions as the web mdSource: $PATH, prices, quoted examples and Chinese prose.
    private fun singleDollar(tex: String, before: Char, after: Char): Boolean {
        if (after == '$' || tex.last().isWhitespace() || before in "\"'" && after == before) return false
        if (tex.startsWith('{') && '\\' !in tex) return false
        if (tex.any { it.isProse() }) {
            val bare = textArgument.replace(tex, "")
            if (bare.any { it.isProse() }) return false
        }
        if (tex.any { it in "\\^_" }) return true
        if (before.asciiAlnum() || after.asciiAlnum()) return false
        return '{' !in tex && '}' !in tex && !twoWords.containsMatchIn(tex)
    }

    private fun Char.asciiAlnum() = code < 128 && isLetterOrDigit()
    private fun Char.isProse() = this in '\u2e80'..'\u9fff' || this in '\uff00'..'\uffef' ||
        this in '\uac00'..'\ud7af' || this in "\"\u0060“”‘’—…"
    private val twoWords = Regex("""[a-zA-Z]{2,}\s+[a-zA-Z]{2,}""")
    // Both literal braces must be escaped for Android ICU.
    private val textArgument = Regex("""\\(?:text(?:rm|bf|it|tt|sf|normal)?|mbox|mathrm|operatorname)\s*\{[^{}]*\}""")
}

private fun String.looksLikeTex() = any { it in "\\^_{}=" }

private object DisplayFactory : AbstractBlockParserFactory() {
    override fun tryStart(state: ParserState, matched: MatchedBlockParser): BlockStart? {
        if (state.indent >= 4) return null
        val start = state.nextNonSpaceIndex
        val line = state.line.content
        if (start + 2 > line.length) return null
        val close = when (line.subSequence(start, start + 2).toString()) {
            "$$" -> "$$"
            "\\[" -> "\\]"
            else -> return null
        }
        val rest = line.subSequence(start + 2, line.length).toString().trimEnd()
        if (close in rest && !rest.endsWith(close)) return null
        if (close == "\\]" && rest.endsWith(close) && !rest.dropLast(2).looksLikeTex()) return null
        return BlockStart.of(DisplayParser(close)).atIndex(start)
    }
}

private class DisplayParser(private val close: String) : AbstractBlockParser() {
    private val math = DisplayMath()
    override fun getBlock() = math

    override fun tryContinue(state: ParserState): BlockContinue? =
        if (math.closed || math.raw.length > 8192) null else BlockContinue.atIndex(state.index)

    override fun addLine(line: SourceLine) {
        if (math.raw.isNotEmpty()) math.raw.append('\n')
        math.raw.append(line.content.toString().trimEnd())
        math.closed = math.raw.length > 4 && math.raw.endsWith(close)
    }
}
