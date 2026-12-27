package fogsong.yoke.data.model

import org.json.JSONObject

internal data class ContextUsage(val tokens: Long, val window: Long) {
    val ratio: Float get() = if (window > 0) (tokens.toDouble() / window).toFloat().coerceIn(0f, 1f) else 0f

    companion object {
        fun parse(obj: JSONObject?): ContextUsage? {
            obj ?: return null
            val tokens = obj.optLong("tokens", obj.optLong("totalTokens", -1L))
            val window = obj.optLong("window", obj.optLong("maxTokens", -1L))
            if (tokens < 0 || window <= 0) return null
            return ContextUsage(tokens, window)
        }
    }
}

internal data class ThinkingStats(val tokens: Long, val durationMs: Long) {
    companion object {
        fun parse(obj: JSONObject?): ThinkingStats? {
            obj ?: return null
            return ThinkingStats(obj.optLong("tokens", 0L), obj.optLong("durationMs", 0L))
        }
    }
}

internal data class ToolInput(
    val tool: String,
    val filePath: String? = null,
    val oldString: String? = null,
    val newString: String? = null,
) {
    companion object {
        fun parse(obj: JSONObject?): ToolInput? {
            obj ?: return null
            val tool = obj.optString("tool").takeIf { it.isNotBlank() } ?: return null
            return ToolInput(
                tool = tool,
                filePath = obj.optStringOrNull("file_path"),
                oldString = obj.optStringOrNull("old_string"),
                newString = obj.optStringOrNull("new_string"),
            )
        }
    }
}

internal data class SubAgentUsage(val totalTokens: Long, val toolUses: Int, val durationMs: Long) {
    companion object {
        fun parse(obj: JSONObject?): SubAgentUsage? {
            obj ?: return null
            return SubAgentUsage(
                obj.optLong("totalTokens", 0L),
                obj.optInt("toolUses", 0),
                obj.optLong("durationMs", 0L),
            )
        }
    }
}

internal data class SubAgentInfo(
    val taskId: String,
    val description: String,
    val prompt: String? = null,
    val agentType: String? = null,
    val taskType: String? = null,
    val status: String? = null,
    val lastTool: String? = null,
    val usage: SubAgentUsage? = null,
    val durationMs: Long? = null,
    val summary: String? = null,
    val eventCount: Int? = null,
    val events: List<StreamEvent>? = null,
    val liveProgress: List<String>? = null,
    val hasPrompt: Boolean = false,
    val summaryLength: Int? = null,
    val innerEvent: StreamEvent? = null,
) {
    companion object {
        fun parse(obj: JSONObject?): SubAgentInfo? {
            obj ?: return null
            val taskId = obj.optStringOrNull("taskId") ?: return null
            val events = obj.optJSONArray("events")?.let { arr ->
                (0 until arr.length()).mapNotNull { StreamEvent.parse(arr.optJSONObject(it)) }
            }
            val liveProgress = obj.optJSONArray("liveProgress")?.let { arr ->
                (0 until arr.length()).mapNotNull { arr.optString(it).takeIf { s -> s.isNotEmpty() } }
            }
            return SubAgentInfo(
                taskId = taskId,
                description = obj.optString("description"),
                prompt = obj.optStringOrNull("prompt"),
                agentType = obj.optStringOrNull("agentType"),
                taskType = obj.optStringOrNull("taskType"),
                status = obj.optStringOrNull("status"),
                lastTool = obj.optStringOrNull("lastTool"),
                usage = SubAgentUsage.parse(obj.optJSONObject("usage")),
                durationMs = obj.optLongOrNull("durationMs"),
                summary = obj.optStringOrNull("summary"),
                eventCount = obj.optIntOrNull("eventCount"),
                events = events,
                liveProgress = liveProgress,
                hasPrompt = obj.optBoolean("hasPrompt", false),
                summaryLength = obj.optIntOrNull("summaryLength"),
                innerEvent = StreamEvent.parse(obj.optJSONObject("_innerEvent")),
            )
        }
    }
}

internal data class StreamEvent(
    val kind: String,
    val content: String = "",
    val toolName: String? = null,
    val level: NoticeLevel? = null,
    val toolInput: ToolInput? = null,
    val step: Int? = null,
    val contentOffset: Int? = null,
    val toolUseId: String? = null,
    val isMarkdown: Boolean = false,
    val isError: Boolean = false,
    val toolResult: String? = null,
    val toolResultIsMarkdown: Boolean = false,
    val toolResultIsError: Boolean = false,
    val durationMs: Long? = null,
    val startedAt: Long? = null,
    val tokens: Long? = null,
    val subagent: SubAgentInfo? = null,
    val contentLength: Int? = null,
    val bodyLength: Int? = null,
    val resultLength: Int? = null,
) {
    companion object {
        fun parse(obj: JSONObject?): StreamEvent? {
            obj ?: return null
            val kind = obj.optStringOrNull("kind") ?: return null
            return StreamEvent(
                kind = kind,
                content = obj.optString("content"),
                toolName = obj.optStringOrNull("toolName"),
                level = obj.optStringOrNull("level")?.let(NoticeLevel::parse),
                toolInput = ToolInput.parse(obj.optJSONObject("toolInput")),
                step = obj.optIntOrNull("step"),
                contentOffset = obj.optIntOrNull("contentOffset"),
                toolUseId = obj.optStringOrNull("toolUseId"),
                isMarkdown = obj.optBoolean("isMarkdown", false),
                isError = obj.optBoolean("isError", false),
                toolResult = obj.optStringOrNull("toolResult"),
                toolResultIsMarkdown = obj.optBoolean("toolResultIsMarkdown", false),
                toolResultIsError = obj.optBoolean("toolResultIsError", false),
                durationMs = obj.optLongOrNull("durationMs"),
                startedAt = obj.optLongOrNull("startedAt"),
                tokens = obj.optLongOrNull("tokens"),
                subagent = SubAgentInfo.parse(obj.optJSONObject("subagent")),
                contentLength = obj.optIntOrNull("contentLength"),
                bodyLength = obj.optIntOrNull("bodyLength"),
                resultLength = obj.optIntOrNull("resultLength"),
            )
        }
    }
}

