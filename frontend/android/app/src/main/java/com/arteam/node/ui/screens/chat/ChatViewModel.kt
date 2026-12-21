package com.arteam.node.ui.screens.chat

import androidx.lifecycle.ViewModel
import com.arteam.node.data.model.ChatMessage
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update

internal data class ChatUiOverlayState(
    val quotedMessage: ChatMessage? = null,
    val actionTarget: ChatMessage? = null,
    val showAgentsSheet: Boolean = false,
    val showSentOverlay: Boolean = false,
    val pendingAttachments: List<PendingAttachment> = emptyList(),
)

/**
 * Tracks ephemeral ChatScreen UI state (quoted reply, action sheet target, attachments, overlays)
 * cleanly separated from Compose layout code.
 */
internal class ChatViewModel : ViewModel() {
    private val mutableUi = MutableStateFlow(ChatUiOverlayState())
    val uiState: StateFlow<ChatUiOverlayState> = mutableUi.asStateFlow()

    fun setQuotedMessage(message: ChatMessage?) {
        mutableUi.update { it.copy(quotedMessage = message) }
    }

    fun setActionTarget(message: ChatMessage?) {
        mutableUi.update { it.copy(actionTarget = message) }
    }

    fun setShowAgentsSheet(show: Boolean) {
        mutableUi.update { it.copy(showAgentsSheet = show) }
    }

    fun setShowSentOverlay(show: Boolean) {
        mutableUi.update { it.copy(showSentOverlay = show) }
    }

    fun addAttachments(items: List<PendingAttachment>) {
        if (items.isEmpty()) return
        mutableUi.update { it.copy(pendingAttachments = (it.pendingAttachments + items).distinctBy { file -> file.uri }.take(8)) }
    }

    fun removeAttachment(target: PendingAttachment) {
        mutableUi.update { cur ->
            cur.copy(pendingAttachments = cur.pendingAttachments.filterNot { it.uri == target.uri })
        }
    }

    fun removeAttachmentAt(index: Int) {
        mutableUi.update { cur ->
            if (index !in cur.pendingAttachments.indices) cur
            else cur.copy(pendingAttachments = cur.pendingAttachments.toMutableList().apply { removeAt(index) })
        }
    }

    fun clearAfterSend(files: List<PendingAttachment>, quote: ChatMessage?) {
        mutableUi.update { current ->
            current.copy(
                pendingAttachments = current.pendingAttachments.filterNot { file -> files.any { it === file } },
                quotedMessage = current.quotedMessage?.takeUnless { it === quote },
            )
        }
    }

    fun resetForWorkspaceChange() {
        mutableUi.value = ChatUiOverlayState()
    }
}
