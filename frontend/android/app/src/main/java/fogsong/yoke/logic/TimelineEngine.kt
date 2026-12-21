package fogsong.yoke.logic

import fogsong.yoke.core.UiText
import fogsong.yoke.data.model.ChatMessage
import fogsong.yoke.data.model.MessageOrigin
import fogsong.yoke.data.model.MessageStatus
import fogsong.yoke.data.model.NoticeLevel
import fogsong.yoke.data.model.StreamEvent
import fogsong.yoke.data.model.SubAgentInfo

internal data class MessageSegment(
    val text: String,
    val events: List<StreamEvent>,
)

internal sealed interface TimelineBlock {
    data class Steps(val events: List<StreamEvent>) : TimelineBlock
    data class Banner(val ev: StreamEvent) : TimelineBlock
    data class Action(val ev: StreamEvent, val action: String) : TimelineBlock
    data class SubAgent(val ev: StreamEvent) : TimelineBlock
}

internal data class ActionParts(
    val head: String,
    val quote: String,
    val sessionId: String?,
    val projectId: String?,
    val targetLabel: String,
)

/**
 * 1:1 port of `frontend/webview/src/chat/events.ts` and `frontend/webview/src/chat/messages.tsx` timeline & formatting logic.
 */
internal object TimelineEngine {
    val SUBAGENT_KINDS = setOf("subagent_start", "subagent_progress", "subagent_done")
    val BANNER_KINDS = setOf("compact", "notice", "retry", "error")
    val PANEL_ACTIONS = setOf(
        "start_session",
        "message_session",
        "message_project",
        "stop_session",
        "archive_session",
        "report_progress",
        "finish_task",
    )
    val SCHEDULE_TOOLS = setOf("ScheduleWakeup", "CronCreate", "CronDelete")
    private val FOLDING_LEVELS = setOf("wakeup", "schedule", "skill")
    private const val FOLD_OVER_CHARS = 160

    private val ACTION_LABELS = mapOf(
        "start_session" to "New session",
        "message_session" to "Message",
        "message_project" to "Message to project",
        "stop_session" to "Stopped",
        "archive_session" to "Archived",
        "report_progress" to "Progress to lead",
        "finish_task" to "Task finished",
    )

    private val BANNER_LABELS = mapOf(
        "wakeup" to "Woke up",
        "schedule" to "Scheduled",
        "skill" to "Skill",
        "error" to "Error",
    )

    private val MCP_TOOL_REGEX = Regex("^mcp__(.+?)__(.+)$")
    private val SESSION_ID_REGEX = Regex("\\b(ws-[\\w-]+)")
    private val PROJECT_ID_REGEX = Regex("\\b(proj-[\\w-]+)")
    private val QUOTED_TARGET_REGEX = Regex("\"([^\"]+)\"")
    private val LEADING_BOLD_REGEX = Regex("^\\*\\*[^*]+\\*\\*\\s*")
    private val BACKTICK_REGEX = Regex("`([^`]*)`")
    private val VIEW_IMAGE_PATH_REGEX = Regex("^\\*\\*ViewImage\\*\\* `([^\\r\\n]+)`$")

    fun isSubagentEvent(e: StreamEvent): Boolean = e.kind in SUBAGENT_KINDS
    fun isBannerEvent(e: StreamEvent): Boolean = e.kind in BANNER_KINDS

    fun panelAction(e: StreamEvent): String? {
        if (e.kind != "tool_use") return null
        val tool = e.toolName ?: return null
        if (!tool.startsWith("mcp__panel__")) return null
        val name = tool.removePrefix("mcp__panel__")
        return name.takeIf { it in PANEL_ACTIONS }
    }

    fun actionLabel(action: String): String = ACTION_LABELS[action]?.let(UiText::state) ?: action
    fun bannerLabel(level: String): String? = BANNER_LABELS[level]?.let(UiText::state)

    fun bannerLevelOf(ev: StreamEvent): String = when (ev.kind) {
        "compact" -> "compact"
        "retry" -> "retry"
        "error" -> "error"
        else -> ev.level?.wire ?: "notice"
    }

    fun bannerIconOf(level: String): String = when (level) {
        "compact" -> "compact"
        "retry" -> "refresh"
        "error" -> "error"
        "warning" -> "warning"
        "wakeup", "schedule" -> "alarm"
        "skill" -> "mark"
        else -> "info"
    }

