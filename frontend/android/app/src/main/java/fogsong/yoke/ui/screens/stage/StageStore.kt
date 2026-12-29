package fogsong.yoke.ui.screens.stage

import android.content.Context
import fogsong.yoke.data.model.GitChangedFile
import org.json.JSONArray
import org.json.JSONObject

/** A device-local layout per center. Shared files and permission grants are transient. */
internal class StageStore(context: Context, private val origin: String) {
    private val prefs = context.getSharedPreferences("yoke_stage_layout", Context.MODE_PRIVATE)

    fun load(): StageRegistrySnapshot = runCatching {
        val data = JSONObject(prefs.getString(origin, null) ?: return StageRegistrySnapshot())
        val pins = tabs(data.getJSONArray("pins")).filter { it.pinned }
        val groups = data.getJSONArray("groups")
        val local = buildMap {
            for (index in 0 until groups.length()) {
                val item = groups.getJSONObject(index)
                val entries = tabs(item.getJSONArray("tabs"))
                val active = item.optString("active").takeIf { key -> (pins + entries).any { it.key == key } }
                put(item.getString("scope"), WorkspaceStageState(
                    tabs = entries,
                    activeKey = active ?: (pins + entries).firstOrNull()?.key,
                    maximized = item.optBoolean("maximized"),
                    mobileFace = if (item.optBoolean("showStage")) DualStageFace.STAGE else DualStageFace.CHAT,
                    userDismissedPluginViewKey = item.optString("dismissed").ifEmpty { null },
                ))
            }
        }
        StageRegistrySnapshot(byWorkspace = local, pins = pins)
    }.getOrDefault(StageRegistrySnapshot())

    fun save(snapshot: StageRegistrySnapshot) {
        val groups = JSONArray()
        snapshot.byWorkspace.entries.toList().takeLast(64).forEach { (scope, state) ->
            groups.put(JSONObject()
                .put("scope", scope)
                .put("active", state.activeKey?.takeIf { key ->
                    state.tabs.none { it is StageTab.File && it.shared != null && it.key == key }
                })
                .put("tabs", encode(state.tabs.takeLast(48)))
                .put("maximized", state.maximized)
                .put("showStage", state.mobileFace == DualStageFace.STAGE)
                .put("dismissed", state.userDismissedPluginViewKey))
        }
        val data = JSONObject().put("pins", encode(snapshot.pins)).put("groups", groups)
        prefs.edit().putString(origin, data.toString()).apply()
    }

    private fun encode(tabs: List<StageTab>) = JSONArray().apply {
        for (tab in tabs) {
            val info = JSONObject().put("title", tab.title).put("pinned", tab.pinned)
            when (tab) {
                is StageTab.Screen -> info.put("kind", "screen").put("host", tab.hostId).put("id", tab.surfaceId)
                is StageTab.Board -> info.put("kind", "board").put("id", tab.projectId)
                is StageTab.PluginView -> info.put("kind", "view").put("id", tab.workspaceId).put("view", tab.viewId)
                is StageTab.File -> {
                    if (tab.shared != null) continue
                    info.put("kind", "file").put("id", tab.rootId).put("name", tab.rootName)
                        .put("path", tab.path).put("project", tab.isProject).put("device", tab.deviceBrowser)
                }
                is StageTab.Diff -> info.put("kind", "diff").put("id", tab.workspaceId).put("against", tab.against)
                    .put("path", tab.file.path).put("status", tab.file.status).put("oldPath", tab.file.oldPath)
                    .put("added", tab.file.added).put("removed", tab.file.removed)
            }
            put(info)
        }
    }

    private fun tabs(items: JSONArray): List<StageTab> = buildList {
        for (i in 0 until items.length()) {
            val item = items.getJSONObject(i)
            val title = item.getString("title")
            val id = item.getString("id")
            val tab = when (item.getString("kind")) {
                "file" -> StageTab.File(id, item.getString("name"), item.getString("path"),
                    isProject = item.optBoolean("project"), deviceBrowser = item.optBoolean("device"), title = title)
                "screen" -> StageTab.Screen(item.getString("host"), id, title)
                "board" -> StageTab.Board(id, title)
                "view" -> StageTab.PluginView(id, title, item.optString("view").ifEmpty { null })
                "diff" -> StageTab.Diff(id, GitChangedFile.parse(item) ?: continue, item.getString("against"), title)
                else -> continue
            }
            add(tab.withPinned(item.optBoolean("pinned")))
        }
    }
}
