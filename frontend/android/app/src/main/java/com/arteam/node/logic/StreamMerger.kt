package com.arteam.node.logic

import com.arteam.node.data.model.ChatMessage
import com.arteam.node.data.model.MessageStatus
import com.arteam.node.data.model.StreamEvent
import com.arteam.node.data.model.SubAgentInfo
import com.arteam.node.data.model.WorkspaceInfo
/**
 * Pure-Kotlin port of frontend/webview/src/state/stream.ts.
 * Folds live streaming deltas, tool results, retries, thinking tokens, and subagent updates
 * into ChatMessage lists so the native UI converges cleanly with the server's stored history.
 */
internal object StreamMerger {
    private val DELTA_KINDS = setOf("text_delta", "thinking_delta")
    private val SUBAGENT_KINDS = setOf("subagent_start", "subagent_progress", "subagent_done")
    private val SETTLED = setOf(MessageStatus.DONE, MessageStatus.ERROR)
    private val BOLD_TOOL_PREFIX = Regex("^\\*\\*([^*]+)\\*\\*")

    data class PendingStreamEvent(
        val workspaceId: String,
        val messageId: String,
        val event: StreamEvent,
    )

    fun applyBatch(workspaces: List<WorkspaceInfo>, batch: List<PendingStreamEvent>): List<WorkspaceInfo> {
        if (batch.isEmpty()) return workspaces
        val byWs = HashMap<String, HashMap<String, MutableList<StreamEvent>>>()
        for (item in batch) {
            val byMsg = byWs.getOrPut(item.workspaceId) { HashMap() }
            byMsg.getOrPut(item.messageId) { ArrayList() }.add(item.event)
        }
        return workspaces.map { ws ->
            val byMsg = byWs[ws.id] ?: return@map ws
            ws.copy(
                messages = ws.messages.map { msg ->
                    val evts = byMsg[msg.id] ?: return@map msg
                    applyEventsToMessage(msg, evts)
                },
            )
        }
    }

    fun applyEventsToMessage(
        message: ChatMessage,
        evts: List<StreamEvent>,
        clock: () -> Long = System::currentTimeMillis,
    ): ChatMessage {
        if (evts.isEmpty()) return message
        val deltas = evts.filter { it.kind in DELTA_KINDS }
        val regular = evts.filter { it.kind !in DELTA_KINDS }

        val textDelta = deltas.asSequence().filter { it.kind == "text_delta" }.joinToString("") { it.content }
        val content = if (textDelta.isNotEmpty()) message.content + textDelta else message.content
        val (liveText, liveSince) = liveThinkingAfter(message, evts, clock)
        val liveChanged = liveText != message.liveThinking || liveSince != message.liveThinkingSince
        if (regular.isEmpty()) {
            return if (textDelta.isNotEmpty() || liveChanged) {
                message.copy(content = content, liveThinking = liveText, liveThinkingSince = liveSince)
            } else {
                message
            }
        }

        val events = message.events.toMutableList()
        for (ev in regular) {
            when {
                ev.kind == "tool_result" && ev.toolUseId != null -> {
                    val idx = events.indexOfFirst { it.kind == "tool_use" && it.toolUseId == ev.toolUseId }
                    if (idx >= 0) {
                        val cur = events[idx]
                        events[idx] = cur.copy(
                            toolResult = ev.content,
                            toolResultIsMarkdown = cur.toolResultIsMarkdown || ev.isMarkdown,
                            toolResultIsError = cur.toolResultIsError || ev.isError,
                            durationMs = ev.durationMs ?: cur.durationMs,
                        )
                        continue
                    }
                }
                ev.kind == "thinking_tokens" -> {
                    var idx = events.lastIndex
                    while (idx >= 0 && events[idx].kind != "thinking") idx--
                    if (idx >= 0 && events[idx].tokens == null) {
                        events[idx] = events[idx].copy(tokens = ev.tokens)
                    }
                    continue
                }
                ev.kind == "retry" -> {
                    val idx = events.indexOfFirst { it.kind == "retry" }
                    if (idx >= 0) {
                        events[idx] = ev.copy(contentOffset = events[idx].contentOffset)
                        continue
                    }
                }
                ev.kind == "subagent_progress" && ev.subagent?.taskId != null -> {
                    val saUpdate = ev.subagent
                    val inner = saUpdate.innerEvent
                    if (inner != null) {
                        val startIdx = events.indexOfFirst {
                            it.kind == "subagent_start" && it.subagent?.taskId == saUpdate.taskId
                        }
                        if (startIdx >= 0) {
                            val start = events[startIdx].subagent!!
                            val updated = if (start.events != null) {
                                start.copy(events = applyInnerEvent(start.events, inner))
                            } else {
                                val (growth, nextProgress) = unloadedGrowth(start.liveProgress, inner)
                                start.copy(
                                    eventCount = (start.eventCount ?: 0) + growth,
                                    liveProgress = nextProgress,
                                )
                            }
                            events[startIdx] = events[startIdx].copy(subagent = updated)
                        }
                        continue
                    }
                    val idx = events.indexOfFirst {
                        it.kind == "subagent_progress" && it.subagent?.taskId == saUpdate.taskId
                    }
                    if (idx >= 0) {
                        events[idx] = ev
                        continue
                    }
                }
                ev.kind == "subagent_done" && ev.subagent?.taskId != null -> {
                    val doneSa = ev.subagent
                    events.removeAll { it.kind == "subagent_progress" && it.subagent?.taskId == doneSa.taskId }
                    val startIdx = events.indexOfFirst {
                        it.kind == "subagent_start" && it.subagent?.taskId == doneSa.taskId
                    }
                    if (startIdx >= 0) {
                        val start = events[startIdx].subagent!!
                        events[startIdx] = events[startIdx].copy(
                            subagent = start.copy(
                                status = doneSa.status ?: start.status,
                                summary = doneSa.summary ?: start.summary,
                                usage = doneSa.usage ?: start.usage,
                                durationMs = doneSa.durationMs ?: start.durationMs,
                                description = start.description.ifEmpty { doneSa.description },
                                agentType = doneSa.agentType ?: start.agentType,
                                prompt = doneSa.prompt ?: start.prompt,
                                eventCount = doneSa.eventCount ?: start.eventCount,
                                events = start.events,
                            ),
                        )
                    }
                }
            }
            events.add(ev)
        }

        return message.copy(
            content = content,
            events = events,
            liveThinking = liveText,
            liveThinkingSince = liveSince,
        )
    }

