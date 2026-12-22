package fogsong.yoke.logic.markdown

import org.commonmark.node.CustomBlock
import org.commonmark.parser.Parser
import org.commonmark.parser.SourceLine
import org.commonmark.parser.block.*

/** Treat the web's details tags as a fold, never as executable HTML. */
internal class DetailsNode(val open: Boolean) : CustomBlock() {
    val raw = StringBuilder()
    private val body by lazy { raw.toString().substringAfter('>').substringBeforeLast("</details>").trim() }
    fun summary() = if (body.startsWith("<summary>")) body.substringAfter('>').substringBefore("</summary>").trim() else ""
    fun content() = if (body.startsWith("<summary>")) body.substringAfter("</summary>", "").trim() else body
}

internal object DetailsExtension : AbstractBlockParserFactory(), Parser.ParserExtension {
    override fun extend(builder: Parser.Builder) {
        builder.customBlockParserFactory(this)
    }

    override fun tryStart(state: ParserState, matched: MatchedBlockParser): BlockStart? {
        if (state.indent >= 4 || state.line.content.getOrNull(state.nextNonSpaceIndex) != '<') return null
        val line = state.line.content.toString().drop(state.nextNonSpaceIndex)
        if (!line.startsWith("<details>") && !line.startsWith("<details open>")) return null
        return BlockStart.of(DetailsParser(line.startsWith("<details open>"))).atIndex(state.nextNonSpaceIndex)
    }
}

private class DetailsParser(open: Boolean) : AbstractBlockParser() {
    private val node = DetailsNode(open)
    private var depth = 0
    override fun getBlock() = node
    override fun tryContinue(state: ParserState): BlockContinue? =
        if (depth <= 0) null else BlockContinue.atIndex(state.index)
    override fun addLine(line: SourceLine) {
        val value = line.content
        if (value.startsWith("<details>", true) || value.startsWith("<details open>", true)) depth++
        if (value.trimEnd().endsWith("</details>", true)) depth--
        if (node.raw.isNotEmpty()) node.raw.append('\n')
        node.raw.append(value)
    }
}
