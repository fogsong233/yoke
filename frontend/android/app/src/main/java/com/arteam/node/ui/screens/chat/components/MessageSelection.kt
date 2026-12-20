package com.arteam.node.ui.screens.chat.components

import com.arteam.node.UiText
import android.view.ActionMode
import android.view.Menu
import android.view.MenuItem
import android.view.View
import androidx.compose.runtime.*
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.platform.*
import androidx.compose.ui.text.AnnotatedString
import kotlin.math.roundToInt

// SelectionContainer supplies the selected annotated text synchronously to its clipboard.
// Route just that write to the composer for Quote. Never read or replace the system clipboard.
internal class SelectionClipboard(private val system: ClipboardManager) : ClipboardManager by system {
    private var receiver: ((String) -> Unit)? = null

    override fun setText(annotatedString: AnnotatedString) {
        val target = receiver
        if (target == null) system.setText(annotatedString)
        else if (annotatedString.isNotBlank()) target(annotatedString.text)
    }

    fun quote(copySelection: () -> Unit, onQuote: (String) -> Unit) {
        receiver = onQuote
        try {
            copySelection()
        } finally {
            receiver = null
        }
    }
}

@Composable
internal fun MessageSelection(
    onQuote: (String) -> Unit,
    onCopyAll: () -> Unit,
    content: @Composable () -> Unit,
) {
    val system = LocalClipboardManager.current
    val view = LocalView.current
    val clipboard = remember(system) { SelectionClipboard(system) }
    val quote by rememberUpdatedState(onQuote)
    val copyAll by rememberUpdatedState(onCopyAll)
    val focus = LocalFocusManager.current
    val toolbar = remember(view, clipboard, focus) {
        MessageToolbar(view, { copy -> clipboard.quote(copy, quote) }) {
            // Copy all bypasses SelectionContainer's copy action. Release its handles too,
            // otherwise a feedback recomposition opens the floating toolbar again.
            focus.clearFocus()
            copyAll()
        }
    }
    DisposableEffect(toolbar) { onDispose { toolbar.hide() } }
    CompositionLocalProvider(LocalClipboardManager provides clipboard, LocalTextToolbar provides toolbar) {
        content()
    }
}

private class MessageToolbar(
    private val host: View,
    private val quote: (() -> Unit) -> Unit,
    private val copyAll: () -> Unit,
) : TextToolbar, ActionMode.Callback2() {
    private var mode: ActionMode? = null
    private var bounds = Rect.Zero
    private var copy: (() -> Unit)? = null
    private var selectAll: (() -> Unit)? = null
    override val status get() = if (mode == null) TextToolbarStatus.Hidden else TextToolbarStatus.Shown

    override fun showMenu(
        rect: Rect, onCopyRequested: (() -> Unit)?, onPasteRequested: (() -> Unit)?,
        onCutRequested: (() -> Unit)?, onSelectAllRequested: (() -> Unit)?,
    ) {
        bounds = rect
        copy = onCopyRequested
        selectAll = onSelectAllRequested
        if (mode == null) mode = host.startActionMode(this, ActionMode.TYPE_FLOATING)
        else {
            mode?.invalidate()
            mode?.invalidateContentRect()
        }
    }

    override fun hide() {
        mode?.finish()
        mode = null
    }

    override fun onGetContentRect(mode: ActionMode, view: View, outRect: android.graphics.Rect) {
        outRect.set(bounds.left.roundToInt(), bounds.top.roundToInt(),
            bounds.right.roundToInt(), bounds.bottom.roundToInt())
    }

    override fun onCreateActionMode(mode: ActionMode, menu: Menu): Boolean {
        menu.add(0, android.R.id.copy, 0, UiText.copy)
        menu.add(0, 1, 1, UiText.quote)
        menu.add(0, android.R.id.selectAll, 2, UiText.select_all)
        menu.add(0, 2, 3, UiText.copy_all)
        onPrepareActionMode(mode, menu)
        return true
    }

    override fun onPrepareActionMode(mode: ActionMode, menu: Menu): Boolean {
        menu.findItem(android.R.id.copy).isVisible = copy != null
        menu.findItem(1).isVisible = copy != null
        menu.findItem(android.R.id.selectAll).isVisible = selectAll != null
        return true
    }

    override fun onActionItemClicked(mode: ActionMode, item: MenuItem): Boolean {
        when (item.itemId) {
            android.R.id.copy -> copy?.invoke()
            1 -> copy?.let(quote)
            android.R.id.selectAll -> {
                selectAll?.invoke()
                return true
            }
            2 -> copyAll()
            else -> return false
        }
        mode.finish()
        return true
    }

    override fun onDestroyActionMode(mode: ActionMode) {
        if (this.mode === mode) this.mode = null
    }
}
