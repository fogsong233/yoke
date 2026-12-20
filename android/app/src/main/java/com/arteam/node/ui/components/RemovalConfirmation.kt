package com.arteam.node.ui.components

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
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
            val scope = if (id == null) "outside projects" else "in “$name”"
            return PendingRemoval("Delete archived sessions?",
                "All archived sessions $scope and their messages will be permanently deleted. This cannot be undone.") {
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
        onDismissRequest = { finish(false) }, containerColor = colors.pane,
        shape = RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp),
        dragHandle = { BloomSheetDragHandle() },
    ) {
        Column(Modifier.fillMaxWidth().padding(20.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(removal.title, style = MaterialTheme.typography.titleLarge, color = colors.ink)
            Text(removal.message, color = colors.dim)
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                TextButton(onClick = { finish(false) }) { Text("Cancel", color = colors.ink) }
                Button(onClick = { finish(true) }, colors = ButtonDefaults.buttonColors(containerColor = colors.error)) {
                    Text("Delete")
                }
            }
        }
    }
}
