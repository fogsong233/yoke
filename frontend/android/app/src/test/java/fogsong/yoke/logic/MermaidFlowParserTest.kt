package fogsong.yoke.logic

import fogsong.yoke.logic.markdown.FlowDirection
import fogsong.yoke.logic.markdown.MarkdownParser
import fogsong.yoke.logic.markdown.MdBlock
import fogsong.yoke.logic.markdown.MermaidDiagramKind
import fogsong.yoke.logic.markdown.MermaidFlowParser
import fogsong.yoke.logic.markdown.MermaidNodeShape
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.abs

class MermaidFlowParserTest {
    private val chordFlowchart = """
        flowchart TD
            A["1. 读取语境<br/>光标左512字 KV / 右128字 FIM / 本文L2热词 / 括号栈"] --> B["2. 每按一键 (&lt;1ms 音节图)<br/>全拼 + 前缀简拼 + 模糊/错拼 + 英文 + 符号边"]
            B --> C["3. 24.8M ChordLM 增量打分<br/>融合：按键代价 + 模型语义 + L2文档记忆 + 有门控个人记忆"]
            C --> D["4. 滞回防闪烁 & 分段展示<br/>高置信段正常显示，低置信段轻微弱提示"]
            D --> E{"结果对了？"}
            E -- "对了：空格上屏" --> F["5a. 高置信下词预测 + 键盘符号键位高亮<br/>(候选栏绝不塞符号)"]
            E -- "某段错了：一动纠正" --> G["5b. 点错段换词(余段自动重算) / 以词定字 / 长按别再出"]
            G --> F
            F --> H["6. 延迟结算 (~8秒定稿后对比)<br/>只学定稿与回改信号；全删丢弃；粘贴只进本文L2"]
    """.trimIndent()

    @Test
    fun parsesAndLaysOutChordFlowchartWithoutOverlap() {
        val parsed = MermaidFlowParser.parse(chordFlowchart)
        assertNotNull(parsed)
        assertEquals(MermaidDiagramKind.FLOWCHART, parsed!!.kind)
        assertEquals(FlowDirection.TD, parsed.direction)
        assertEquals(listOf("A", "B", "C", "D", "E", "F", "G", "H"), parsed.nodes.map { it.id })
        assertEquals(8, parsed.edges.size)

        val nodeB = parsed.nodes.first { it.id == "B" }
        assertEquals("2. 每按一键 (<1ms 音节图)", nodeB.lines.first())
        val nodeE = parsed.nodes.first { it.id == "E" }
        assertEquals(MermaidNodeShape.DIAMOND, nodeE.shape)

        val edgeEF = parsed.edges.first { it.from == "E" && it.to == "F" }
        val edgeEG = parsed.edges.first { it.from == "E" && it.to == "G" }
        assertEquals("对了：空格上屏", edgeEF.label)
        assertEquals("某段错了：一动纠正", edgeEG.label)

        val layout = MermaidFlowParser.layout(parsed)
        val byId = layout.nodes.associateBy { it.node.id }
        assertEquals(4, byId["E"]!!.rank)
        assertEquals(5, byId["G"]!!.rank)
        assertEquals(6, byId["F"]!!.rank)
        assertEquals(7, byId["H"]!!.rank)

        for (i in layout.nodes.indices) {
            for (j in i + 1 until layout.nodes.size) {
                val a = layout.nodes[i]
                val b = layout.nodes[j]
                val overlapX = abs(a.x - b.x) < (a.width + b.width) / 2f - 1f
                val overlapY = abs(a.y - b.y) < (a.height + b.height) / 2f - 1f
                assertFalse("${a.node.id} overlaps ${b.node.id}", overlapX && overlapY)
            }
        }
    }

    @Test
    fun preprocessesBareFlowchartAndSupportsStateDiagram() {
        val blocks = MarkdownParser.parse(chordFlowchart)
        val code = blocks.singleOrNull() as? MdBlock.CodeBlock
        assertNotNull("Expected bare flowchart to parse as mermaid code block", code)
        assertEquals("mermaid", code!!.language)
        assertTrue(code.closed)

        val state = MermaidFlowParser.parse(
            """
            stateDiagram-v2
                [*] --> Idle
                Idle --> Active : run
                Active --> [*] : stop
            """.trimIndent(),
        )
        assertNotNull(state)
        assertEquals(MermaidDiagramKind.STATE, state!!.kind)
        assertTrue(state.nodes.any { it.shape == MermaidNodeShape.STATE_START })
        assertTrue(state.nodes.any { it.shape == MermaidNodeShape.STATE_END })
        assertNull(MermaidFlowParser.detect("fun main() {}", "kotlin"))
    }
}