internal data class MessageImage(val name: String, val url: String) {
    fun toJson(): JSONObject = JSONObject().put("name", name).put("url", url)

    companion object {
        fun parse(obj: JSONObject?): MessageImage? {
            obj ?: return null
            val url = obj.optStringOrNull("url") ?: return null
            return MessageImage(obj.optString("name", "image"), url)
        }
    }
}

internal data class ForwardRef(
    val messageId: String,
    val fromAgent: String,
    val fromAvatar: String,
    val preview: String,
) {
    companion object {
        fun parse(obj: JSONObject?): ForwardRef? {
            obj ?: return null
            val messageId = obj.optStringOrNull("messageId") ?: return null
            return ForwardRef(
                messageId,
                obj.optString("fromAgent"),
                obj.optString("fromAvatar"),
                obj.optString("preview"),
            )
        }
    }
}

internal data class MessageOrigin(
    val workspaceId: String,
    val name: String,
    val role: String,
    val projectId: String? = null,
) {
    companion object {
        fun parse(obj: JSONObject?): MessageOrigin? {
            obj ?: return null
            val wsId = obj.optStringOrNull("workspaceId") ?: return null
            return MessageOrigin(
                wsId,
                obj.optString("name"),
                obj.optString("role", "panel"),
                obj.optStringOrNull("projectId"),
            )
        }
    }
}

internal data class ChatMessage(
    val id: String,
    val kind: String,
    val agentId: String? = null,
    val content: String = "",
    val timestamp: Long = 0L,
    val status: MessageStatus = MessageStatus.DONE,
    val events: List<StreamEvent> = emptyList(),
    val turnId: String? = null,
    val images: List<MessageImage> = emptyList(),
    val forwardRef: ForwardRef? = null,
    val recipientId: String? = null,
    val queuedFor: String? = null,
    val steering: Boolean = false,
    val from: MessageOrigin? = null,
    val effort: String? = null,
    val fast: Boolean = false,
    val model: String? = null,
    val context: ContextUsage? = null,
    val thinking: ThinkingStats? = null,
    val detail: String? = null,
    val liveThinking: String? = null,
    val liveThinkingSince: Long? = null,
    val widget: PluginWidgetState? = null,
) {
    fun continuesTurn(previous: ChatMessage?): Boolean =
        kind == "agent" && previous?.kind == "agent" && !turnId.isNullOrEmpty() && previous.turnId == turnId

    val isSummary: Boolean get() = detail == "summary"

    companion object {
        fun parse(obj: JSONObject?): ChatMessage? {
            obj ?: return null
            val id = obj.optStringOrNull("id") ?: return null
            return ChatMessage(
                id = id,
                kind = obj.optString("kind", "agent"),
                agentId = obj.optStringOrNull("agentId"),
                content = obj.optString("content"),
                timestamp = obj.optLong("timestamp", 0L),
                status = MessageStatus.parse(obj.optStringOrNull("status")),
                events = obj.optJSONArray("events")?.toObjects(StreamEvent::parse).orEmpty(),
                turnId = obj.optStringOrNull("turnId"),
                images = obj.optJSONArray("images")?.toObjects(MessageImage::parse).orEmpty(),
                forwardRef = ForwardRef.parse(obj.optJSONObject("forwardRef")),
                recipientId = obj.optStringOrNull("recipientId"),
                queuedFor = obj.optStringOrNull("queuedFor"),
                steering = obj.optBoolean("steering", false),
                from = MessageOrigin.parse(obj.optJSONObject("from")),
                effort = obj.optStringOrNull("effort"),
                fast = obj.optBoolean("fast", false),
                model = obj.optStringOrNull("model"),
                context = ContextUsage.parse(obj.optJSONObject("context")),
                thinking = ThinkingStats.parse(obj.optJSONObject("thinking")),
                detail = obj.optStringOrNull("detail"),
                widget = PluginWidgetState.parse(obj.optJSONObject("widget")),
            )
        }
    }
}

internal data class BackgroundTask(
    val id: String,
    val type: String,
    val description: String,
    val since: Long,
) {
    companion object {
        fun parse(obj: JSONObject?): BackgroundTask? {
            obj ?: return null
            val id = obj.optStringOrNull("id") ?: return null
            return BackgroundTask(
                id,
                obj.optString("type", "task"),
                obj.optString("description"),
                obj.optLong("since", 0L),
            )
        }
    }
}

internal data class AgentWake(val at: Long, val reason: String) {
    companion object {
        fun parse(obj: JSONObject?): AgentWake? {
            obj ?: return null
            val at = obj.optLong("at", 0L)
            if (at <= 0L) return null
            return AgentWake(at, obj.optString("reason"))
        }
    }
}

