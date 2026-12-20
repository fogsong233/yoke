package com.arteam.node.data.model

import java.net.URLEncoder
import org.json.JSONObject

internal data class SharedFolder(val id: String, val version: String, val label: String)

internal data class SearchTarget(val device: String, val folder: SharedFolder) {
    fun json(): JSONObject = JSONObject().put("device", device).put("share", folder.id).put("version", folder.version)
}

internal data class SearchFile(val path: String, val size: Long, val revision: String, val modified: Long)

internal data class SharedFile(val target: SearchTarget, val file: SearchFile) {
    fun query(): String = listOf(
        "device" to target.device, "share" to target.folder.id, "version" to target.folder.version,
        "revision" to file.revision, "path" to file.path,
    ).joinToString("&") { (key, value) -> "$key=" + URLEncoder.encode(value, "UTF-8") }
}

internal data class SearchRun(
    val device: String,
    val status: String,
    val partial: Boolean,
    val files: List<SearchFile>,
    val retained: Boolean = false,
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
    val images: List<String> = emptyList(),
    val partial: Boolean = false,
) {
    val retryTargets: List<SearchTarget> get() = if (state != "done") emptyList() else targets.filter { t ->
        runs.none { it.device == t.device && it.status == "done" }
    }

    fun acceptsRetry(selection: List<SearchTarget>, hosts: List<HostInfo>): Boolean =
        selection.size in 1..4 && selection.distinctBy { it.device }.size == selection.size &&
            selection.all { target ->
                retryTargets.any { it.device == target.device } &&
                    hosts.any { it.connected && it.id == target.device && target.folder in it.shares }
            }

    fun availableRetries(hosts: List<HostInfo>): List<SearchTarget> =
        retryTargets.filter { acceptsRetry(listOf(it), hosts) }

    fun retry(nextId: Long, selection: List<SearchTarget> = retryTargets): TaskSearch {
        val saved = runs.filter { run ->
            run.status == "done" && selection.none { it.device == run.device }
        }.map { it.copy(retained = true) }
        val kept = targets.filter { target -> saved.any { it.device == target.device } }
        return TaskSearch(workspaceId, agentId, nextId, kept + selection, runs = saved)
    }

    fun canExtract(device: String, revision: String): Boolean =
        state == "done" && pdf !in listOf("sending", "extracting") && runs.any { run ->
            !run.retained && run.device == device && run.files.any {
                it.revision == revision && it.path.endsWith(".pdf", true) && it.size in 1L..67_108_864L
            }
        }

    fun command(type: String): JSONObject = JSONObject().put("type", type)
        .put("requestId", requestId).put("workspaceId", workspaceId).put("agentId", agentId)

    fun update(msg: JSONObject): TaskSearch? {
        if (msg.optLong("requestId") != requestId) return this
        val status = msg.optString("state")
        if (msg.optString("type") == "task_pdf_status") {
            if (msg.optString("destination") != destination ||
                status !in listOf("sending", "extracting", "done", "failed")) return this
            val result = msg.optJSONObject("result")
            return copy(pdf = status, images = result?.optJSONArray("images")?.toStrings().orEmpty(),
                partial = result?.optBoolean("partial") == true)
        }
        if (msg.optString("workspaceId") != workspaceId || msg.optString("agentId") != agentId) return this
        if (status == "closed" && state == "done") return this
        if (status !in listOf("ready", "searching", "done")) {
            val saved = runs.filter { it.retained }
            return if (saved.isEmpty()) null else copy(state = "done", runs = saved)
        }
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
