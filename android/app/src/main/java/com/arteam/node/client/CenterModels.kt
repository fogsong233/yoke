package com.arteam.node.client

import org.json.JSONArray
import org.json.JSONObject

internal enum class RunState(val wire: String) {
    IDLE("idle"),
    WORKING("working"),
    WAITING("waiting"),
    SLEEPING("sleeping");

    companion object {
        fun parse(value: String?) = entries.firstOrNull { it.wire == value } ?: IDLE
    }
}

internal enum class NoticeLevel(val wire: String) {
    INFO("info"),
    NOTICE("notice"),
    WARNING("warning"),
    ERROR("error"),
    SCHEDULE("schedule"),
    WAKEUP("wakeup"),
    SKILL("skill");

    companion object {
        fun parse(value: String?) = entries.firstOrNull { it.wire == value } ?: INFO
    }
}

internal enum class MessageStatus(val wire: String) {
    STREAMING("streaming"),
    DONE("done"),
    ERROR("error"),
    QUEUED("queued");

    companion object {
        fun parse(value: String?) = entries.firstOrNull { it.wire == value } ?: DONE
    }
}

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
) {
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
                queuedFor = obj.optStringOrNull("queuedFor"),
                steering = obj.optBoolean("steering", false),
                from = MessageOrigin.parse(obj.optJSONObject("from")),
                effort = obj.optStringOrNull("effort"),
                fast = obj.optBoolean("fast", false),
                model = obj.optStringOrNull("model"),
                context = ContextUsage.parse(obj.optJSONObject("context")),
                thinking = ThinkingStats.parse(obj.optJSONObject("thinking")),
                detail = obj.optStringOrNull("detail"),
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

internal data class AgentInfo(
    val id: String,
    val name: String,
    val model: String,
    val avatar: String,
    val color: String,
    val isDefault: Boolean = false,
    val busy: Boolean = false,
    val state: RunState = RunState.IDLE,
    val activity: String? = null,
    val effort: String? = null,
    val effortLevels: List<String> = emptyList(),
    val fast: Boolean = false,
    val goal: String? = null,
    val backgroundTasks: List<BackgroundTask> = emptyList(),
    val account: String? = null,
    val context: ContextUsage? = null,
    val wake: AgentWake? = null,
) {
    companion object {
        fun parse(obj: JSONObject?): AgentInfo? {
            obj ?: return null
            val id = obj.optStringOrNull("id") ?: return null
            return AgentInfo(
                id = id,
                name = obj.optString("name", id),
                model = obj.optString("model"),
                avatar = obj.optString("avatar", "✦"),
                color = obj.optString("color", "#8ab4f8"),
                isDefault = obj.optBoolean("isDefault", false),
                busy = obj.optBoolean("busy", false),
                state = RunState.parse(obj.optStringOrNull("state")),
                activity = obj.optStringOrNull("activity"),
                effort = obj.optStringOrNull("effort"),
                effortLevels = obj.optJSONArray("effortLevels")?.toStrings().orEmpty(),
                fast = obj.optBoolean("fast", false),
                goal = obj.optStringOrNull("goal"),
                backgroundTasks = obj.optJSONArray("backgroundTasks")?.toObjects(BackgroundTask::parse).orEmpty(),
                account = obj.optStringOrNull("account"),
                context = ContextUsage.parse(obj.optJSONObject("context")),
                wake = AgentWake.parse(obj.optJSONObject("wake")),
            )
        }
    }
}

internal data class GitInfo(
    val branch: String?,
    val dirty: Int,
    val ahead: Int,
    val behind: Int,
) {
    companion object {
        fun parse(obj: JSONObject?): GitInfo? {
            obj ?: return null
            return GitInfo(
                obj.optStringOrNull("branch"),
                obj.optInt("dirty", 0),
                obj.optInt("ahead", 0),
                obj.optInt("behind", 0),
            )
        }
    }
}

internal data class PrInfo(
    val number: Int,
    val url: String,
    val title: String,
    val state: String,
    val draft: Boolean = false,
    val checks: String? = null,
) {
    companion object {
        fun parse(obj: JSONObject?): PrInfo? {
            obj ?: return null
            val number = obj.optInt("number", 0)
            if (number <= 0) return null
            return PrInfo(
                number,
                obj.optString("url"),
                obj.optString("title"),
                obj.optString("state", "open"),
                obj.optBoolean("draft", false),
                obj.optStringOrNull("checks"),
            )
        }
    }
}

internal data class ProjectLink(
    val projectId: String,
    val role: String,
    val isolated: Boolean = false,
    val unreported: Boolean = false,
) {
    companion object {
        fun parse(obj: JSONObject?): ProjectLink? {
            obj ?: return null
            val projectId = obj.optStringOrNull("projectId") ?: return null
            return ProjectLink(
                projectId,
                obj.optString("role", "worker"),
                obj.optBoolean("isolated", false),
                obj.optBoolean("unreported", false),
            )
        }
    }
}

internal data class WorkspaceInfo(
    val id: String,
    val name: String,
    val project: String,
    val hostId: String,
    val portable: Boolean = false,
    val cwd: String = "",
    val git: GitInfo? = null,
    val pr: PrInfo? = null,
    val agents: List<AgentInfo> = emptyList(),
    val messages: List<ChatMessage> = emptyList(),
    val createdAt: Long = 0L,
    val lastMessageAt: Long? = null,
    val archivedAt: Long? = null,
    val projectLink: ProjectLink? = null,
    val awaitsUser: Boolean = false,
    val task: Boolean = false,
    val unread: Int = 0,
    val hasMore: Boolean = false,
    val messagesLoaded: Boolean = false,
    val loadingOlder: Boolean = false,
) {
    val isArchived: Boolean get() = archivedAt != null && archivedAt > 0L
    val isBusy: Boolean get() = agents.any { it.busy || it.state == RunState.WORKING }
    val defaultAgent: AgentInfo? get() = agents.firstOrNull { it.isDefault } ?: agents.firstOrNull()
    val sortTimestamp: Long get() = lastMessageAt ?: createdAt

    companion object {
        fun parse(obj: JSONObject?): WorkspaceInfo? {
            obj ?: return null
            val id = obj.optStringOrNull("id") ?: return null
            return WorkspaceInfo(
                id = id,
                name = obj.optString("name", id),
                project = obj.optString("project"),
                hostId = obj.optString("hostId", "local"),
                portable = obj.optBoolean("portable", false),
                cwd = obj.optString("cwd"),
                git = GitInfo.parse(obj.optJSONObject("git")),
                pr = PrInfo.parse(obj.optJSONObject("pr")),
                agents = obj.optJSONArray("agents")?.toObjects(AgentInfo::parse).orEmpty(),
                messages = obj.optJSONArray("messages")?.toObjects(ChatMessage::parse).orEmpty(),
                createdAt = obj.optLong("createdAt", 0L),
                lastMessageAt = obj.optLongOrNull("lastMessageAt"),
                archivedAt = obj.optLongOrNull("archivedAt"),
                projectLink = ProjectLink.parse(obj.optJSONObject("projectLink")),
                awaitsUser = obj.optBoolean("awaitsUser", false),
                task = obj.optBoolean("task", false),
                unread = obj.optInt("unread", 0),
                hasMore = obj.optBoolean("hasMore", false),
                messagesLoaded = obj.optBoolean("messagesLoaded", false),
            )
        }
    }
}

internal data class ObjectiveTask(
    val id: String,
    val text: String,
    val state: String,
    val session: String? = null,
) {
    companion object {
        fun parse(obj: JSONObject?): ObjectiveTask? {
            obj ?: return null
            val id = obj.optStringOrNull("id") ?: return null
            return ObjectiveTask(id, obj.optString("text"), obj.optString("state", "todo"), obj.optStringOrNull("session"))
        }
    }
}

internal data class ObjectiveDecision(
    val id: String,
    val question: String,
    val outcome: String? = null,
) {
    companion object {
        fun parse(obj: JSONObject?): ObjectiveDecision? {
            obj ?: return null
            val id = obj.optStringOrNull("id") ?: return null
            return ObjectiveDecision(id, obj.optString("question"), obj.optStringOrNull("outcome"))
        }
    }
}

internal data class ObjectiveInfo(
    val id: String,
    val area: String = "",
    val title: String = "",
    val goal: String = "",
    val status: String = "active",
    val priority: String = "normal",
    val reason: String? = null,
    val context: String? = null,
    val contextCommit: String? = null,
    val dependsOn: List<String> = emptyList(),
    val tasks: List<ObjectiveTask> = emptyList(),
    val decisions: List<ObjectiveDecision> = emptyList(),
    val notes: String? = null,
    val updatedAt: Long = 0L,
    val archived: Boolean = false,
    val error: String? = null,
) {
    companion object {
        fun parse(obj: JSONObject?): ObjectiveInfo? {
            obj ?: return null
            val id = obj.optStringOrNull("id") ?: return null
            val error = obj.optStringOrNull("error")
            if (error != null) {
                return ObjectiveInfo(id = id, title = id, archived = obj.optBoolean("archived", false), error = error)
            }
            return ObjectiveInfo(
                id = id,
                area = obj.optString("area"),
                title = obj.optString("title", id),
                goal = obj.optString("goal"),
                status = obj.optString("status", "active"),
                priority = obj.optString("priority", "normal"),
                reason = obj.optStringOrNull("reason"),
                context = obj.optStringOrNull("context"),
                contextCommit = obj.optStringOrNull("contextCommit"),
                dependsOn = obj.optJSONArray("dependsOn")?.toStrings().orEmpty(),
                tasks = obj.optJSONArray("tasks")?.toObjects(ObjectiveTask::parse).orEmpty(),
                decisions = obj.optJSONArray("decisions")?.toObjects(ObjectiveDecision::parse).orEmpty(),
                notes = obj.optStringOrNull("notes"),
                updatedAt = obj.optLong("updatedAt", 0L),
                archived = obj.optBoolean("archived", false),
            )
        }
    }
}

internal data class IssueInfo(
    val id: String,
    val state: String,
    val evidence: String? = null,
    val tags: List<String> = emptyList(),
    val text: String = "",
    val commit: String? = null,
    val objectives: List<String> = emptyList(),
) {
    companion object {
        fun parse(obj: JSONObject?): IssueInfo? {
            obj ?: return null
            val id = obj.optStringOrNull("id") ?: return null
            return IssueInfo(
                id,
                obj.optString("state", "open"),
                obj.optStringOrNull("evidence"),
                obj.optJSONArray("tags")?.toStrings().orEmpty(),
                obj.optString("text"),
                obj.optStringOrNull("commit"),
                obj.optJSONArray("objectives")?.toStrings().orEmpty(),
            )
        }
    }
}

internal data class IssueGroupInfo(
    val id: String,
    val title: String,
    val notes: String? = null,
    val objectives: List<String> = emptyList(),
    val issues: List<IssueInfo> = emptyList(),
) {
    companion object {
        fun parse(obj: JSONObject?): IssueGroupInfo? {
            obj ?: return null
            val id = obj.optStringOrNull("id") ?: return null
            return IssueGroupInfo(
                id,
                obj.optString("title", id),
                obj.optStringOrNull("notes"),
                obj.optJSONArray("objectives")?.toStrings().orEmpty(),
                obj.optJSONArray("issues")?.toObjects(IssueInfo::parse).orEmpty(),
            )
        }
    }
}

internal data class IssueModuleInfo(
    val id: String,
    val title: String,
    val notes: String? = null,
    val objectives: List<String> = emptyList(),
    val issues: List<IssueInfo> = emptyList(),
    val groups: List<IssueGroupInfo> = emptyList(),
    val updatedAt: Long = 0L,
    val error: String? = null,
) {
    companion object {
        fun parse(obj: JSONObject?): IssueModuleInfo? {
            obj ?: return null
            val id = obj.optStringOrNull("id") ?: return null
            val error = obj.optStringOrNull("error")
            if (error != null) return IssueModuleInfo(id = id, title = id, error = error)
            return IssueModuleInfo(
                id,
                obj.optString("title", id),
                obj.optStringOrNull("notes"),
                obj.optJSONArray("objectives")?.toStrings().orEmpty(),
                obj.optJSONArray("issues")?.toObjects(IssueInfo::parse).orEmpty(),
                obj.optJSONArray("groups")?.toObjects(IssueGroupInfo::parse).orEmpty(),
                obj.optLong("updatedAt", 0L),
            )
        }
    }
}

internal data class ProjectInfo(
    val id: String,
    val name: String,
    val root: String,
    val hostId: String? = null,
    val leadWorkspaceId: String? = null,
    val createdAt: Long = 0L,
    val archivedAt: Long? = null,
    val objectives: List<ObjectiveInfo> = emptyList(),
    val taskProject: Boolean = false,
) {
    val isArchived: Boolean get() = archivedAt != null && archivedAt > 0L

    companion object {
        fun parse(obj: JSONObject?): ProjectInfo? {
            obj ?: return null
            val id = obj.optStringOrNull("id") ?: return null
            return ProjectInfo(
                id = id,
                name = obj.optString("name", id),
                root = obj.optString("root"),
                hostId = obj.optStringOrNull("hostId"),
                leadWorkspaceId = obj.optStringOrNull("leadWorkspaceId"),
                createdAt = obj.optLong("createdAt", 0L),
                archivedAt = obj.optLongOrNull("archivedAt"),
                objectives = obj.optJSONArray("objectives")?.toObjects(ObjectiveInfo::parse).orEmpty(),
                taskProject = obj.optBoolean("taskProject", false),
            )
        }
    }
}

internal data class QuotaWindow(val utilization: Double, val resetsAt: Long) {
    companion object {
        fun parse(obj: JSONObject?): QuotaWindow? {
            obj ?: return null
            return QuotaWindow(obj.optDouble("utilization", 0.0), obj.optLong("resetsAt", 0L))
        }
    }
}

internal data class QuotaCredits(val remaining: Double, val total: Double, val resetsAt: Long? = null) {
    companion object {
        fun parse(obj: JSONObject?): QuotaCredits? {
            obj ?: return null
            return QuotaCredits(
                obj.optDouble("remaining", 0.0),
                obj.optDouble("total", 0.0),
                obj.optLongOrNull("resetsAt"),
            )
        }
    }
}

internal data class QuotaEntry(
    val label: String,
    val source: String? = null,
    val credits: QuotaCredits? = null,
    val fiveHour: QuotaWindow? = null,
    val sevenDay: QuotaWindow? = null,
    val fetchedAt: Long = 0L,
) {
    companion object {
        fun parse(obj: JSONObject?): QuotaEntry? {
            obj ?: return null
            return QuotaEntry(
                obj.optString("label", "Quota"),
                obj.optStringOrNull("source"),
                QuotaCredits.parse(obj.optJSONObject("credits")),
                QuotaWindow.parse(obj.optJSONObject("fiveHour")),
                QuotaWindow.parse(obj.optJSONObject("sevenDay")),
                obj.optLong("fetchedAt", 0L),
            )
        }
    }
}

internal data class DeviceMetrics(val cpuUsage: Double, val memTotal: Long, val memUsed: Long) {
    companion object {
        fun parse(obj: JSONObject?): DeviceMetrics? {
            obj ?: return null
            val total = obj.optLong("memTotal", 0L)
            if (total <= 0L) return null
            return DeviceMetrics(obj.optDouble("cpuUsage", 0.0), total, obj.optLong("memUsed", 0L))
        }
    }
}

internal data class SystemStatus(
    val osName: String = "",
    val osArch: String = "",
    val cpuModel: String = "",
    val cpuCores: Int = 0,
    val cpuUsage: Double = 0.0,
    val memTotal: Long = 0L,
    val memUsed: Long = 0L,
    val uptime: Long = 0L,
    val hostname: String = "",
    val quota: List<QuotaEntry> = emptyList(),
) {
    companion object {
        fun parse(obj: JSONObject?): SystemStatus? {
            obj ?: return null
            return SystemStatus(
                osName = obj.optString("osName"),
                osArch = obj.optString("osArch"),
                cpuModel = obj.optString("cpuModel"),
                cpuCores = obj.optInt("cpuCores", 0),
                cpuUsage = obj.optDouble("cpuUsage", 0.0),
                memTotal = obj.optLong("memTotal", 0L),
                memUsed = obj.optLong("memUsed", 0L),
                uptime = obj.optLong("uptime", 0L),
                hostname = obj.optString("hostname"),
                quota = obj.optJSONArray("quota")?.toObjects(QuotaEntry::parse).orEmpty(),
            )
        }
    }
}

internal data class ModelOption(
    val id: String,
    val label: String,
    val backend: String,
    val effortLevels: List<String> = emptyList(),
    val effort: String? = null,
    val defaultEffort: String? = null,
) {
    companion object {
        fun parse(obj: JSONObject?): ModelOption? {
            obj ?: return null
            val id = obj.optStringOrNull("id") ?: return null
            return ModelOption(
                id = id,
                label = obj.optString("label", id),
                backend = obj.optString("backend", "codex"),
                effortLevels = obj.optJSONArray("effortLevels")?.toStrings().orEmpty(),
                effort = obj.optStringOrNull("effort"),
                defaultEffort = obj.optStringOrNull("defaultEffort"),
            )
        }
    }
}

internal data class CommandInfo(
    val name: String,
    val description: String = "",
    val argumentHint: String = "",
    val aliases: List<String> = emptyList(),
) {
    companion object {
        fun parse(obj: JSONObject?): CommandInfo? {
            obj ?: return null
            val name = obj.optStringOrNull("name") ?: return null
            return CommandInfo(
                name,
                obj.optString("description"),
                obj.optString("argumentHint"),
                obj.optJSONArray("aliases")?.toStrings().orEmpty(),
            )
        }
    }
}

internal data class AgentPreset(val name: String, val avatar: String, val color: String) {
    companion object {
        fun parse(obj: JSONObject?): AgentPreset? {
            obj ?: return null
            val name = obj.optStringOrNull("name") ?: return null
            return AgentPreset(name, obj.optString("avatar", "✦"), obj.optString("color", "#8ab4f8"))
        }
    }
}

internal data class HostInfo(
    val id: String,
    val label: String,
    val type: String,
    val connected: Boolean,
    val metrics: DeviceMetrics? = null,
    val commands: List<CommandInfo> = emptyList(),
    val accounts: List<String> = emptyList(),
    val defaultAccount: String? = null,
    val quota: List<QuotaEntry> = emptyList(),
    val models: List<ModelOption> = emptyList(),
    val taskChat: Boolean = false,
    val codexOnly: Boolean = false,
    val pdfImages: Boolean = false,
) {
    fun availableModels(globalModels: List<ModelOption>): List<ModelOption> {
        val base = models.ifEmpty { globalModels }
        return if (codexOnly) base.filter { it.backend == "codex" } else base
    }

    companion object {
        fun parse(obj: JSONObject?): HostInfo? {
            obj ?: return null
            val id = obj.optStringOrNull("id") ?: return null
            return HostInfo(
                id = id,
                label = obj.optString("label", id),
                type = obj.optString("type", "remote"),
                connected = obj.optBoolean("connected", false),
                metrics = DeviceMetrics.parse(obj.optJSONObject("metrics")),
                commands = obj.optJSONArray("commands")?.toObjects(CommandInfo::parse).orEmpty(),
                accounts = obj.optJSONArray("accounts")?.toStrings().orEmpty(),
                defaultAccount = obj.optStringOrNull("defaultAccount"),
                quota = obj.optJSONArray("quota")?.toObjects(QuotaEntry::parse).orEmpty(),
                models = obj.optJSONArray("models")?.toObjects(ModelOption::parse).orEmpty(),
                taskChat = obj.optBoolean("taskChat", false),
                codexOnly = obj.optBoolean("codexOnly", false),
                pdfImages = obj.optBoolean("pdfImages", false),
            )
        }
    }
}

internal data class SearchHit(
    val workspaceId: String,
    val workspaceName: String,
    val messageId: String,
    val timestamp: Long,
    val snippet: String,
) {
    companion object {
        fun parse(obj: JSONObject?): SearchHit? {
            obj ?: return null
            val wsId = obj.optStringOrNull("workspaceId") ?: return null
            return SearchHit(
                wsId,
                obj.optString("workspaceName", wsId),
                obj.optString("messageId"),
                obj.optLong("timestamp", 0L),
                obj.optString("snippet"),
            )
        }
    }
}

internal data class RegisteredNode(
    val id: String,
    val label: String?,
    val source: String,
    val createdAt: Long?,
    val connected: Boolean,
) {
    companion object {
        fun parse(obj: JSONObject?): RegisteredNode? {
            obj ?: return null
            val id = obj.optStringOrNull("id") ?: return null
            return RegisteredNode(
                id,
                obj.optStringOrNull("label"),
                obj.optString("source", "dynamic"),
                obj.optLongOrNull("createdAt"),
                obj.optBoolean("connected", false),
            )
        }
    }
}

internal data class IssuedNodeCredentials(
    val id: String,
    val label: String?,
    val token: String,
    val createdAt: Long,
)

internal data class RemoteSettingsGroup(
    val section: String,
    val name: String? = null,
    val values: Map<String, Any?> = emptyMap(),
) {
    fun key(): String = "$section\u0000${name.orEmpty()}"

    companion object {
        fun parse(obj: JSONObject?): RemoteSettingsGroup? {
            obj ?: return null
            val section = obj.optStringOrNull("section") ?: return null
            val valuesObj = obj.optJSONObject("values")
            val map = linkedMapOf<String, Any?>()
            if (valuesObj != null) {
                val keys = valuesObj.keys()
                while (keys.hasNext()) {
                    val k = keys.next()
                    val v = valuesObj.opt(k)
                    map[k] = if (v == null || v === JSONObject.NULL) null else v
                }
            }
            return RemoteSettingsGroup(section, obj.optStringOrNull("name"), map)
        }
    }
}

internal data class RemoteSettingsSnapshot(
    val version: String,
    val groups: List<RemoteSettingsGroup>,
) {
    fun group(section: String, name: String? = null): RemoteSettingsGroup? =
        groups.firstOrNull { it.section == section && it.name == name }

    companion object {
        fun parse(obj: JSONObject): RemoteSettingsSnapshot {
            val version = obj.optString("version")
            val groups = obj.optJSONArray("groups")?.toObjects(RemoteSettingsGroup::parse).orEmpty()
            return RemoteSettingsSnapshot(version, groups)
        }
    }
}

internal data class RemoteSurfaceInfo(
    val id: String,
    val hostId: String,
    val kind: String,
    val title: String,
    val width: Int,
    val height: Int,
    val available: Boolean,
    val controlMode: String,
    val leaseHolder: String? = null,
    val leaseId: String? = null,
    val leaseExpiresAt: Long? = null,
) {
    companion object {
        fun parse(obj: JSONObject?): RemoteSurfaceInfo? {
            obj ?: return null
            val id = obj.optStringOrNull("id") ?: return null
            val lease = obj.optJSONObject("lease")
            return RemoteSurfaceInfo(
                id = id,
                hostId = obj.optString("hostId"),
                kind = obj.optString("kind", "desktop"),
                title = obj.optString("title", id),
                width = obj.optInt("width", 0),
                height = obj.optInt("height", 0),
                available = obj.optBoolean("available", false),
                controlMode = obj.optString("controlMode", "idle"),
                leaseHolder = lease?.optStringOrNull("holder") ?: obj.optStringOrNull("leaseHolder"),
                leaseId = lease?.optStringOrNull("leaseId"),
                leaseExpiresAt = lease?.optLongOrNull("expiresAt") ?: obj.optLongOrNull("leaseExpiresAt"),
            )
        }
    }
}

internal data class SurfaceOverlayItem(
    val action: String,
    val label: String,
    val rectX: Float? = null,
    val rectY: Float? = null,
    val rectW: Float? = null,
    val rectH: Float? = null,
    val pointX: Float? = null,
    val pointY: Float? = null,
    val endX: Float? = null,
    val endY: Float? = null,
    val timestamp: Long = System.currentTimeMillis(),
) {
    companion object {
        fun parse(obj: JSONObject?): SurfaceOverlayItem? {
            obj ?: return null
            val rect = obj.optJSONObject("rect")
            val point = obj.optJSONObject("point")
            val end = obj.optJSONObject("endPoint")
            return SurfaceOverlayItem(
                action = obj.optString("action", "tap"),
                label = obj.optString("label"),
                rectX = rect?.optDouble("x")?.toFloat(),
                rectY = rect?.optDouble("y")?.toFloat(),
                rectW = rect?.optDouble("w")?.toFloat(),
                rectH = rect?.optDouble("h")?.toFloat(),
                pointX = point?.optDouble("x")?.toFloat(),
                pointY = point?.optDouble("y")?.toFloat(),
                endX = end?.optDouble("x")?.toFloat(),
                endY = end?.optDouble("y")?.toFloat(),
                timestamp = obj.optLong("timestamp", System.currentTimeMillis()),
            )
        }
    }
}

internal data class DirEntryItem(
    val name: String,
    val isDir: Boolean,
    val size: Long = 0L,
) {
    companion object {
        fun parse(obj: JSONObject?): DirEntryItem? {
            obj ?: return null
            val name = obj.optStringOrNull("name") ?: return null
            val isDir = if (obj.has("dir")) obj.optBoolean("dir", false)
            else obj.optString("type", "file") in setOf("dir", "directory")
            return DirEntryItem(name, isDir, obj.optLong("size", 0L))
        }
    }
}

internal data class FileViewResult(
    val path: String,
    val kind: String,
    val isDirectory: Boolean,
    val entries: List<DirEntryItem> = emptyList(),
    val content: String? = null,
    val truncated: Boolean = false,
    val binary: Boolean = false,
    val isImage: Boolean = false,
    val size: Long = 0L,
    val totalLines: Int = 0,
    val error: String? = null,
)

internal data class GitChangedFile(
    val path: String,
    val status: String,
    val oldPath: String? = null,
    val added: Int? = null,
    val removed: Int? = null,
) {
    val isUntracked: Boolean get() = status == "untracked"

    val statusLetter: String
        get() = when (status.lowercase()) {
            "added", "a" -> "A"
            "deleted", "d" -> "D"
            "renamed", "r" -> "R"
            "untracked", "u" -> "U"
            else -> "M"
        }

    companion object {
        fun parse(obj: JSONObject?): GitChangedFile? {
            obj ?: return null
            val path = obj.optStringOrNull("path") ?: return null
            val added = obj.optIntOrNull("added") ?: obj.optIntOrNull("additions")
            val removed = obj.optIntOrNull("removed") ?: obj.optIntOrNull("deletions")
            return GitChangedFile(
                path = path,
                status = obj.optString("status", "modified"),
                oldPath = obj.optStringOrNull("oldPath"),
                added = added,
                removed = removed,
            )
        }
    }
}

internal data class GitChangesResult(
    val against: String,
    val files: List<GitChangedFile>,
    val truncated: Boolean = false,
)

internal data class CenterUiState(
    val connected: Boolean = false,
    val initialized: Boolean = false,
    val initCount: Int = 0,
    val authRequired: Boolean = false,
    val authError: String? = null,
    val authChecking: Boolean = false,
    val managedCenter: Boolean = false,
    val centerOrigin: String? = null,
    val workspaces: List<WorkspaceInfo> = emptyList(),
    val projects: List<ProjectInfo> = emptyList(),
    val issues: Map<String, List<IssueModuleInfo>> = emptyMap(),
    val hosts: List<HostInfo> = emptyList(),
    val presets: List<AgentPreset> = emptyList(),
    val models: List<ModelOption> = emptyList(),
    val refreshingModels: Set<String> = emptySet(),
    val commands: List<CommandInfo> = emptyList(),
    val accounts: List<String> = emptyList(),
    val defaultAccount: String? = null,
    val systemStatus: SystemStatus? = null,
    val archiveAfterDays: Int = 0,
    val searchQuery: String = "",
    val searchResults: List<SearchHit> = emptyList(),
    val dirHostId: String? = null,
    val dirPrefix: String = "",
    val dirSuggestions: List<String> = emptyList(),
    val lastError: String? = null,
    val surfaces: List<RemoteSurfaceInfo> = emptyList(),
    val activeSurfaceId: String? = null,
    val activeSurfaceHostId: String? = null,
    val surfaceFrameBytes: ByteArray? = null,
    val surfaceFrameSeq: Long = 0L,
    val surfaceFrameWidth: Int = 0,
    val surfaceFrameHeight: Int = 0,
    val surfaceFrameTier: String = "server",
    val surfaceGeometryEpoch: Long = 0L,
    val surfaceOverlays: List<SurfaceOverlayItem> = emptyList(),
    val surfaceError: String? = null,
) {
    fun workspaceById(id: String?): WorkspaceInfo? = id?.let { target -> workspaces.firstOrNull { it.id == target } }
    fun projectById(id: String?): ProjectInfo? = id?.let { target -> projects.firstOrNull { it.id == target } }
    fun hostById(id: String?): HostInfo? = id?.let { target -> hosts.firstOrNull { it.id == target } }
}

// --- Safe JSON helpers ---

internal fun JSONObject.optStringOrNull(key: String): String? {
    if (!has(key) || isNull(key)) return null
    val value = opt(key)
    return if (value is String && value.isNotEmpty()) value else null
}

internal fun JSONObject.optLongOrNull(key: String): Long? {
    if (!has(key) || isNull(key)) return null
    val value = opt(key)
    return when (value) {
        is Number -> value.toLong()
        is String -> value.toLongOrNull()
        else -> null
    }
}

internal fun JSONObject.optIntOrNull(key: String): Int? {
    if (!has(key) || isNull(key)) return null
    val value = opt(key)
    return when (value) {
        is Number -> value.toInt()
        is String -> value.toIntOrNull()
        else -> null
    }
}

internal fun <T> JSONArray.toObjects(mapper: (JSONObject?) -> T?): List<T> {
    val result = ArrayList<T>(length())
    for (i in 0 until length()) {
        mapper(optJSONObject(i))?.let(result::add)
    }
    return result
}

internal fun JSONArray.toStrings(): List<String> {
    val result = ArrayList<String>(length())
    for (i in 0 until length()) {
        val value = opt(i)
        if (value is String && value.isNotEmpty()) result.add(value)
    }
    return result
}
