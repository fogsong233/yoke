
package com.arteam.node.data.model

import org.json.JSONObject

internal data class WorkspaceView(val viewId: String, val mode: String) {
    companion object {
        fun parse(obj: JSONObject?): WorkspaceView? {
            val id = obj?.optStringOrNull("viewId") ?: return null
            val mode = obj.optString("mode")
            return if (mode == "fullscreen" || mode == "split") WorkspaceView(id, mode) else null
        }
    }
}

internal data class PluginWidgetState(
    val id: String,
    val revision: Long,
    val tree: JSONObject,
    val preview: Boolean,
) {
    companion object {
        fun parse(obj: JSONObject?): PluginWidgetState? {
            val id = obj?.optStringOrNull("id") ?: return null
            val ui = obj.optJSONObject("ui")?.takeIf { it.optString("kind") == "ui" } ?: return null
            val tree = ui.optJSONObject("tree") ?: return null
            return PluginWidgetState(id, obj.optLong("revision"), tree, obj.optBoolean("preview"))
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

internal data class PluginWorkspaceState(
    val workspaceId: String,
    val commands: List<CommandInfo>,
    val probes: List<PluginProbe>,
    val approvals: List<JSONObject>,
    val view: PluginWidgetState?,
) {
    companion object {
        fun parse(obj: JSONObject): PluginWorkspaceState? {
            val id = obj.optStringOrNull("workspaceId") ?: return null
            val plugin = obj.optJSONObject("summary")?.optJSONObject("plugin")
            return PluginWorkspaceState(
                workspaceId = id,
                commands = plugin?.optJSONArray("commands")?.toObjects { command ->
                    command ?: return@toObjects null
                    command.optStringOrNull("id")?.let { CommandInfo(it, command.optString("description"), "") }
                }.orEmpty(),
                probes = plugin?.optJSONArray("probes")?.toObjects(PluginProbe::parse).orEmpty(),
                approvals = obj.optJSONArray("approvals")?.toObjects { it }.orEmpty(),
                view = PluginWidgetState.parse(obj.optJSONObject("view")),
            )
        }
    }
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
