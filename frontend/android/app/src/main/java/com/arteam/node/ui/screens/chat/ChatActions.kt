package com.arteam.node.ui.screens.chat

import com.arteam.node.data.model.AgentInfo
import com.arteam.node.data.model.MessageStatus
import com.arteam.node.data.model.RunState
import com.arteam.node.data.model.WorkspaceInfo

internal data class HighlightTarget(val workspaceId: String, val messageId: String) {
    fun messageFor(activeId: String?): String? = messageId.takeIf { workspaceId == activeId }
}

internal data class StopTurn(val agentId: String?, val label: String)

internal fun WorkspaceInfo.stopActions(target: AgentInfo?): List<StopTurn> {
    val queued = messages.filter { it.status == MessageStatus.QUEUED }.mapNotNull { it.queuedFor }.toSet()
    val running = agents.filter { it.busy || it.state == RunState.WORKING || it.id in queued }
    return buildList {
        if (running.any { it.id != target?.id }) add(StopTurn(null, "Stop all"))
        if (target != null && target in running) add(StopTurn(target.id, "Stop ${target.name}"))
    }
}

internal sealed interface SearchLanding {
    data class Found(val index: Int) : SearchLanding
    data class Earlier(val before: Long) : SearchLanding
    data object Waiting : SearchLanding
    data object Missing : SearchLanding
}

internal fun WorkspaceInfo.searchLanding(id: String, lastRequested: Long?): SearchLanding {
    val index = messages.indexOfFirst { it.id == id }
    if (index >= 0) return SearchLanding.Found(index + if (hasMore) 1 else 0)
    if (!messagesLoaded || loadingOlder) return SearchLanding.Waiting
    val before = messages.firstOrNull()?.timestamp
    if (!hasMore || before == null || (lastRequested != null && before >= lastRequested)) return SearchLanding.Missing
    return SearchLanding.Earlier(before)
}

internal fun WorkspaceInfo.presenceLabel(member: String?, connected: Boolean): String {
    val status = when {
        agents.isEmpty() -> "No agents"
        !connected -> "Offline"
        isBusy -> "Working"
        agents.any { it.state == RunState.WAITING } -> "Waiting"
        agents.any { it.wake != null } -> "Scheduled"
        else -> ""
    }
    val extra = agents.sumOf { it.backgroundTasks.size }
    val label = listOfNotNull(member?.let { "@$it" }, status.ifBlank { null },
        if (extra > 0) "+$extra" else null).joinToString(" · ")
    return label.ifBlank { project?.takeUnless { name == it || name.startsWith("$it ") }.orEmpty() }
}

internal fun isNearChatEnd(index: Int, count: Int, bottom: Int, viewportBottom: Int, tolerance: Int) =
    index == count - 1 && bottom <= viewportBottom + tolerance
