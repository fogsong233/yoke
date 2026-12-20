package com.arteam.node.data.model

import org.json.JSONObject

internal data class SharedFolder(val id: String, val version: String, val label: String)

internal data class SearchTarget(val device: String, val folder: SharedFolder) {
    fun json(): JSONObject = JSONObject().put("device", device).put("share", folder.id).put("version", folder.version)
}

internal data class SearchFile(val path: String, val size: Long, val revision: String, val modified: Long)

internal data class SearchRun(
    val device: String,
    val status: String,
    val partial: Boolean,
    val files: List<SearchFile>,
)

internal data class TaskSearch(
    val workspaceId: String,
    val agentId: String,
    val requestId: Long,
    val targets: List<SearchTarget>,
    val state: String = "requesting",
    val runs: List<SearchRun> = emptyList(),
    val destination: String? = null,
    val pdf: String? = null,
) {
    fun command(type: String): JSONObject = JSONObject().put("type", type)
        .put("requestId", requestId).put("workspaceId", workspaceId).put("agentId", agentId)

    fun update(msg: JSONObject): TaskSearch? {
        if (msg.optLong("requestId") != requestId) return this
        val status = msg.optString("state")
        if (msg.optString("type") == "task_pdf_status") {
            return if (msg.optString("destination") == destination) copy(pdf = status) else this
        }
        if (msg.optString("workspaceId") != workspaceId || msg.optString("agentId") != agentId) return this
        if (status == "closed" && state == "done") return this
        if (status !in listOf("ready", "searching", "done")) return null
        val changes = msg.optJSONArray("runs")?.toObjects { row ->
            row ?: return@toObjects null
            val result = row.optJSONObject("result")
            val files = result?.optJSONArray("files")?.toObjects { f ->
                f?.let { SearchFile(it.optString("path"), it.optLong("size"), it.optString("revision"), it.optLong("modified")) }
            }.orEmpty()
            SearchRun(row.optString("device"), row.optString("status"), result?.optBoolean("partial") == true, files)
        }.orEmpty()
        return copy(state = status, runs = targets.mapNotNull { target ->
            (changes + runs).find { it.device == target.device }
        })
    }
}