    fun bannerFirstLine(content: String): String {
        val line = content.split('\n').firstOrNull { it.isNotBlank() }.orEmpty()
        val plain = line.replace(Regex("[*_`#>]"), "").trim()
        return if (plain.length > FOLD_OVER_CHARS) plain.take(FOLD_OVER_CHARS - 1) + "…" else plain
    }

    fun bannerFolds(level: String, content: String): Boolean {
        if (level !in FOLDING_LEVELS) return false
        return content.trim().contains('\n') || content.length > FOLD_OVER_CHARS
    }

    fun originLabel(from: MessageOrigin): String = when (from.role) {
        "lead" -> "Lead"
        "panel" -> "Panel · ${from.name}"
        "peer" -> "${from.name} · lead"
        else -> from.name
    }

    fun chipLabelFor(toolName: String): String {
        if (toolName == "ScheduleWakeup") return "Wake-up"
        val mcp = MCP_TOOL_REGEX.find(toolName)
        if (mcp != null) {
            val server = mcp.groupValues[1]
            val tool = mcp.groupValues[2]
            return if (server == "panel") tool else "$server · $tool"
        }
        return toolName
    }

    fun parseActionParts(
        ev: StreamEvent,
        action: String,
        nameOf: (String) -> String? = { null },
    ): ActionParts {
        val lines = ev.content.split('\n')
        val head = lines.firstOrNull().orEmpty()
            .replace(LEADING_BOLD_REGEX, "")
            .replace(BACKTICK_REGEX, "$1")
            .trim()
        val quote = lines.filter { it.startsWith(">") }
            .joinToString("\n") { it.removePrefix(">").removePrefix(" ") }
        val failed = ev.toolResultIsError
        val result = ev.toolResult.orEmpty()
        val searchText = if (failed) head else "$head $result"
        val sessionId = SESSION_ID_REGEX.find(searchText)?.groupValues?.get(1)
        val projectId = PROJECT_ID_REGEX.find(head)?.groupValues?.get(1)
        val cut = head.lastIndexOf(" in ")
        val targetLabel = nameOf(sessionId ?: projectId ?: "")
            ?: ((!failed).let { ok -> if (ok) QUOTED_TARGET_REGEX.find(result)?.groupValues?.get(1) else null })
            ?: if (action == "start_session" && cut > 0) head.substring(0, cut) else head
        return ActionParts(
            head = head,
            quote = quote,
            sessionId = sessionId,
            projectId = projectId,
            targetLabel = targetLabel,
        )
    }

    fun viewImagePath(ev: StreamEvent): String? {
        if (ev.kind != "tool_use" || StreamMerger.toolNameOf(ev) != "ViewImage") return null
        if (ev.content.contains('\n')) return null
        return VIEW_IMAGE_PATH_REGEX.find(ev.content)?.groupValues?.get(1)
    }

    fun formatCharCount(len: Int): String = UiText.characters(len)

    fun formatRunTime(ms: Long): String = when {
        ms < 1000L -> "${ms}ms"
        ms < 60_000L -> {
            val sec = ms / 1000.0
            if (sec < 10.0) String.format(java.util.Locale.US, "%.1fs", sec) else "${ms / 1000}s"
        }
        else -> {
            val sec = ms / 1000L
            "${sec / 60}m ${sec % 60}s"
        }
    }

    fun stepSummary(regular: List<StreamEvent>): String {
        val thinkingCount = regular.count { it.kind == "thinking" }
        val toolCount = regular.count { it.kind == "tool_use" }
        val resultCount = regular.count { it.kind == "tool_result" }
        val errorCount = regular.count { it.kind == "error" }
        val parts = ArrayList<String>(4)
        if (thinkingCount > 0) parts.add(UiText.thinking_label(thinkingCount))
        if (toolCount > 0) parts.add(UiText.toolCalls(toolCount))
        if (resultCount > 0) parts.add(UiText.results(resultCount))
        if (errorCount > 0) parts.add(UiText.errors(errorCount))
        val other = regular.size - thinkingCount - toolCount - resultCount - errorCount
        if (other > 0) parts.add(UiText.otherEvents(other))
        if (parts.isEmpty()) parts.add(UiText.events(regular.size))
        return parts.joinToString(" · ")
    }

