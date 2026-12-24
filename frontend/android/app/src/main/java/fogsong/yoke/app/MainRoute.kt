package fogsong.yoke.app

import fogsong.yoke.data.model.SharedFile

internal sealed interface MainRoute {
    data object Chat : MainRoute
    data class Board(val projectId: String) : MainRoute
    data class Files(
        val workspaceId: String,
        val initialPath: String?,
        val initialTab: Int = 0,
        val isProject: Boolean = false,
        val shared: SharedFile? = null,
    ) : MainRoute
    data object Surfaces : MainRoute
    data class PluginView(val workspaceId: String) : MainRoute
}
