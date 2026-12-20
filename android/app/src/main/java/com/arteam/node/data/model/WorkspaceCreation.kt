package com.arteam.node.data.model

internal data class FolderStart(val path: String = "~/", val hostId: String? = null)

internal fun ProjectInfo.workerFolder(workspaces: List<WorkspaceInfo>): FolderStart? {
    if (taskProject || isArchived) return null
    val lead = workspaces.find { it.id == leadWorkspaceId }
    return FolderStart(root, hostId ?: lead?.hostId ?: "local")
}

internal fun CenterUiState.taskHosts(projectId: String?): List<HostInfo> {
    val ready = hosts.filter { it.connected && it.taskChat }
    if (projectId == null) return ready
    val project = projects.find { it.id == projectId && it.taskProject && !it.isArchived } ?: return emptyList()
    val lead = workspaces.find { it.id == project.leadWorkspaceId && it.task && !it.isArchived } ?: return emptyList()
    return if (lead.portable) ready.filter { it.id == lead.hostId }
    else ready.filter { host -> workspaces.none { it.portable && it.hostId == host.id } }
}

internal fun HostInfo.taskModels(global: List<ModelOption>) =
    availableModels(global).filter { it.backend == "claude" || (taskChat && it.backend == "codex") }

internal fun parentFolder(path: String): String {
    val trimmed = path.trimEnd('/', '\\')
    val index = trimmed.indexOfLast { it == '/' || it == '\\' }
    return if (index < 0) path else trimmed.take(index + 1)
}

internal fun CenterUiState.drawerProjects(archived: Boolean): List<ProjectInfo> {
    val activity = workspaces.groupBy { it.projectLink?.projectId }
    return projects.filter { it.isArchived == archived }.sortedByDescending { project ->
        activity[project.id]?.maxOfOrNull { it.sortTimestamp } ?: project.createdAt
    }
}
