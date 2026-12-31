package fogsong.yoke.logic

import fogsong.yoke.logic.markdown.AlertKind
import fogsong.yoke.logic.markdown.FileRefMatcher
import fogsong.yoke.logic.markdown.MarkdownParser
import fogsong.yoke.logic.markdown.MdBlock
import fogsong.yoke.logic.markdown.MdInline
import fogsong.yoke.logic.markdown.ParsedFileRef
import fogsong.yoke.logic.markdown.TableAlign
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import fogsong.yoke.ui.components.formula
import fogsong.yoke.ui.components.withSelectedFormulas

class MarkdownParserTest {
    @Test fun referencesEntitiesAndEscapesUseCommonMark() {
        val input = "A &amp; B [guide][ref] and \\*literal\\*\n\n[ref]: docs/intro.md"
        val p = MarkdownParser.parse(input).single() as MdBlock.Paragraph
        assertEquals("docs/intro.md", p.inlines.filterIsInstance<MdInline.Link>().single().fileRef)
        assertEquals("A & B  and *literal*", p.inlines.filterIsInstance<MdInline.Text>().joinToString("") { it.text })
    }

    @Test fun streamedDetailsKeepNestedMarkdownAndTrailingText() {
        val start = "<details open><summary>Trace</summary>\n\n- **a**: \u0060b\u0060"
        val partial = MarkdownParser.parse(start).single() as MdBlock.Details
        assertTrue(partial.defaultOpen)
        assertTrue(partial.blocks.single() is MdBlock.ListBlock)
        val complete = MarkdownParser.parse(start + "\n\n</details>\nafter")
        assertEquals(partial, complete.first())
        assertTrue(complete.last() is MdBlock.Paragraph)
    }

    @Test fun punctuationNormalizationDoesNotTouchCodeOrMath() {
        val line = "这是**粗体。**紧跟"
        val source = "$line\n\n~~~text\n$line\n~~~\n\n\\($line\\)"
        val blocks = MarkdownParser.parse(source)
        assertTrue((blocks.first() as MdBlock.Paragraph).inlines.any { it is MdInline.Strong })
        assertEquals(line, (blocks[1] as MdBlock.CodeBlock).code)
        assertEquals(line, ((blocks.last() as MdBlock.Paragraph).inlines.single() as MdInline.Math).latex)
    }

    @Test fun firstMessageAndMathWithChineseTextArguments() {
        assertTrue(MarkdownParser.parse("普通消息").single() is MdBlock.Paragraph)
        val paragraph = MarkdownParser.parse("共有 \$7\\text{ 个实例}\$。").single() as MdBlock.Paragraph
        assertEquals("7\\text{ 个实例}", paragraph.inlines.filterIsInstance<MdInline.Math>().single().latex)
    }

    @Test fun webMathAndSelectionKeepSource() {
        val p = MarkdownParser.parse("a \\(x^2\\) and \$\$y+1\$\$, " + "$" + "5 and " + "$" + "10").single() as MdBlock.Paragraph
        assertEquals(listOf("x^2", "y+1"), p.inlines.filterIsInstance<MdInline.Math>().map { it.latex })
        assertTrue(MarkdownParser.parse("\\[x^2\\]").single() is MdBlock.MathBlock)
        assertTrue(MarkdownParser.parse("~~~math\nx^2\n~~~").single() is MdBlock.MathBlock)
        val text = androidx.compose.ui.text.buildAnnotatedString {
            append("a ")
            formula("x^2")
            append(" b ")
            formula("x\n+1", true)
        }
        assertEquals("a \$x^2\$ b \$\$x\n+1\$\$", text.withSelectedFormulas().text)
        assertEquals("x^2\$ b ", text.subSequence(3, 10).withSelectedFormulas().text)
    }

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

