package fogsong.yoke.ui.components

import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalHapticFeedback
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import kotlin.math.roundToInt

internal data class MessageAnchor(val list: LazyListState, val key: String)
internal val LocalMessageAnchor = compositionLocalOf<MessageAnchor?> { null }

@Composable
internal fun rememberMessageFold(onClose: () -> Unit): MessageFold {
    val scope = rememberCoroutineScope()
    val anchor = LocalMessageAnchor.current
    val feedback = LocalHapticFeedback.current
    val close by rememberUpdatedState(onClose)
    return remember(scope, anchor, feedback) {
        MessageFold(scope, anchor) {
            feedback.performHapticFeedback(HapticFeedbackType.TextHandleMove)
            close()
        }
    }
}

internal class MessageFold(
    private val scope: CoroutineScope,
    private val anchor: MessageAnchor?,
    private val close: () -> Unit,
) {
    private var tapY = 0
    private var measured = 0
    private var displayed by mutableIntStateOf(-1)

    // Observe the second press even when a child handles it (e.g. a code block).
    // Plain text uses detectTapGestures; a nested fold consumes its own double tap.
    val bounds = Modifier.pointerInput(this) {
        awaitEachGesture {
            tapY = awaitFirstDown(false, PointerEventPass.Initial).position.y.roundToInt()
        }
    }.clipToBounds().layout { measurable, constraints ->
        val child = measurable.measure(constraints)
        measured = child.height
        val height = if (displayed < 0) measured else displayed.coerceIn(constraints.minHeight, constraints.maxHeight)
        layout(child.width, height) { child.place(0, 0) }
    }

    val collapse: () -> Unit = { collapseAtTap(close) }

    fun modifier(open: Boolean): Modifier = if (open) bounds.then(gestures(collapse)) else bounds

    fun gestures(action: () -> Unit) = Modifier.pointerInput(action) {
        detectTapGestures(onDoubleTap = { action() })
    }

    // A reverse list grows upward. Publish each measured animation frame together
    // with its matching scroll offset so even a multi-screen row stays composed.
    fun collapseAtTap(action: () -> Unit, headerCenter: Int? = null) {
        if (displayed >= 0) return
        val item = anchor?.list?.layoutInfo?.visibleItemsInfo?.firstOrNull { it.key == anchor.key }
        if (anchor != null && item != null && measured > 0) {
            val initial = measured
            val y = tapY.coerceIn(0, initial)
            displayed = initial
            scope.launch {
                try {
                    var stable = 0
                    while (stable < 3 && !anchor.list.isScrollInProgress) {
                        withFrameNanos {
                            val height = measured
                            if (displayed == height) stable++ else stable = 0
                            if (displayed != height || stable == 3) {
                                val localY = if (stable == 3) headerCenter ?: height / 2
                                    else (y.toFloat() * height / initial).roundToInt()
                                displayed = height
                                anchor.list.requestScrollToItem(item.index, -item.offset - (initial - height) + y - localY)
                            }
                        }
                    }
                } finally {
                    displayed = -1
                }
            }
        }
        action()
    }
}
