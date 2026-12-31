package fogsong.yoke.data.model

import org.json.JSONObject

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
    val backend: String? = null,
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
                backend = obj.optStringOrNull("backend"),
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

internal data class WorktreeEntry(
    val path: String,
    val branch: String?,
    val dirty: Int = 0,
    val ahead: Int = 0,
    val behind: Int = 0,
    val current: Boolean = false,
) {
    companion object {
        fun parse(obj: JSONObject?): WorktreeEntry? {
            obj ?: return null
            val path = obj.optStringOrNull("path") ?: return null
            return WorktreeEntry(
                path = path,
                branch = obj.optStringOrNull("branch"),
                dirty = obj.optInt("dirty", 0),
                ahead = obj.optInt("ahead", 0),
                behind = obj.optInt("behind", 0),
                current = obj.optBoolean("current", false),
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
    val view: WorkspaceView? = null,
    val libraryHostId: String? = null,
) {
    val recordHostId: String? get() = libraryHostId ?: hostId.takeIf { portable }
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
                libraryHostId = obj.optStringOrNull("libraryHostId"),
                cwd = obj.optString("cwd"),
                git = GitInfo.parse(obj.optJSONObject("git")),
                pr = PrInfo.parse(obj.optJSONObject("pr")),
                agents = obj.optJSONArray("agents")?.toObjects(AgentInfo::parse).orEmpty(),
                messages = obj.optJSONArray("messages")?.toObjects(ChatMessage::parse).orEmpty(),
                createdAt = obj.optLong("createdAt", 0L),
                lastMessageAt = obj.optLongOrNull("lastMessageAt"),
                archivedAt = obj.optLongOrNull("archivedAt"),
                projectLink = ProjectLink.parse(obj.optJSONObject("projectLink")),
                view = WorkspaceView.parse(obj.optJSONObject("view")),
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

internal data class ProjectFolder(val hostId: String, val path: String) {
    companion object {
        fun parse(obj: JSONObject?): ProjectFolder? {
            obj ?: return null
            val hostId = obj.optStringOrNull("hostId") ?: return null
            val path = obj.optStringOrNull("path") ?: return null
            return ProjectFolder(hostId, path)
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
    val folders: List<ProjectFolder> = emptyList(),
    val libraryHostId: String? = null,
) {
    val allFolders: List<ProjectFolder>
        get() = if (root.isEmpty()) emptyList() else listOf(ProjectFolder(hostId ?: "local", root)) + folders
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
                folders = obj.optJSONArray("folders")?.toObjects(ProjectFolder::parse).orEmpty(),
                libraryHostId = obj.optStringOrNull("libraryHostId"),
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
    val harness: String? = null,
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
                harness = obj.optStringOrNull("harness"),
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
    val peerPool: Boolean = false,
    val peerMedia: Boolean = false,
    val shares: List<SharedFolder> = emptyList(),
    val modelsAdvertised: Boolean = false,
) {
    fun availableModels(globalModels: List<ModelOption>): List<ModelOption> {
        val base = if (modelsAdvertised || models.isNotEmpty()) models else globalModels
        return if (codexOnly) base.filter { it.backend == "codex" } else base
    }

    companion object {
        fun parse(obj: JSONObject?): HostInfo? {
            obj ?: return null
            val id = obj.optStringOrNull("id") ?: return null
            return HostInfo(
                modelsAdvertised = obj.optJSONArray("models") != null,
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
                peerPool = obj.optInt("peerPool", 0) == 1,
                peerMedia = obj.optBoolean("peerMedia", false),
                shares = obj.optJSONArray("shares")?.toObjects { share ->
                    share ?: return@toObjects null
                    val key = share.optStringOrNull("id") ?: return@toObjects null
                    val version = share.optStringOrNull("version") ?: return@toObjects null
                    SharedFolder(key, version, share.optString("label", key))
                }.orEmpty(),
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
    val candidates: List<String> = emptyList(),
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

internal data class FileDiff(val text: String, val truncated: Boolean)

internal data class GitChangesResult(
    val against: String,
    val files: List<GitChangedFile>,
    val truncated: Boolean = false,
    val top: String = "",
    val branch: String? = null,
    val base: String? = null,
)

