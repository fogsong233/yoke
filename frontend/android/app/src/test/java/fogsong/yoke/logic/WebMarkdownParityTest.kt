package fogsong.yoke.logic

import fogsong.yoke.logic.markdown.MarkdownParser
import fogsong.yoke.logic.markdown.MdBlock
import fogsong.yoke.logic.markdown.MdInline
import org.json.JSONArray
import org.junit.Assert.assertEquals
import org.junit.Test

class WebMarkdownParityTest {
    // Generated from the web's actual prepareSource + remark pipeline by tools/markdown-parity.mjs.
    @Test fun webExamplesPreserveTextAndInlineMeaning() {
        val samples = JSONArray(requireNotNull(javaClass.getResourceAsStream("/web-markdown.json"))
            .bufferedReader().use { it.readText() })
        val mismatches = mutableListOf<String>()
        repeat(samples.length()) { i ->
            val sample = samples.getJSONObject(i)
            val md = sample.getString("md")
            val actual = MarkdownParser.parse(md).joinToString("\n") {
                when (it) {
                    is MdBlock.Paragraph -> project(it.inlines)
                    is MdBlock.CodeBlock -> "F(" + it.code + ")"
                    is MdBlock.MathBlock -> "M(" + it.latex + ")"
                    else -> it.toString()
                }
            }
            if (actual != sample.getString("expected")) mismatches.add("$md -> $actual")
        }
        assertEquals(emptyList<String>(), mismatches)
    }

    private fun project(items: List<MdInline>): String = items.joinToString("") {
        when (it) {
            is MdInline.Text -> it.text
            is MdInline.Math -> "I(" + it.latex + ")"
            is MdInline.Code -> "C(" + it.code + ")"
            is MdInline.Link -> "L(" + it.url + ")"
            is MdInline.Strong -> "B(" + project(it.children) + ")"
            is MdInline.Strike -> "S(" + project(it.children) + ")"
            is MdInline.Emphasis -> project(it.children)
            else -> it.toString()
        }
    }
}
