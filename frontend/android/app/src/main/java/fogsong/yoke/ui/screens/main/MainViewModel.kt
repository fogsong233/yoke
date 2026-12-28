package fogsong.yoke.ui.screens.main

import fogsong.yoke.data.model.FolderStart
import fogsong.yoke.data.model.WorkspaceInfo
import androidx.lifecycle.ViewModel
import fogsong.yoke.app.MainRoute
import fogsong.yoke.data.auth.AppearancePrefs
import fogsong.yoke.data.auth.AppearanceStore
import fogsong.yoke.data.download.DownloadEntry
import fogsong.yoke.data.download.DownloadStore
import fogsong.yoke.data.model.CenterUiState
import fogsong.yoke.logic.CenterClient
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update

internal data class CreationTarget(
    val name: String, val host: String, val task: Boolean, val project: String? = null,
) {
    fun matches(ws: WorkspaceInfo) = !ws.isArchived && ws.hostId == host && ws.task == task &&
        (name.isBlank() || ws.name == name) &&
        (if (task) ws.projectLink?.projectId == project else (project == null || ws.projectLink?.projectId == project))
}

internal data class MainUiState(
    val activeWorkspaceId: String? = null,
    val route: MainRoute = MainRoute.Chat,
    val showNewChat: Boolean = false,
    val newChatProjectId: String? = null,
    val folderStart: FolderStart? = null,
    val showNewProject: Boolean = false,
)

/**
 * Coordinates workspace selection, route navigation, dialog visibility, and draft persistence
 * for MainActivity via unidirectional StateFlow.
 */
internal class MainViewModel(
    private val appearanceStore: AppearanceStore,
    private val centerClient: CenterClient,
    private val downloadStore: DownloadStore,
) : ViewModel() {
    private val initialWsId = appearanceStore.activeWorkspaceId
    private val mutableUi = MutableStateFlow(MainUiState(activeWorkspaceId = initialWsId))
    val uiState: StateFlow<MainUiState> = mutableUi.asStateFlow()

    val centerState: StateFlow<CenterUiState> = centerClient.state
    val downloads: StateFlow<List<DownloadEntry>> = downloadStore.entries
    val appearance: StateFlow<AppearancePrefs> = appearanceStore.state

    init {
        centerClient.setActiveWorkspace(initialWsId)
    }

    private var creation: CreationTarget? = null
    private var previousIds = emptySet<String>()
    private var creationDeadline = 0L
    private var priorError: String? = null

    fun expectCreation(target: CreationTarget, sent: Boolean): Boolean {
        creation = target.takeIf { sent }
        previousIds = centerState.value.workspaces.mapTo(hashSetOf()) { it.id }
        priorError = centerState.value.lastError
        creationDeadline = android.os.SystemClock.elapsedRealtime() + 30_000L
        return sent
    }

    fun onCenterInitialized(state: CenterUiState) {
        creation?.let { target ->
            if (!state.connected || android.os.SystemClock.elapsedRealtime() >= creationDeadline ||
                (state.lastError != null && state.lastError != priorError)) {
                creation = null
            } else {
                val match = state.workspaces.firstOrNull { it.id !in previousIds && target.matches(it) }
                if (match != null) selectWorkspace(match.id)
                return
            }
        }
        if (!state.initialized || mutableUi.value.activeWorkspaceId != null) return
        val first = state.workspaces
            .filter { !it.isArchived }
            .maxByOrNull { it.sortTimestamp }
            ?.id ?: return
        selectWorkspace(first, navigateToChat = false, markSeen = false)
    }

    fun selectWorkspace(id: String, navigateToChat: Boolean = true, markSeen: Boolean = true) {
        creation = null
        centerClient.setActiveWorkspace(id)
        appearanceStore.activeWorkspaceId = id
        mutableUi.update {
            it.copy(
                activeWorkspaceId = id,
                route = if (navigateToChat) MainRoute.Chat else it.route,
            )
        }
        if (markSeen) centerClient.markSeen(id)
    }

    fun navigate(route: MainRoute) {
        mutableUi.update { it.copy(route = route) }
    }

    fun popRoute(): Boolean {
        if (mutableUi.value.route == MainRoute.Chat) return false
        mutableUi.update {
            val files = it.route as? MainRoute.Files
            it.copy(route = if (files?.isProject == true) MainRoute.Board(files.workspaceId) else MainRoute.Chat)
        }
        return true
    }

    fun recipientFor(workspaceId: String) = appearanceStore.recipient(workspaceId)

    fun saveRecipient(workspaceId: String, id: String?) = appearanceStore.saveRecipient(workspaceId, id)

    fun draftFor(workspaceId: String?): String =
        workspaceId?.let(appearanceStore::draft).orEmpty()

    fun saveDraft(workspaceId: String?, text: String) {
        if (workspaceId != null) appearanceStore.saveDraft(workspaceId, text)
    }

    fun openNewChat(projectId: String? = null) {
        mutableUi.update { it.copy(showNewChat = true, newChatProjectId = projectId) }
    }

    fun dismissNewChat() {
        mutableUi.update { it.copy(showNewChat = false) }
    }

    fun openFolder(start: FolderStart) {
        mutableUi.update { it.copy(showNewProject = true, folderStart = start) }
    }

    fun openNewProject() {
        mutableUi.update { it.copy(showNewProject = true, folderStart = null) }
    }

    fun dismissNewProject() {
        mutableUi.update { it.copy(showNewProject = false) }
    }

}
