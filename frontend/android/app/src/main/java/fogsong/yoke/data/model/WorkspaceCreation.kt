package fogsong.yoke.data.model

internal data class FolderStart(
    val path: String = "~/",
    val hostId: String? = null,
    val projectId: String? = null,
    val projectName: String? = null,
)

internal fun ProjectInfo.workerFolder(workspaces: List<WorkspaceInfo>): FolderStart? {
    if (taskProject || isArchived) return null
    val lead = workspaces.find { it.id == leadWorkspaceId }
    return FolderStart(
        path = root,
        hostId = hostId ?: lead?.hostId ?: "local",
        projectId = id,
        projectName = name,
    )
}

internal fun CenterUiState.workspaceHosts(projectId: String?): List<HostInfo> {
    val online = hosts.filter { it.connected }
    if (projectId == null) return online
    val project = projects.find { it.id == projectId && !it.taskProject && !it.isArchived } ?: return emptyList()
    return if (project.libraryHostId == null || online.any { it.id == project.libraryHostId }) online else emptyList()
}

internal fun CenterUiState.taskHosts(projectId: String?): List<HostInfo> {
    val ready = hosts.filter { it.connected && it.taskChat }
    if (projectId == null) return ready
    val project = projects.find { it.id == projectId && it.taskProject && !it.isArchived } ?: return emptyList()
    if (workspaces.none { it.id == project.leadWorkspaceId && it.task && !it.isArchived }) return emptyList()
    return if (project.libraryHostId == null || hosts.any { it.id == project.libraryHostId && it.connected }) ready else emptyList()
}

internal fun HostInfo.taskModels(global: List<ModelOption>) =
    if (taskChat) availableModels(global) else emptyList()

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
