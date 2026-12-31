package fogsong.yoke.ui.screens.chat

import fogsong.yoke.core.UiText
import fogsong.yoke.ui.components.resolveBloomPhase
import fogsong.yoke.data.model.AgentInfo
import fogsong.yoke.data.model.MessageStatus
import fogsong.yoke.data.model.RunState
import fogsong.yoke.data.model.WorkspaceInfo

internal data class HighlightTarget(val workspaceId: String, val messageId: String) {
    fun messageFor(activeId: String?): String? = messageId.takeIf { workspaceId == activeId }
}

internal data class StopTurn(val agentId: String?, val label: String)

internal fun WorkspaceInfo.stopActions(target: AgentInfo?): List<StopTurn> {
    val queued = messages.filter { it.status == MessageStatus.QUEUED }.mapNotNull { it.queuedFor }.toSet()
    val running = agents.filter { it.busy || it.state == RunState.WORKING || it.id in queued }
    return buildList {
        if (running.any { it.id != target?.id }) add(StopTurn(null, UiText.stop_all))
        if (target != null && target in running) add(StopTurn(target.id, UiText.stop_label(target.name)))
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
    if (index >= 0) return SearchLanding.Found(messages.lastIndex - index)
    if (!messagesLoaded || loadingOlder) return SearchLanding.Waiting
    val before = messages.firstOrNull()?.timestamp
    if (!hasMore || before == null || (lastRequested != null && before >= lastRequested)) return SearchLanding.Missing
    return SearchLanding.Earlier(before)
}

internal data class ChatPresence(val model: String, val statuses: List<String>)

internal fun WorkspaceInfo.presence(member: String?, connected: Boolean): ChatPresence {
    if (agents.isEmpty()) return ChatPresence(UiText.no_agents, emptyList())
    val agent = agents.find { it.name == member } ?: defaultAgent
    val model = agent?.model?.takeIf { it.isNotBlank() } ?: agent?.name ?: UiText.no_agents
    val statuses = buildList {
        if (!connected) add(UiText.offline)
        else {
            val working = agents.count { it.busy || it.state == RunState.WORKING }
            val waiting = agents.count { it.state == RunState.WAITING }
            val scheduled = agents.count { it.wake != null || it.state == RunState.SLEEPING }
            val tasks = agents.sumOf { it.backgroundTasks.size }
            if (working > 0) add(if (working == 1) UiText.working else UiText.working_label(working))
            if (waiting > 0) add(if (waiting == 1) UiText.waiting else UiText.waiting_label(waiting))
            if (scheduled > 0) add(if (scheduled == 1) UiText.scheduled else UiText.scheduled_label(scheduled))
            if (tasks > 0) add(UiText.background(tasks))
        }
        if (!member.isNullOrBlank()) add("@$member")
    }
    return ChatPresence(model, statuses)
}

internal fun WorkspaceInfo.presenceAgents(): List<AgentInfo> =
    agents.filter { it.busy || it.state == RunState.WORKING }.ifEmpty { agents }.take(3)

internal fun WorkspaceInfo.additionalAgents() = (agents.size - 3).coerceAtLeast(0)

internal fun WorkspaceInfo.livePhase(agent: AgentInfo) = resolveBloomPhase(agent, messages.lastOrNull {
    it.status == MessageStatus.STREAMING && it.kind != "user" && it.kind != "system" &&
        (it.agentId ?: defaultAgent?.id) == agent.id
})
