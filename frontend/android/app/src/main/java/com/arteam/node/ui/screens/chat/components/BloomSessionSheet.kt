package com.arteam.node.ui.screens.chat.components

import com.arteam.node.core.UiText
import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.arteam.node.ui.theme.BloomEase
import com.arteam.node.ui.theme.BloomSnappyEase
import com.arteam.node.ui.theme.BloomShape
import com.arteam.node.ui.theme.LocalBloomColors
import kotlinx.coroutines.launch

internal fun dismissSessionSheet(fraction: Float, speedDp: Float) =
    speedDp > 650f || (fraction > .28f && speedDp > -300f)

@Composable
internal fun BloomSessionSheet(
    onDismiss: () -> Unit,
    content: @Composable ColumnScope.(close: () -> Unit) -> Unit,
) {
    val sheet = remember { Animatable(1f) }
    val scope = rememberCoroutineScope()
    val density = LocalDensity.current.density
    val dismiss by rememberUpdatedState(onDismiss)
    var height by remember { mutableFloatStateOf(1f) }
    var closing by remember { mutableStateOf(false) }
    var drag by remember { mutableFloatStateOf(0f) }
    fun close() {
        if (closing) return
        closing = true
        scope.launch {
            sheet.snapTo((sheet.value + drag).coerceIn(0f, 1f))
            drag = 0f
            sheet.animateTo(1f, tween(215, easing = BloomSnappyEase))
            dismiss()
        }
    }
    LaunchedEffect(Unit) { sheet.animateTo(0f, tween(400, easing = BloomEase)) }
    BackHandler { close() }
    Box(Modifier.fillMaxSize().imePadding(), contentAlignment = Alignment.BottomCenter) {
        Box(Modifier.matchParentSize().graphicsLayer { alpha = (1f - sheet.value - drag).coerceIn(0f, 1f) }
            .background(Color(0x55111427))
            // Consume drags beyond touch slop so lifting a finger cannot dismiss the sheet.
            .pointerInput(Unit) { detectDragGestures { change, _ -> change.consume() } }
            .clickable(remember { MutableInteractionSource() }, null) { close() })
        Column(Modifier.fillMaxWidth().fillMaxHeight(.94f), verticalArrangement = Arrangement.Bottom) {
            Column(Modifier.fillMaxWidth().onSizeChanged { height = it.height.coerceAtLeast(1).toFloat() }
                .offset { androidx.compose.ui.unit.IntOffset(0, ((sheet.value + drag) * height).toInt()) }
                .clip(BloomShape(topStart = 28.dp, topEnd = 28.dp))
                .background(LocalBloomColors.current.bg).navigationBarsPadding()
                .semantics { paneTitle = UiText.session_activity }) {
                Box(Modifier.fillMaxWidth().draggable(
                    state = rememberDraggableState { delta -> drag = (drag + delta / height).coerceIn(0f, 1f) },
                    orientation = Orientation.Vertical, enabled = !closing,
                    onDragStopped = { speed ->
                        if (dismissSessionSheet(drag, speed / density)) close()
                        else {
                            sheet.snapTo(drag)
                            drag = 0f
                            sheet.animateTo(0f, tween(330, easing = BloomEase))
                        }
                    },
                ), contentAlignment = Alignment.Center) { BloomSheetDragHandle() }
                content { close() }
            }
        }
    }
}
