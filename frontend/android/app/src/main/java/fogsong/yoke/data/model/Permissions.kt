package fogsong.yoke.data.model

import org.json.JSONObject

internal enum class AccessAction(val wire: String) {
    VIEW("view"), INPUT("input"), FILES("files"), TRANSFER("transfer"),
    DISPATCH("dispatch"), MESSAGE("message"), HISTORY("history"), PROJECT("project");

    companion object {
        fun parse(wire: String) = entries.first { it.wire == wire }
    }
}

internal enum class AccessMode(val wire: String) { DEFAULT("default"), ASK("ask"), DENY("deny") }
internal enum class AccessDecision(val wire: String) { ONCE("once"), QUARTER_HOUR("15m"), DENY("deny") }

internal enum class SurfaceGrant { READ_ONLY, CONTROL }
internal data class SurfaceGrantOption(val grant: SurfaceGrant, val enabled: Boolean)

/** Used both to render the choices and to recheck the chosen operation on tap.
 * Old Centers silently discard unknown fields, including readOnly. */
internal fun CenterUiState.surfaceGrants(
    targetHost: String,
    workspace: WorkspaceInfo,
    agent: AgentInfo,
): List<SurfaceGrantOption> {
    val available = connected && !agent.busy && !workspace.isArchived &&
        !workspace.portable && workspace.projectLink?.isolated != true
    if (!permissionsSupported) return listOf(SurfaceGrantOption(SurfaceGrant.CONTROL, available))
    val policy = permissions ?: return emptyList()
    val relevant = policy.rules.filter { (scope) ->
        (scope.hostId == null || scope.hostId == targetHost) &&
            (scope.projectId == null || scope.projectId == workspace.projectLink?.projectId) &&
            (scope.workspaceId == null || scope.workspaceId == workspace.id) &&
            (scope.agentId == null || scope.agentId == agent.id)
    }
    val canView = available && relevant.none { it.modes[AccessAction.VIEW] == AccessMode.DENY }
    return buildList {
        add(SurfaceGrantOption(SurfaceGrant.READ_ONLY, canView))
        if (relevant.none { it.modes[AccessAction.INPUT] == AccessMode.DENY }) {
            add(SurfaceGrantOption(SurfaceGrant.CONTROL, canView))
        }
    }
}

internal enum class AccessPreset {
    DEFAULT, ASK_FIRST, READ_ONLY, BLOCK_ALL;

    fun modes(): Map<AccessAction, AccessMode> = when (this) {
        DEFAULT -> emptyMap()
        ASK_FIRST -> AccessAction.entries.filterNot { it == AccessAction.VIEW }.associateWith { AccessMode.ASK }
        READ_ONLY -> listOf(
            AccessAction.INPUT, AccessAction.TRANSFER, AccessAction.DISPATCH,
            AccessAction.MESSAGE, AccessAction.PROJECT,
        ).associateWith { AccessMode.DENY }
        BLOCK_ALL -> AccessAction.entries.associateWith { AccessMode.DENY }
    }
}

internal data class AccessScope(
    val hostId: String? = null,
    val projectId: String? = null,
    val workspaceId: String? = null,
    val agentId: String? = null,
) {
    init {
        require(agentId == null || workspaceId != null)
        require(projectId == null || workspaceId == null)
        require(listOfNotNull(hostId, projectId, workspaceId, agentId).none { it.isBlank() })
    }
}

internal data class AccessRule(val scope: AccessScope, val modes: Map<AccessAction, AccessMode>) {
    fun request(revision: Long): JSONObject {
        val values = JSONObject()
        for ((action, mode) in modes) if (mode != AccessMode.DEFAULT) values.put(action.wire, mode.wire)
        val rule = JSONObject().put("modes", values)
        scope.hostId?.let { rule.put("hostId", it) }
        scope.projectId?.let { rule.put("projectId", it) }
        scope.workspaceId?.let { rule.put("workspaceId", it) }
        scope.agentId?.let { rule.put("agentId", it) }
        return JSONObject().put("type", "permissions_set").put("revision", revision).put("rule", rule)
    }

    companion object {
        fun parse(obj: JSONObject): AccessRule {
            val scope = AccessScope(
                obj.optStringOrNull("hostId"), obj.optStringOrNull("projectId"),
                obj.optStringOrNull("workspaceId"), obj.optStringOrNull("agentId"),
            )
            val values = obj.getJSONObject("modes")
            val modes = values.keys().asSequence().associate { key ->
                AccessAction.parse(key) to AccessMode.entries.first { it.wire == values.getString(key) }
            }
            return AccessRule(scope, modes.filterValues { it != AccessMode.DEFAULT })
        }
    }
}

internal data class AccessEntry(
    val id: String,
    val workspaceId: String,
    val agentId: String,
    val agentName: String,
    val hostId: String,
    val action: AccessAction,
    val target: String,
    val expiresAt: Long,
) {
    companion object {
        fun parse(obj: JSONObject) = AccessEntry(
            obj.getString("id"), obj.getString("workspaceId"), obj.getString("agentId"),
            obj.getString("agentName"), obj.getString("hostId"), AccessAction.parse(obj.getString("action")),
            obj.getString("target"), obj.getLong("expiresAt"),
        )
    }
}

/** A complete Center snapshot. Never persist or carry grants across connections. */
internal data class AgentPermissions(
    val revision: Long,
    val rules: List<AccessRule>,
    val pending: List<AccessEntry>,
    val active: List<AccessEntry>,
) {
    companion object {
        fun parse(obj: JSONObject): AgentPermissions? = runCatching {
            fun <T> list(key: String, parse: (JSONObject) -> T): List<T> {
                val items = obj.getJSONArray(key)
                return List(items.length()) { parse(items.getJSONObject(it)) }
            }
            AgentPermissions(
                obj.getLong("revision").also { require(it >= 0) },
                list("rules", AccessRule::parse),
                list("pending", AccessEntry::parse),
                list("active", AccessEntry::parse),
            )
        }.getOrNull()
    }
}
