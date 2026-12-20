package com.arteam.node.app

internal sealed interface MainRoute {
    data object Chat : MainRoute
    data class Board(val projectId: String) : MainRoute
    data class Files(val workspaceId: String, val initialPath: String?, val initialTab: Int = 0) : MainRoute
    data object Downloads : MainRoute
    data object Surfaces : MainRoute
}