    private fun liveThinkingAfter(
        message: ChatMessage,
        evts: List<StreamEvent>,
        clock: () -> Long,
    ): Pair<String?, Long?> {
        var text = message.liveThinking
        var since = message.liveThinkingSince
        for (ev in evts) {
            if (ev.kind in SUBAGENT_KINDS) continue
            if (ev.kind != "thinking_delta" || ev.durationMs != null) {
                text = null
                since = null
            } else if (text == null || ev.content.isEmpty()) {
                text = ev.content
                since = clock()
            } else {
                text += ev.content
            }
        }
        return text to since
    }

    private fun unloadedGrowth(
        liveProgress: List<String>?,
        inner: StreamEvent,
    ): Pair<Int, List<String>?> {
        val nid = inner.subagent?.taskId
        if (inner.kind == "tool_result") return 0 to liveProgress
        if (inner.kind == "subagent_progress" && nid != null) {
            if (inner.subagent.innerEvent != null) return 0 to liveProgress
            if (liveProgress?.contains(nid) == true) return 0 to liveProgress
            return 1 to (liveProgress.orEmpty() + nid)
        }
        if (inner.kind == "subagent_done" && nid != null && liveProgress?.contains(nid) == true) {
            return 0 to liveProgress.filter { it != nid }
        }
        return 1 to liveProgress
    }

    private fun applyInnerEvent(existing: List<StreamEvent>, inner: StreamEvent): List<StreamEvent> {
        val events = existing.toMutableList()
        when {
            inner.kind == "tool_result" && inner.toolUseId != null -> {
                val i = events.indexOfFirst { it.kind == "tool_use" && it.toolUseId == inner.toolUseId }
                if (i >= 0) {
                    val cur = events[i]
                    events[i] = cur.copy(
                        toolResult = inner.content,
                        toolResultIsError = cur.toolResultIsError || inner.isError,
                        durationMs = inner.durationMs ?: cur.durationMs,
                    )
                } else {
                    events.add(inner)
                }
            }
            inner.kind == "subagent_progress" && inner.subagent?.taskId != null -> {
                val nid = inner.subagent.taskId
                val nested = inner.subagent.innerEvent
                if (nested != null) {
                    val si = events.indexOfFirst { it.kind == "subagent_start" && it.subagent?.taskId == nid }
                    if (si >= 0) {
                        val child = events[si].subagent!!
                        events[si] = events[si].copy(
                            subagent = child.copy(events = applyInnerEvent(child.events.orEmpty(), nested)),
                        )
                    }
                    return events
                }
                val pi = events.indexOfFirst { it.kind == "subagent_progress" && it.subagent?.taskId == nid }
                if (pi >= 0) events[pi] = inner else events.add(inner)
            }
            inner.kind == "subagent_done" && inner.subagent?.taskId != null -> {
                val nid = inner.subagent.taskId
                events.removeAll { it.kind == "subagent_progress" && it.subagent?.taskId == nid }
                val si = events.indexOfFirst { it.kind == "subagent_start" && it.subagent?.taskId == nid }
                if (si >= 0) {
                    val child = events[si].subagent!!
                    events[si] = events[si].copy(
                        subagent = child.copy(
                            status = inner.subagent.status,
                            summary = inner.subagent.summary,
                            usage = inner.subagent.usage,
                            durationMs = inner.subagent.durationMs,
                        ),
                    )
                }
                events.add(inner)
            }
            else -> events.add(inner)
        }
        return events
    }

