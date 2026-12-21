package com.arteam.node.ui.components

import com.arteam.node.core.UiText
import androidx.compose.foundation.layout.*
import com.arteam.node.ui.theme.BloomShape
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.arteam.node.ui.screens.chat.components.BloomSheetDragHandle
import com.arteam.node.ui.theme.LocalBloomColors

internal class PendingRemoval(val title: String, val message: String, action: () -> Unit) {
    private var pending: (() -> Unit)? = action

    fun resolve(confirmed: Boolean) {
        val action = pending
        pending = null
        if (confirmed) action?.invoke()
    }

    companion object {
        fun archive(id: String?, name: String?, purge: (String?) -> Unit): PendingRemoval {
            val scope = if (id == null) UiText.outside_projects else UiText.label_in(name)
            return PendingRemoval(UiText.delete_archived_sessions,
                UiText.all_archived_sessions_and_their_messages_will(scope)) {
                purge(id)
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun RemovalConfirmation(removal: PendingRemoval, dismiss: () -> Unit) {
    val colors = LocalBloomColors.current
    fun finish(confirmed: Boolean) {
        dismiss()
        removal.resolve(confirmed)
    }
    ModalBottomSheet(
        sheetState = androidx.compose.material3.rememberModalBottomSheetState(skipPartiallyExpanded = true),
        onDismissRequest = { finish(false) }, containerColor = colors.pane,
        shape = BloomShape(topStart = 28.dp, topEnd = 28.dp),
        dragHandle = { BloomSheetDragHandle() },
    ) {
        Column(Modifier.fillMaxWidth().bloomSheetScroll().padding(20.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(removal.title, style = MaterialTheme.typography.titleLarge, color = colors.ink)
            Text(removal.message, color = colors.dim)
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                TextButton(onClick = { finish(false) }) { Text(UiText.cancel, color = colors.ink) }
                Button(onClick = { finish(true) }, colors = ButtonDefaults.buttonColors(containerColor = colors.error)) {
                    Text(UiText.delete)
                }
            }
        }
    }
}
