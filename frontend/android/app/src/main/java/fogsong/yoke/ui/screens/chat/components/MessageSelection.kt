package fogsong.yoke.ui.screens.chat.components

import fogsong.yoke.ui.components.withSelectedFormulas
import fogsong.yoke.core.UiText
import android.view.ActionMode
import android.view.Menu
import android.view.MenuItem
import android.view.View
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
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
        val selection = annotatedString.withSelectedFormulas()
        if (target == null) system.setText(selection)
        else if (selection.isNotBlank()) target(selection.text)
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
        // Observe even taps consumed by a link or the selection container. Leave
        // long presses, scrolling and handle drags to their original recognizers.
        Box(Modifier.pointerInput(toolbar, focus) {
            awaitEachGesture {
                val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
                if (!toolbar.hasSelection) return@awaitEachGesture
                do {
                    val change = awaitPointerEvent(PointerEventPass.Initial).changes.singleOrNull()
                        ?: return@awaitEachGesture
                    if (change.id != down.id ||
                        change.uptimeMillis - down.uptimeMillis >= viewConfiguration.longPressTimeoutMillis ||
                        (change.position - down.position).getDistance() > viewConfiguration.touchSlop
                    ) return@awaitEachGesture
                } while (change.pressed)
                toolbar.hide()
                focus.clearFocus()
            }
        }) { content() }
    }
}

private class MessageToolbar(
    private val host: View,
    private val quote: (() -> Unit) -> Unit,
    private val copyAll: () -> Unit,
) : TextToolbar, ActionMode.Callback2() {
    // ActionMode can be dismissed by the system while handles are still active.
    var hasSelection = false
        private set
    private var mode: ActionMode? = null
    private var bounds = Rect.Zero
    private var copy: (() -> Unit)? = null
    private var selectAll: (() -> Unit)? = null
    override val status get() = if (mode == null) TextToolbarStatus.Hidden else TextToolbarStatus.Shown

    override fun showMenu(
        rect: Rect, onCopyRequested: (() -> Unit)?, onPasteRequested: (() -> Unit)?,
        onCutRequested: (() -> Unit)?, onSelectAllRequested: (() -> Unit)?,
    ) {
        hasSelection = true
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
        hasSelection = false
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