    fun stepTools(regular: List<StreamEvent>): List<String> {
        val seen = LinkedHashSet<String>()
        for (e in regular) {
            if (e.kind != "tool_use") continue
            val name = StreamMerger.toolNameOf(e)
            if (!name.isNullOrBlank()) seen.add(name)
        }
        return seen.toList()
    }

    fun foldSubagents(events: List<StreamEvent>): Map<String, StreamEvent> {
        val byTask = LinkedHashMap<String, MutableList<StreamEvent>>()
        for (e in events) {
            val taskId = e.subagent?.taskId ?: continue
            if (!isSubagentEvent(e)) continue
            byTask.getOrPut(taskId) { ArrayList() }.add(e)
        }
        val merged = LinkedHashMap<String, StreamEvent>()
        for ((taskId, parts) in byTask) {
            var folded: StreamEvent? = null
            for (e in parts) {
                if (folded == null || e.kind == "subagent_done" || (e.kind == "subagent_progress" && folded.kind == "subagent_start")) {
                    val prev = folded?.subagent
                    val next = e.subagent!!
                    val maxCount = maxOf(prev?.eventCount ?: 0, next.eventCount ?: 0).takeIf { it > 0 }
                    folded = e.copy(
                        subagent = SubAgentInfo(
                            taskId = next.taskId,
                            description = prev?.description?.ifEmpty { next.description } ?: next.description,
                            prompt = next.prompt ?: prev?.prompt,
                            agentType = next.agentType ?: prev?.agentType,
                            taskType = next.taskType ?: prev?.taskType,
                            status = next.status ?: prev?.status,
                            lastTool = next.lastTool ?: prev?.lastTool,
                            usage = next.usage ?: prev?.usage,
                            durationMs = next.durationMs ?: prev?.durationMs,
                            summary = next.summary ?: prev?.summary,
                            eventCount = maxCount,
                            events = prev?.events ?: next.events,
                            liveProgress = prev?.liveProgress ?: next.liveProgress,
                            hasPrompt = prev?.hasPrompt == true || next.hasPrompt,
                            summaryLength = next.summaryLength ?: prev?.summaryLength,
                        ),
                    )
                }
            }
            if (folded != null) merged[taskId] = folded
        }
        return merged
    }

    fun spawnToolUseIds(events: List<StreamEvent>): Set<String> {
        val ids = HashSet<String>()
        for (e in events) {
            if (e.kind != "subagent_start" || e.toolUseId == null) continue
            val type = e.subagent?.taskType
            if (type == null || type == "local_agent") ids.add(e.toolUseId)
        }
        return ids
    }

    fun timelineBlocks(events: List<StreamEvent>): List<TimelineBlock> {
        val folded = foldSubagents(events)
        val spawns = spawnToolUseIds(events)
        val placed = HashSet<String>()
        val blocks = ArrayList<TimelineBlock>()
        var run = ArrayList<StreamEvent>()

        fun flush() {
            if (run.isNotEmpty()) {
                blocks.add(TimelineBlock.Steps(run))
                run = ArrayList()
            }
        }

        for (e in events) {
            when {
                isSubagentEvent(e) -> {
                    val taskId = e.subagent?.taskId ?: continue
                    if (!placed.add(taskId)) continue
                    flush()
                    folded[taskId]?.let { blocks.add(TimelineBlock.SubAgent(it)) }
                }
                isBannerEvent(e) -> {
                    flush()
                    blocks.add(TimelineBlock.Banner(e))
                }
                panelAction(e) != null -> {
                    flush()
                    blocks.add(TimelineBlock.Action(e, panelAction(e)!!))
                }
                !(e.kind == "tool_use" && e.toolUseId != null && e.toolUseId in spawns) -> {
                    run.add(e)
                }
            }
        }
        flush()
        return blocks
    }

