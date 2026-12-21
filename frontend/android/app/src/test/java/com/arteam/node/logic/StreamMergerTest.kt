package com.arteam.node.logic

import com.arteam.node.data.model.ChatMessage
import com.arteam.node.data.model.MessageStatus
import com.arteam.node.data.model.StreamEvent
import com.arteam.node.logic.StreamMerger
import com.arteam.node.data.model.SubAgentInfo
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class StreamMergerTest {
    @Test
    fun foldsTextAndThinkingDeltasAndAttachesToolResult() {
        val base = ChatMessage(id = "m1", kind = "agent", status = MessageStatus.STREAMING)
        val step1 = StreamMerger.applyEventsToMessage(
            base,
            listOf(
                StreamEvent(kind = "thinking_delta", content = "思考中"),
                StreamEvent(kind = "thinking_delta", content = "…"),
            ),
            clock = { 1000L },
        )
        assertEquals("思考中…", step1.liveThinking)
        assertEquals(1000L, step1.liveThinkingSince)

        val step2 = StreamMerger.applyEventsToMessage(
            step1,
            listOf(
                StreamEvent(kind = "thinking", content = "思考结束", durationMs = 500L),
                StreamEvent(kind = "thinking_tokens", tokens = 120L),
                StreamEvent(kind = "tool_use", toolUseId = "t1", toolName = "Read", content = "**Read** a.kt"),
                StreamEvent(kind = "tool_result", toolUseId = "t1", content = "ok", durationMs = 42L),
                StreamEvent(kind = "text_delta", content = "你好"),
                StreamEvent(kind = "text_delta", content = "世界"),
            ),
        )
        assertNull(step2.liveThinking)
        assertEquals("你好世界", step2.content)
        val think = step2.events.first { it.kind == "thinking" }
        assertEquals(120L, think.tokens)
        val tool = step2.events.first { it.kind == "tool_use" }
        assertEquals("ok", tool.toolResult)
        assertEquals(42L, tool.durationMs)
        assertEquals("Read", StreamMerger.toolNameOf(tool))
        assertEquals("a.kt", StreamMerger.toolSummaryOf(tool))
    }

    @Test
    fun updatesSubagentLifecycleAndDetectsDowngradedSummary() {
        val start = ChatMessage(
            id = "m1",
            kind = "agent",
            status = MessageStatus.STREAMING,
            events = listOf(
                StreamEvent(
                    kind = "subagent_start",
                    subagent = SubAgentInfo(taskId = "sa1", description = "研究代码", status = "running"),
                ),
                StreamEvent(
                    kind = "subagent_progress",
                    subagent = SubAgentInfo(taskId = "sa1", description = "进行中"),
                ),
            ),
        )
        val finished = StreamMerger.applyEventsToMessage(
            start,
            listOf(
                StreamEvent(
                    kind = "subagent_done",
                    subagent = SubAgentInfo(taskId = "sa1", description = "", status = "completed", summary = "完成"),
                ),
            ),
        )
        assertTrue(finished.events.none { it.kind == "subagent_progress" })
        val card = finished.events.first { it.kind == "subagent_start" }.subagent!!
        assertEquals("研究代码", card.description)
        assertEquals("completed", card.status)
        assertEquals("完成", card.summary)

        val existing = listOf(
            ChatMessage(
                id = "m1",
                kind = "agent",
                timestamp = 100L,
                status = MessageStatus.DONE,
                events = listOf(StreamEvent(kind = "tool_use", toolUseId = "t1")),
            ),
        )
        val incoming = listOf(
            ChatMessage(
                id = "m1",
                kind = "agent",
                timestamp = 100L,
                status = MessageStatus.DONE,
                detail = "summary",
                events = listOf(StreamEvent(kind = "tool_use", toolUseId = "t1", resultLength = 10)),
            ),
        )
        val merged = StreamMerger.mergeLatestPage(existing, incoming)
        assertEquals(listOf("m1"), StreamMerger.downgradedMessageIds(existing, merged))
    }
}
