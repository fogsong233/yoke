package com.arteam.node.data.download

import com.arteam.node.data.model.CenterUiState

// File previews accept absolute paths. Transfer.open requires a workspace-relative path.
internal fun CenterUiState.transferPath(id: String, path: String, project: Boolean): Pair<String, String>? {
    val info = if (project) projectById(id) ?: return null else null
    val workspace = workspaceById(info?.leadWorkspaceId ?: id)
    val root = (info?.root ?: workspace?.cwd)?.replace('\\', '/')?.trimEnd('/') ?: return null
    val normalized = path.replace('\\', '/')
    val full = if (normalized.startsWith('/') || Regex("^[A-Za-z]:/").containsMatchIn(normalized))
        normalized else "$root/" + normalized.removePrefix("./")
    val host = info?.hostId ?: workspace?.hostId
    val candidates = workspaces.filter {
        it.cwd.isNotEmpty() && it.hostId == host && (it.id == workspace?.id ||
            (project && it.projectLink?.projectId == id))
    }.sortedByDescending { it.cwd.length }
    for (candidate in candidates) {
        val prefix = candidate.cwd.replace('\\', '/').trimEnd('/') + "/"
        if (!full.startsWith(prefix, ignoreCase = prefix.getOrNull(1) == ':')) continue
        val relative = full.substring(prefix.length)
        if (relative.split('/').none { it == ".." || it == "." || it.isEmpty() })
            return candidate.id to relative
    }
    return null
}