    /**
     * Interleaves `msg.content` and `msg.events` by `contentOffset` exactly like `messages.tsx:1174-1231`.
     * Returns `(segments, liveThinkingSegmentIndex)`.
     */
    fun segmentMessage(msg: ChatMessage): Pair<List<MessageSegment>, Int> {
        val streaming = msg.status == MessageStatus.STREAMING
        val thinkingLive = streaming && msg.liveThinking != null
        val detailEvents = msg.events.filter {
            it.kind != "text" && it.kind != "text_delta" && it.kind != "thinking_delta"
        }
        val body = msg.content
        val segments = ArrayList<MessageSegment>()
        var joinsLastEvents = false

        if (detailEvents.isEmpty()) {
            if (body.isNotEmpty()) segments.add(MessageSegment(body, emptyList()))
        } else {
            val startOffsets = HashMap<String, Int>()
            for (e in detailEvents) {
                val tid = e.subagent?.taskId
                if (e.kind == "subagent_start" && tid != null && e.contentOffset != null) {
                    startOffsets[tid] = e.contentOffset
                }
            }
            val anyOffset = detailEvents.any { it.contentOffset != null }
            val resolved = IdentityHashMapLike<StreamEvent, Int>()
            var last = 0
            for (e in detailEvents) {
                val tid = e.subagent?.taskId
                val own = if (tid != null && startOffsets.containsKey(tid)) startOffsets[tid] else e.contentOffset
                val off = if (!anyOffset) 0 else (own ?: last).coerceIn(0, body.length)
                resolved[e] = off
                last = off
            }
            val uniqueOffsets = detailEvents.map { resolved[it] ?: 0 }.distinct().sorted()
            var prevOff = 0
            for (off in uniqueOffsets) {
                val safeOff = off.coerceIn(prevOff, body.length)
                val text = body.substring(prevOff, safeOff).trim()
                val evtsAtOff = detailEvents.filter { (resolved[it] ?: 0) == off }
                segments.add(MessageSegment(text, evtsAtOff))
                prevOff = safeOff
            }
            val trailing = body.substring(prevOff).trim()
            if (trailing.isNotEmpty() || streaming) {
                segments.add(MessageSegment(trailing, emptyList()))
            }
            joinsLastEvents = body.length == prevOff
        }

        var liveAt = -1
        if (thinkingLive) {
            if (segments.isEmpty()) segments.add(MessageSegment("", emptyList()))
            liveAt = if (joinsLastEvents && segments.size >= 2) segments.size - 2 else segments.size - 1
        }
        return segments to liveAt
    }

    fun runningCall(events: List<StreamEvent>): StreamEvent? {
        for (i in events.lastIndex downTo 0) {
            val e = events[i]
            if (e.kind == "tool_use" && e.startedAt != null && e.toolResult == null && e.resultLength == null && e.durationMs == null) {
                return e
            }
        }
        return null
    }

    fun workInFlight(events: List<StreamEvent>): Boolean = events.any { e ->
        (e.kind == "tool_use" && e.toolResult == null && e.resultLength == null) ||
            (e.kind == "subagent_start" && e.subagent?.status == "running")
    }

    private class IdentityHashMapLike<K : Any, V> {
        private val map = java.util.IdentityHashMap<K, V>()
        operator fun set(k: K, v: V) { map[k] = v }
        operator fun get(k: K): V? = map[k]
    }

    fun longToolBody(text: String, reportedLength: Int) =
        reportedLength > 480 || text.lineSequence().take(10).count() > 9 ||
            text.lineSequence().any { it.length > 160 }

    // Reverse layout measures from the bottom. Keep the step header where it was,
    // or bring it back to the viewport edge if it scrolled out above the user.
    fun collapsedOffset(itemOffset: Int, top: Int, height: Int, collapsed: Int): Int =
        -itemOffset - (height - collapsed).coerceAtLeast(0) + (-top).coerceAtLeast(0)

    fun rawCommand(text: String, name: String?): String {
        val source = if (name == null) text else text.removePrefix("**$name**").trimStart()
        val lines = source.lines()
        val fence = lines.first().takeWhile { it == '\u0060' }
        return if (fence.length >= 3 && lines.size >= 2 && lines.last().trim() == fence)
            lines.subList(1, lines.lastIndex).joinToString("\n")
        else source
    }

    fun commandBody(text: String, name: String?, summary: String): String {
        val heading = text.substringBefore('\n').trim()
        val named = name != null && (heading == name || heading.startsWith("**$name**"))
        if (named && '\n' !in text) return text.removePrefix("**$name**").trimStart()
        return if (named || (summary.isNotBlank() && '\n' in text))
            text.substringAfter('\n', "").trimStart() else text
    }
}