    @Test fun plainDirectoryMentionsAndExplicitDirectoryLinksStayUnclickable() {
        for (dir in listOf("D:\\", "D:\\projects\\yoke-fixes", "./src", "/srv/yoke/data", "src/", "D:\\docs.md\\", "localhost:8080", "v1:200")) {
            assertNull(dir, FileRefMatcher.inlineFileRef(dir))
        }
        assertNull(FileRefMatcher.linkFileRef("file:///D:/projects/"))
        assertNull(FileRefMatcher.linkFileRef("./src/.."))
        assertEquals("D:/My Project/app.ts:21", FileRefMatcher.inlineFileRef("D:\\My Project\\app.ts:21"))
        assertEquals("./bin/tool:21", FileRefMatcher.inlineFileRef("./bin/tool:21"))
        assertEquals("./bin/tool", FileRefMatcher.linkFileRef("./bin/tool"))
    }

    @Test
    fun backtickLinkDoesNotEmitNestedCodeFileRefAndBareFileAutolinkWorks() {
        val md = """
            See [`library.ts`](file:///D:/yoke/server/local/library/library.ts)
            and [**`cwd-tracker.ts`**](file:///D:/yoke/server/core/workspace/cwd-tracker.ts#L10-L20)
            and bare file:///D:/yoke/server/index.ts#L5-L9 here.
        """.trimIndent()
        val p = MarkdownParser.parse(md).single() as MdBlock.Paragraph
        val links = p.inlines.filterIsInstance<MdInline.Link>()
        assertEquals(
            "D:/yoke/server/local/library/library.ts",
            links[0].fileRef,
        )
        assertNull((links[0].children.single() as MdInline.Code).fileRef)
        assertEquals(
            "D:/yoke/server/core/workspace/cwd-tracker.ts#L10-L20",
            links[1].fileRef,
        )
        val strong = links[1].children.single() as MdInline.Strong
        assertNull((strong.children.single() as MdInline.Code).fileRef)
        assertTrue(
            "Expected bare file:/// autolink with fileRef, got: $links",
            links.size >= 3 && links[2].fileRef == "D:/yoke/server/index.ts#L5-L9",
        )
    }

    @Test
    fun percentDecodingPreservesPlusAndParsesLineRanges() {
        assertEquals("D:/c++/foo.cpp", FileRefMatcher.linkFileRef("file:///D:/c++/foo.cpp"))
        assertEquals("D:/a+b/中文 file.md", FileRefMatcher.linkFileRef("file:///D%3A/a%2Bb/%E4%B8%AD%E6%96%87%20file.md"))
        assertEquals("D:/100%.md", FileRefMatcher.linkFileRef("file:///D:/100%.md"))
        assertEquals("D:/a b/100%.md", FileRefMatcher.linkFileRef("file:///D:/a%20b/100%.md"))

        assertEquals(ParsedFileRef("src/a.ts", 12, null), FileRefMatcher.parseTarget("src/a.ts:12"))
        assertEquals(ParsedFileRef("src/a.ts", 12, 20), FileRefMatcher.parseTarget("src/a.ts:12-20"))
        assertEquals(ParsedFileRef("src/a.ts", 12, null), FileRefMatcher.parseTarget("src/a.ts:12:5"))
        assertEquals(ParsedFileRef("src/a.ts", 12, null), FileRefMatcher.parseTarget("src/a.ts#L12"))
        assertEquals(ParsedFileRef("src/a.ts", 12, 20), FileRefMatcher.parseTarget("src/a.ts#L12-L20"))
        assertEquals(ParsedFileRef("src/a.ts", 12, 20), FileRefMatcher.parseTarget("src/a.ts#12-20"))
        assertEquals(ParsedFileRef("src/a.ts", 12, null), FileRefMatcher.parseTarget("src/a.ts#L12-L12"))
        assertEquals(ParsedFileRef("src/a.ts", 20, null), FileRefMatcher.parseTarget("src/a.ts:20-10"))
        assertEquals(ParsedFileRef("src/a.ts", null, null), FileRefMatcher.parseTarget("src/a.ts:0"))
        assertEquals(ParsedFileRef("D:/a/b.ts", null, null), FileRefMatcher.parseTarget("D:/a/b.ts"))
        assertEquals(ParsedFileRef("D:/a/b.ts", 10, 20), FileRefMatcher.parseTarget("D:/a/b.ts:10-20"))
    }
}
