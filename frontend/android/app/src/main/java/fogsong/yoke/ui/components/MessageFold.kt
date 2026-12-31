package fogsong.yoke.ui.components

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.stopScroll
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalHapticFeedback
import kotlinx.coroutines.CompletableDeferred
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
        MessageFold(scope, anchor, { feedback.performHapticFeedback(HapticFeedbackType.TextHandleMove) }) { close() }
    }
}

internal class MessageFold(
    private val scope: CoroutineScope,
    private val anchor: MessageAnchor?,
    private val feedback: () -> Unit,
    private val close: () -> Unit,
) {
    private data class Frame(val height: Int, val topCut: Int)

    private var tapY = 0
    private var measured = 0
    private var closedHeight = 0
    private var headerHeight = 0
    private var frame by mutableStateOf<Frame?>(null)
    private var compact by mutableStateOf<CompletableDeferred<Int>?>(null)

    val header = Modifier.onSizeChanged { headerHeight = it.height }
    // Read the completion token in composition. The last animation frame can
    // remeasure the old expanded child before the close state has recomposed.
    val bounds: Modifier get() = measure(compact)

    private fun measure(ready: CompletableDeferred<Int>?) = Modifier.pointerInput(this) {
        awaitEachGesture {
            // A link or a nested code block may consume the press on the main pass.
            tapY = awaitFirstDown(false, PointerEventPass.Initial).position.y.roundToInt()
        }
    }.clipToBounds().layout { measurable, constraints ->
        val child = measurable.measure(constraints)
        measured = child.height
        val current = frame
        val height = (current?.height ?: child.height).coerceIn(constraints.minHeight, constraints.maxHeight)
        val offset = when {
            current == null -> 0
            ready != null -> (height - child.height) / 2
            else -> -current.topCut.coerceIn(0, (child.height - height).coerceAtLeast(0))
        }
        layout(child.width, height) {
            child.place(0, offset)
            ready?.complete(child.height)
        }
    }

    val collapse: () -> Unit = { collapseAtTap(close) }

    fun modifier(open: Boolean): Modifier = if (open) bounds.then(gestures(collapse))
        else bounds.onSizeChanged { closedHeight = it.height }

    fun gestures(action: () -> Unit) = Modifier.pointerInput(action) {
        detectTapGestures(onDoubleTap = { action() })
    }

    fun collapseAtTap(action: () -> Unit, headerCenter: Int? = null, hiddenHeight: Int? = null) {
        if (frame != null) return
        val initial = measured
        if (initial <= 0) return action()
        val y = tapY.coerceIn(0, initial)
        val target = (hiddenHeight?.let { initial - it }
            ?: closedHeight.takeIf { it > 0 } ?: headerHeight).coerceIn(1, initial)
        feedback()
        frame = Frame(initial, 0)
        scope.launch {
            try {
                val list = anchor?.list
                list?.stopScroll()
                val item = list?.layoutInfo?.visibleItemsInfo?.firstOrNull { it.key == anchor?.key }
                fun align(height: Int, topCut: Int) {
                    if (list == null || item == null) return
                    val index = list.layoutInfo.visibleItemsInfo.firstOrNull { it.key == item.key }?.index ?: return
                    // In a reversed list offsets start at the bottom. Only the removed
                    // pixels below the press move that edge. Padding cancels in this delta.
                    val shift = if (list.layoutInfo.reverseLayout) initial - height - topCut else topCut
                    list.requestScrollToItem(index, -item.offset - shift)
                }
                val cut = y - (headerCenter ?: target / 2)
                Animatable(0f).animateTo(1f, tween(135)) {
                    val height = initial - ((initial - target) * value).roundToInt()
                    val topCut = (cut * value).roundToInt()
                    frame = Frame(height, topCut)
                    align(height, topCut)
                }
                // A live summary may reflow when folded. Keep the clip fixed until
                // the actual compact child has been measured, then commit both deltas.
                val ready = CompletableDeferred<Int>()
                action()
                compact = ready
                val actual = ready.await()
                align(actual, y - (headerCenter ?: actual / 2))
            } finally {
                compact = null
                frame = null
            }
        }
    }
}
