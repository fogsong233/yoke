package fogsong.yoke.data.model

import fogsong.yoke.surface.PhoneApproval

import org.json.JSONObject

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
    val harnesses: HarnessSettings? = null,
) {
    fun group(section: String, name: String? = null): RemoteSettingsGroup? =
        groups.firstOrNull { it.section == section && it.name == name }

    companion object {
        fun parse(obj: JSONObject): RemoteSettingsSnapshot {
            val version = obj.optString("version")
            val groups = obj.optJSONArray("groups")?.toObjects(RemoteSettingsGroup::parse).orEmpty()
            return RemoteSettingsSnapshot(version, groups, obj.optJSONObject("harnesses")?.let(HarnessSettings::parse))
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
    val projection: String? = null,
    val approval: PhoneApproval? = null,
    val agentControl: Boolean = false,
    val stream: String? = null,
    val geometryEpoch: Long? = null,
    val viewport: Boolean = false,
    val lan: Boolean = false,
    val liveDrag: Boolean = false,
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
                projection = obj.optStringOrNull("projection"),
                approval = PhoneApproval.read(obj.optJSONObject("approval")),
                agentControl = obj.optBoolean("agentControl"),
                stream = obj.optStringOrNull("stream")?.takeIf { it == "av" || it == "video" },
                geometryEpoch = obj.optLongOrNull("geometryEpoch"),
                viewport = obj.optBoolean("viewport"),
                lan = obj.optBoolean("lan"),
                liveDrag = obj.optBoolean("liveDrag"),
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

internal data class CenterUiState(
    val taskSearch: TaskSearch? = null,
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
    val searchLoading: Boolean = false,
    val searchError: String? = null,
    val dirLoading: Boolean = false,
    val dirError: String? = null,
    val searchResults: List<SearchHit> = emptyList(),
    val dirHostId: String? = null,
    val dirPrefix: String = "",
    val dirSuggestions: List<String> = emptyList(),
    val lastError: String? = null,
    val surfaces: List<RemoteSurfaceInfo> = emptyList(),
    val activeSurfaceId: String? = null,
    val activeSurfaceHostId: String? = null,
    val surfaceWatchRevision: Long = 0L,
    val desktopVideoFallback: Boolean = false,
    val surfaceFrameBytes: ByteArray? = null,
    val surfaceFrameSeq: Long = 0L,
    val surfaceFrameWidth: Int = 0,
    val surfaceFrameHeight: Int = 0,
    val surfaceFrameTier: String = "server",
    val surfaceFrameRegion: fogsong.yoke.surface.SurfaceFrameRegion? = null,
    val surfaceGeometryEpoch: Long = 0L,
    val surfaceOverlays: List<SurfaceOverlayItem> = emptyList(),
    val surfaceError: String? = null,
    val projectPlugins: Boolean = false,
    val pluginStates: Map<String, PluginWorkspaceState> = emptyMap(),
    val permissionsSupported: Boolean = false,
    val permissions: AgentPermissions? = null,
    val permissionsError: String? = null,
) {
    fun workspaceById(id: String?): WorkspaceInfo? = id?.let { target -> workspaces.firstOrNull { it.id == target } }
    fun projectById(id: String?): ProjectInfo? = id?.let { target -> projects.firstOrNull { it.id == target } }
    fun hostById(id: String?): HostInfo? = id?.let { target -> hosts.firstOrNull { it.id == target } }
}

// --- Safe JSON helpers ---

