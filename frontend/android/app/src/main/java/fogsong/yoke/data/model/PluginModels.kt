
package fogsong.yoke.data.model

import org.json.JSONObject

internal data class WorkspaceView(val viewId: String, val mode: String) {
    companion object {
        fun parse(obj: JSONObject?): WorkspaceView? {
            val id = obj?.optStringOrNull("viewId") ?: return null
            val mode = obj.optString("mode")
            return when (mode) {
                "fullscreen", "split", "launcher", "standalone" -> WorkspaceView(id, mode)
                else -> null
            }
        }
    }
}

internal data class PluginWidgetState(
    val id: String,
    val revision: Long,
    val tree: JSONObject,
    val preview: Boolean,
    val hash: String,
    val webApp: JSONObject? = null,
    val lastActionId: String? = null,
) {
    companion object {
        fun parse(obj: JSONObject?): PluginWidgetState? {
            val id = obj?.optStringOrNull("id") ?: return null
            val ui = obj.optJSONObject("ui") ?: return null
            val webApp = ui.takeIf { it.optString("kind") == "web_app" }
            val hash = obj.optString("hash")
            if (webApp != null && !hash.matches(Regex("[0-9a-f]{64}"))) return null
            val tree = if (webApp != null) JSONObject() else ui.optJSONObject("tree") ?: return null
            return PluginWidgetState(id, obj.optLong("revision"), tree, obj.optBoolean("preview"), hash,
                webApp, obj.optStringOrNull("lastActionId"))
        }
    }
}

internal data class PluginProbe(val id: String, val label: String, val status: String) {
    companion object {
        fun parse(obj: JSONObject?): PluginProbe? {
            val id = obj?.optStringOrNull("id") ?: return null
            return PluginProbe(id, obj.optString("label", id), obj.optString("status", "unknown"))
        }
    }
}

internal data class PluginViewSummary(
    val id: String,
    val title: String,
    val kind: String? = null,
    val mode: String? = null,
) {
    companion object {
        fun parse(obj: JSONObject?): PluginViewSummary? {
            val id = obj?.optStringOrNull("id") ?: return null
            val title = obj.optStringOrNull("title") ?: id
            return PluginViewSummary(id, title, obj.optStringOrNull("kind"), obj.optStringOrNull("mode"))
        }
    }
}

internal data class PluginWorkspaceState(
    val workspaceId: String,
    val commands: List<CommandInfo>,
    val probes: List<PluginProbe>,
    val approvals: List<JSONObject>,
    val view: PluginWidgetState?,
    val views: List<PluginViewSummary> = emptyList(),
    val hash: String? = null,
    val triggers: List<JSONObject> = emptyList(),
    val webAssets: JSONObject? = null,
    val actionReply: JSONObject? = null,
    val hideAgentCommands: Boolean = false,
) {
    fun viewTitle(viewId: String?, fallback: String): String {
        if (viewId.isNullOrBlank()) return fallback
        return views.firstOrNull { it.id == viewId }?.title?.takeIf { it.isNotBlank() } ?: fallback
    }

    companion object {
        fun parse(obj: JSONObject): PluginWorkspaceState? {
            val id = obj.optStringOrNull("workspaceId") ?: return null
            val summary = obj.optJSONObject("summary")
            val plugin = summary?.optJSONObject("plugin")
            return PluginWorkspaceState(
                workspaceId = id,
                commands = plugin?.optJSONArray("commands")?.toObjects { command ->
                    command ?: return@toObjects null
                    command.optStringOrNull("id")?.let { CommandInfo(it, command.optString("description"), "") }
                }.orEmpty(),
                probes = plugin?.optJSONArray("probes")?.toObjects(PluginProbe::parse).orEmpty(),
                approvals = obj.optJSONArray("approvals")?.toObjects { it }.orEmpty(),
                view = PluginWidgetState.parse(obj.optJSONObject("view")),
                views = plugin?.optJSONArray("views")?.toObjects(PluginViewSummary::parse).orEmpty(),
                hash = summary?.optStringOrNull("hash"),
                triggers = plugin?.optJSONArray("triggerStates")?.toObjects { it }.orEmpty(),
                hideAgentCommands = plugin?.opt("hideAgentCommands") == true,
            )
        }
    }
}

internal fun PluginWorkspaceState?.resolveViewTitle(viewId: String?, fallback: String): String =
    this?.viewTitle(viewId, fallback) ?: fallback

internal fun CenterUiState.composerCommands(workspace: WorkspaceInfo): List<CommandInfo> {
    if (workspace.view?.mode == "standalone") return emptyList()
    val plugin = pluginStates[workspace.id]
    val builtIns = if (plugin?.hideAgentCommands == true) emptyList()
    else hostById(workspace.hostId)?.commands.orEmpty().ifEmpty { commands }
    return plugin?.commands.orEmpty() + builtIns
}

internal fun applyPluginAssets(state: CenterUiState, frame: JSONObject): CenterUiState {
    val id = frame.optStringOrNull("workspaceId") ?: return state
    val page = state.pluginStates[id] ?: return state
    val view = page.view ?: return state
    val bundle = frame.optJSONObject("bundle") ?: return state
    if (view.webApp == null || view.id != frame.optString("widgetId") || view.hash != frame.optString("hash"))
        return state
    return state.copy(pluginStates = state.pluginStates + (id to page.copy(webAssets = bundle)))
}

internal fun applyPluginPatch(state: CenterUiState, frame: JSONObject): CenterUiState {
    val workspaceId = frame.optStringOrNull("workspaceId") ?: return state
    val widget = PluginWidgetState.parse(frame.optJSONObject("widget")) ?: return state
    val messageId = frame.optStringOrNull("messageId")
    fun PluginWidgetState?.acceptsPatch() = this?.id == widget.id && this.revision < widget.revision
    if (messageId != null) return state.copy(workspaces = state.workspaces.map { w ->
        if (w.id != workspaceId) w else w.copy(messages = w.messages.map { m ->
            if (m.id == messageId && m.widget.acceptsPatch()) m.copy(widget = widget) else m
        })
    })
    val page = state.pluginStates[workspaceId] ?: return state
    if (!page.view.acceptsPatch()) return state
    return state.copy(pluginStates = state.pluginStates + (workspaceId to page.copy(view = widget)))
}
