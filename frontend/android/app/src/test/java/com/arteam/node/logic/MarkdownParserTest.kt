package com.arteam.node.logic

import com.arteam.node.logic.markdown.AlertKind
import com.arteam.node.logic.markdown.FileRefMatcher
import com.arteam.node.logic.markdown.MarkdownParser
import com.arteam.node.logic.markdown.MdBlock
import com.arteam.node.logic.markdown.MdInline
import com.arteam.node.logic.markdown.TableAlign
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MarkdownParserTest {
    @Test
    fun parsesHeadingsBreaksAndCjkFriendlyEmphasis() {
        val md = """
            # 一级标题
            
            这是**中文加粗**紧跟文字，还有*斜体*和~~删除线~~与 `code_fn()`。
            
            ---
            
            二级标题
            --------
        """.trimIndent()

        val blocks = MarkdownParser.parse(md)
        assertEquals(4, blocks.size)
        val h1 = blocks[0] as MdBlock.Heading
        assertEquals(1, h1.level)
        val para = blocks[1] as MdBlock.Paragraph
        assertTrue(para.inlines.any { it is MdInline.Strong })
        assertTrue(para.inlines.any { it is MdInline.Emphasis })
        assertTrue(para.inlines.any { it is MdInline.Strike })
        assertTrue(para.inlines.any { it is MdInline.Code && it.code == "code_fn()" })
        assertTrue(blocks[2] is MdBlock.ThematicBreak)
        val h2 = blocks[3] as MdBlock.Heading
        assertEquals(2, h2.level)
    }

    @Test
    fun parsesClosedAndUnclosedStreamingCodeFences() {
        val closed = MarkdownParser.parse("```kotlin\nval x = 1\n```")
        val block = closed.single() as MdBlock.CodeBlock
        assertEquals("kotlin", block.language)
        assertEquals("val x = 1", block.code)
        assertTrue(block.closed)

        val streaming = MarkdownParser.parse("```python\nprint(1)")
        val streamBlock = streaming.single() as MdBlock.CodeBlock
        assertEquals("python", streamBlock.language)
        assertEquals("print(1)", streamBlock.code)
        assertFalse(streamBlock.closed)
    }

    @Test
    fun parsesGfmTableWithAlignmentsAndEscapedPipes() {
        val md = """
            | 名称 | 数量 | 占比 |
            | :--- | :---: | ---: |
            | a\|b | 2 | 50% |
        """.trimIndent()

        val table = MarkdownParser.parse(md).single() as MdBlock.Table
        assertEquals(listOf(TableAlign.START, TableAlign.CENTER, TableAlign.END), table.alignments)
        assertEquals(3, table.headers.size)
        assertEquals(1, table.rows.size)
        val firstCell = table.rows[0][0].single() as MdInline.Text
        assertEquals("a|b", firstCell.text)
    }

    @Test
    fun parsesTaskListsNestedListsAndAlerts() {
        val md = """
            - [x] 已完成
            - [ ] 待办
              - 子项
            
            > [!WARNING]
            > 注意边界条件
        """.trimIndent()

        val blocks = MarkdownParser.parse(md)
        val list = blocks[0] as MdBlock.ListBlock
        assertFalse(list.ordered)
        assertEquals(2, list.items.size)
        assertEquals(true, list.items[0].checked)
        assertEquals(false, list.items[1].checked)
        assertTrue(list.items[1].children.any { it is MdBlock.ListBlock })

        val alert = blocks[1] as MdBlock.BlockQuote
        assertEquals(AlertKind.WARNING, alert.alert)
    }

    @Test
    fun parsesMathBlockInlineMathFileRefsAndAutolinks() {
        val md = """
            ${'$'}${'$'}
            \int_0^1 x^2 dx = \frac{1}{3}
            ${'$'}${'$'}
            
            详见 `src/app/Main.kt:12-20` 与 ${'$'}E = mc^2${'$'} 以及 https://example.com/docs。
        """.trimIndent()

        val blocks = MarkdownParser.parse(md)
        val math = blocks[0] as MdBlock.MathBlock
        assertTrue(math.latex.contains("\\frac{1}{3}"))

        val para = blocks[1] as MdBlock.Paragraph
        val codeRef = para.inlines.filterIsInstance<MdInline.Code>().single()
        assertEquals("src/app/Main.kt:12-20", codeRef.fileRef)
        assertTrue(para.inlines.any { it is MdInline.Math && it.latex == "E = mc^2" })
        assertTrue(para.inlines.any { it is MdInline.Link && it.url == "https://example.com/docs" })

        assertNull(FileRefMatcher.inlineFileRef("ws.send"))
        assertNull(FileRefMatcher.inlineFileRef("/compact"))
        assertNotNull(FileRefMatcher.inlineFileRef("README"))
        assertEquals("D:/a/b.ts:10", FileRefMatcher.linkFileRef("file:///D:/a/b.ts:10"))
    }
}
