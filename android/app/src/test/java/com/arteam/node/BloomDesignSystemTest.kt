package com.arteam.node

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import com.arteam.node.data.auth.BloomTone
import com.arteam.node.data.model.AgentInfo
import com.arteam.node.data.model.ChatMessage
import com.arteam.node.data.model.MessageStatus
import com.arteam.node.data.model.RunState
import com.arteam.node.data.model.StreamEvent
import com.arteam.node.ui.components.BloomPhase
import com.arteam.node.ui.components.BloomSpriteEngine
import com.arteam.node.ui.components.classifyActivityPhase
import com.arteam.node.ui.theme.bloomPalette
import com.arteam.node.ui.theme.bloomSplicedShape
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class BloomDesignSystemTest {

    @Test
    fun allFourBloomPalettesMatchWebTokensAndSeparateBgFromPane() {
        for (tone in BloomTone.entries) {
            for (dark in listOf(false, true)) {
                val p = bloomPalette(tone, dark)
                assertNotEquals("$tone dark=$dark bg must differ from pane", p.bg, p.pane)
                assertNotEquals("$tone dark=$dark pane must differ from sel", p.pane, p.sel)
                assertNotEquals("$tone dark=$dark ink must differ from bg", p.ink, p.bg)
            }
        }
        val irisLight = bloomPalette(BloomTone.IRIS, dark = false)
        assertEquals(Color(0xFFF0F1FC), irisLight.bg)
        assertEquals(Color(0xFFFFFFFF), irisLight.pane)
        assertEquals(Color(0xFFDCE0FF), irisLight.sel)
        assertEquals(Color(0xFF5050D9), irisLight.accent)

        val jadeDark = bloomPalette(BloomTone.JADE, dark = true)
        assertEquals(Color(0xFF0B1D18), jadeDark.bg)
        assertEquals(Color(0xFF1F2523), jadeDark.pane)
        assertEquals(Color(0xFF34E5C0), jadeDark.accent)
    }

    @Test
    fun spriteEngineGeneratesFiniteContoursForEveryFormPhaseAndTransition() {
        for (formIdx in BloomSpriteEngine.forms.indices) {
            val idle = BloomSpriteEngine.spriteFrames(formIdx, BloomPhase.IDLE)[0]
            for (phase in BloomPhase.entries) {
                val strip = BloomSpriteEngine.spriteFrames(formIdx, phase)
                assertTrue("strip non-empty for $formIdx/$phase", strip.isNotEmpty())
                val sampled = BloomSpriteEngine.sample(strip, 0.37)
                val contours = BloomSpriteEngine.contours(sampled)
                assertTrue("contours non-empty for $formIdx/$phase", contours.isNotEmpty())
                for (coords in contours) {
                    assertTrue("even coordinate count >= 8", coords.size >= 8 && coords.size % 2 == 0)
                    for (v in coords) {
                        assertTrue("finite coord in $formIdx/$phase", v.isFinite())
                    }
                }
                for (t in listOf(0.0, 0.25, 0.5, 0.75, 1.0)) {
                    val blended = BloomSpriteEngine.transition(idle, sampled, t)
                    val bContours = BloomSpriteEngine.contours(blended)
                    assertTrue("transition contours non-empty", bContours.isNotEmpty())
                    for (coords in bContours) {
                        for (v in coords) assertTrue("finite transition coord", v.isFinite())
                    }
                }
            }
        }
        assertEquals(0, BloomSpriteEngine.formIndexFor("Kisara"))
        assertEquals(1, BloomSpriteEngine.formIndexFor("Isla"))
        assertEquals(2, BloomSpriteEngine.formIndexFor("Alice"))
    }

    @Test
    fun classifyActivityPhaseMatchesWebBloomRules() {
        val waitingAgent = AgentInfo(id = "a1", name = "Kisara", model = "gpt", avatar = "", color = "", isDefault = true, state = RunState.WAITING)
        assertEquals(BloomPhase.WAITING, classifyActivityPhase(waitingAgent, null))

        val workingAgent = AgentInfo(id = "a1", name = "Kisara", model = "gpt", avatar = "", color = "", isDefault = true, state = RunState.WORKING)
        val thinkMsg = ChatMessage(id = "m1", kind = "agent", content = "", status = MessageStatus.STREAMING, liveThinking = "hmm")
        assertEquals(BloomPhase.THINKING, classifyActivityPhase(workingAgent, thinkMsg))

        val mcpReadMsg = ChatMessage(
            id = "m2",
            kind = "agent",
            content = "",
            status = MessageStatus.STREAMING,
            events = listOf(StreamEvent(kind = "tool_use", toolName = "mcp__panel__read_issue")),
        )
        assertEquals(BloomPhase.READING, classifyActivityPhase(workingAgent, mcpReadMsg))

        val editMsg = ChatMessage(
            id = "m3",
            kind = "agent",
            content = "",
            status = MessageStatus.STREAMING,
            events = listOf(StreamEvent(kind = "tool_use", toolName = "edit_file")),
        )
        assertEquals(BloomPhase.WRITING, classifyActivityPhase(workingAgent, editMsg))

        val bashMsg = ChatMessage(
            id = "m4",
            kind = "agent",
            content = "",
            status = MessageStatus.STREAMING,
            events = listOf(StreamEvent(kind = "tool_use", toolName = "run_command")),
        )
        assertEquals(BloomPhase.RUNNING, classifyActivityPhase(workingAgent, bashMsg))
    }

    @Test
    fun bloomSplicedShapeComputesOuterAndInnerCorners() {
        val single = bloomSplicedShape(0, 1, outer = 22.dp, inner = 5.dp)
        val first = bloomSplicedShape(0, 3, outer = 22.dp, inner = 5.dp)
        val mid = bloomSplicedShape(1, 3, outer = 22.dp, inner = 5.dp)
        val last = bloomSplicedShape(2, 3, outer = 22.dp, inner = 5.dp)
        assertEquals(single.topStart, single.bottomEnd)
        assertNotEquals(first.topStart, first.bottomStart)
        assertEquals(mid.topStart, mid.bottomEnd)
        assertNotEquals(last.topStart, last.bottomStart)
        assertEquals(first.topStart, last.bottomStart)
    }
}