    fun mergeDetailEvents(clientEvents: List<StreamEvent>, serverEvents: List<StreamEvent>): List<StreamEvent> {
        if (clientEvents.isEmpty()) return serverEvents
        return serverEvents.map { serverEv ->
            val taskId = serverEv.subagent?.taskId ?: return@map serverEv
            val clientEv = clientEvents.firstOrNull { it.subagent?.taskId == taskId }
            val kept = clientEv?.subagent?.events
            if (!kept.isNullOrEmpty() && kept.size >= transcriptLength(serverEv.subagent)) {
                serverEv.copy(subagent = serverEv.subagent.copy(events = kept))
            } else {
                serverEv
            }
        }
    }

    fun mergeLatestPage(existing: List<ChatMessage>, incoming: List<ChatMessage>): List<ChatMessage> {
        if (incoming.isEmpty()) return incoming
        val incomingIds = incoming.mapTo(HashSet()) { it.id }
        val oldest = incoming.first().timestamp
        val byId = existing.associateBy { it.id }
        val reaches = incoming.first().id in byId
        val retained = if (reaches) {
            existing.filter { it.id !in incomingIds && it.timestamp <= oldest }
        } else {
            emptyList()
        }
        val page = incoming.map { next ->
            val cur = byId[next.id]
            if (cur != null) reconcileMessage(cur, next) else next
        }
        return retained + page
    }

    fun downgradedMessageIds(existing: List<ChatMessage>, merged: List<ChatMessage>): List<String> {
        val hadBodies = existing.filter { !it.isSummary && it.events.isNotEmpty() }.mapTo(HashSet()) { it.id }
        return merged.filter { it.isSummary && it.id in hadBodies }.map { it.id }
    }

    private fun reconcileMessage(cur: ChatMessage, next: ChatMessage): ChatMessage {
        val unchanged = cur.status in SETTLED && cur.status == next.status && sameEvents(cur.events, next.events)
        if (unchanged && !cur.isSummary && cur.events.isNotEmpty()) {
            return next.copy(detail = null, events = cur.events)
        }
        val merged = if (next.events.isNotEmpty()) {
            next.copy(events = mergeDetailEvents(cur.events, next.events))
        } else {
            next
        }
        if (cur.status == MessageStatus.STREAMING && next.status == MessageStatus.STREAMING && cur.liveThinking != null) {
            return merged.copy(liveThinking = cur.liveThinking, liveThinkingSince = cur.liveThinkingSince)
        }
        return merged
    }

    private fun sameEvents(cur: List<StreamEvent>, next: List<StreamEvent>): Boolean {
        if (cur.size != next.size) return false
        for (i in next.indices) {
            val c = cur[i]
            val n = next[i]
            if (c.kind != n.kind) return false
            if (n.kind == "tool_use") {
                val had = c.toolResult != null || c.resultLength != null
                val has = n.toolResult != null || n.resultLength != null
                if (had != has || c.toolResultIsError != n.toolResultIsError) return false
            }
            val nsa = n.subagent
            if (nsa != null) {
                val csa = c.subagent ?: return false
                if (csa.status != nsa.status || transcriptLength(csa) < transcriptLength(nsa)) return false
            }
        }
        return true
    }

    private fun transcriptLength(sa: SubAgentInfo): Int = sa.events?.size ?: sa.eventCount ?: 0

    fun toolNameOf(ev: StreamEvent): String? {
        ev.toolName?.takeIf { it.isNotBlank() }?.let { return it }
        return BOLD_TOOL_PREFIX.find(ev.content)?.groupValues?.get(1)
    }

    fun toolSummaryOf(ev: StreamEvent): String {
        val firstLine = ev.content.lineSequence().firstOrNull().orEmpty().trim()
        val stripped = BOLD_TOOL_PREFIX.replaceFirst(firstLine, "").trim()
        return stripped.ifEmpty { ev.toolInput?.filePath.orEmpty() }
    }
}
