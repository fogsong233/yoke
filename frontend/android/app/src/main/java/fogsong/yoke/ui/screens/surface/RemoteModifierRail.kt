package fogsong.yoke.ui.screens.surface

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.waitForUpOrCancellation
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.SwapVert
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import fogsong.yoke.core.UiText

internal val LANDSCAPE_LEFT_RAIL_WIDTH = 56.dp
internal val PORTRAIT_LEFT_RAIL_WIDTH = 44.dp

private val RailIdleBg = Color(0xFF000000)
private val RailZoomStealthBg = Color(0x24000000)
private val RailPortraitBg = Color(0x8C10131A)
private val RailActiveBg = Color(0x662563EB)
private val RailActiveBorder = Color(0xCC60A5FA)
private val RailDivider = Color.White.copy(alpha = 0.14f)

/**
 * Left-edge 3-box quick modifier rail:
 * 1. Scroll mode (latch/hold -> subsequent drags scroll)
 * 2. Right-click hold (hold while tapping -> right click; quick tap -> one-shot right click)
 * 3. Ctrl hold (hold while clicking/scrolling/dragging -> Ctrl modifier; quick tap -> toggle Ctrl)
 *
 * Uses raw multi-touch pointerInput so holding any box with the left thumb works simultaneously
 * with canvas taps, scrolls, and drags from the right hand.
 */
@Composable
internal fun RemoteModifierRail(
    modifiers: RemoteModifierState,
    landscape: Boolean,
    translucentOverlay: Boolean,
    supportsDesktopModifiers: Boolean = true,
    modifier: Modifier = Modifier,
) {
    val haptic = LocalHapticFeedback.current
    if (landscape) {
        val bg = if (translucentOverlay) RailZoomStealthBg else RailIdleBg
        val idleAlpha = if (translucentOverlay) 0.24f else 0.40f
        Column(
            modifier = modifier
                .windowInsetsPadding(WindowInsets.displayCutout.only(WindowInsetsSides.Start))
                .width(LANDSCAPE_LEFT_RAIL_WIDTH)
                .fillMaxHeight()
                .background(bg),
        ) {
            ModifierSlot(
                active = modifiers.scrollModeActive,
                latched = modifiers.scrollLatched,
                label = UiText.remote_scroll_mode,
                idleAlpha = idleAlpha,
                icon = { tint -> Icon(Icons.Rounded.SwapVert, null, Modifier.size(18.dp), tint = tint) },
                modifier = Modifier.fillMaxWidth().weight(1f),
                onDown = { t ->
                    haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                    modifiers.onScrollPressDown(t)
                },
                onUp = modifiers::onScrollPressUp,
                onCancel = modifiers::onScrollPressCancel,
                onAccessibilityToggle = {
                    modifiers.onScrollPressDown(0L)
                    modifiers.onScrollPressUp(10L)
                },
            )
            if (supportsDesktopModifiers) {
                HorizontalDivider(thickness = 1.dp, color = RailDivider)
                ModifierSlot(
                    active = modifiers.rightClickActive,
                    latched = modifiers.rightClickOneShot,
                    label = UiText.remote_right,
                    idleAlpha = idleAlpha,
                    icon = null,
                    modifier = Modifier.fillMaxWidth().weight(1f),
                    onDown = { t ->
                        haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                        modifiers.onRightClickPressDown(t)
                    },
                    onUp = modifiers::onRightClickPressUp,
                    onCancel = modifiers::onRightClickPressCancel,
                    onAccessibilityToggle = {
                        modifiers.onRightClickPressDown(0L)
                        modifiers.onRightClickPressUp(10L)
                    },
                )
                HorizontalDivider(thickness = 1.dp, color = RailDivider)
                ModifierSlot(
                    active = modifiers.ctrlActive,
                    latched = modifiers.ctrlLatched,
                    label = SurfaceModifier.CTRL.label,
                    idleAlpha = idleAlpha,
                    icon = null,
                    modifier = Modifier.fillMaxWidth().weight(1f),
                    onDown = { t ->
                        haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                        modifiers.onCtrlPressDown(t)
                    },
                    onUp = modifiers::onCtrlPressUp,
                    onCancel = modifiers::onCtrlPressCancel,
                    onAccessibilityToggle = {
                        modifiers.onCtrlPressDown(0L)
                        modifiers.onCtrlPressUp(10L)
                    },
                )
            }
        }
    } else {
        // Compact floating translucent pill column on left-center in portrait mode.
        val shape = RoundedCornerShape(topEnd = 14.dp, bottomEnd = 14.dp)
        Column(
            modifier = modifier
                .windowInsetsPadding(WindowInsets.displayCutout.only(WindowInsetsSides.Start))
                .width(PORTRAIT_LEFT_RAIL_WIDTH)
                .clip(shape)
                .background(RailPortraitBg)
                .border(1.dp, Color.White.copy(alpha = 0.14f), shape),
        ) {
            ModifierSlot(
                active = modifiers.scrollModeActive,
                latched = modifiers.scrollLatched,
                label = UiText.remote_scroll_mode,
                idleAlpha = 0.45f,
                icon = { tint -> Icon(Icons.Rounded.SwapVert, null, Modifier.size(16.dp), tint = tint) },
                height = 58.dp,
                onDown = { t ->
                    haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                    modifiers.onScrollPressDown(t)
                },
                onUp = modifiers::onScrollPressUp,
                onCancel = modifiers::onScrollPressCancel,
                onAccessibilityToggle = {
                    modifiers.onScrollPressDown(0L)
                    modifiers.onScrollPressUp(10L)
                },
            )
            if (supportsDesktopModifiers) {
                HorizontalDivider(thickness = 1.dp, color = RailDivider)
                ModifierSlot(
                    active = modifiers.rightClickActive,
                    latched = modifiers.rightClickOneShot,
                    label = UiText.remote_right,
                    idleAlpha = 0.45f,
                    icon = null,
                    height = 58.dp,
                    onDown = { t ->
                        haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                        modifiers.onRightClickPressDown(t)
                    },
                    onUp = modifiers::onRightClickPressUp,
                    onCancel = modifiers::onRightClickPressCancel,
                    onAccessibilityToggle = {
                        modifiers.onRightClickPressDown(0L)
                        modifiers.onRightClickPressUp(10L)
                    },
                )
                HorizontalDivider(thickness = 1.dp, color = RailDivider)
                ModifierSlot(
                    active = modifiers.ctrlActive,
                    latched = modifiers.ctrlLatched,
                    label = SurfaceModifier.CTRL.label,
                    idleAlpha = 0.45f,
                    icon = null,
                    height = 58.dp,
                    onDown = { t ->
                        haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                        modifiers.onCtrlPressDown(t)
                    },
                    onUp = modifiers::onCtrlPressUp,
                    onCancel = modifiers::onCtrlPressCancel,
                    onAccessibilityToggle = {
                        modifiers.onCtrlPressDown(0L)
                        modifiers.onCtrlPressUp(10L)
                    },
                )
            }
        }
    }
}

@Composable
private fun ModifierSlot(
    active: Boolean,
    latched: Boolean,
    label: String,
    idleAlpha: Float,
    icon: (@Composable (Color) -> Unit)?,
    modifier: Modifier = Modifier,
    height: Dp? = null,
    onDown: (Long) -> Unit,
    onUp: (Long) -> Unit,
    onCancel: () -> Unit,
    onAccessibilityToggle: () -> Unit,
) {
    val latestOnDown by rememberUpdatedState(onDown)
    val latestOnUp by rememberUpdatedState(onUp)
    val latestOnCancel by rememberUpdatedState(onCancel)
    val latestOnA11yToggle by rememberUpdatedState(onAccessibilityToggle)
    val tint = if (active) Color.White else Color.White.copy(alpha = idleAlpha)
    val baseMod = if (height != null) modifier.fillMaxWidth().height(height) else modifier
    Box(
        modifier = baseMod
            .background(if (active) RailActiveBg else Color.Transparent)
            .then(
                if (active) Modifier.border(1.dp, RailActiveBorder) else Modifier,
            )
            .semantics {
                contentDescription = label
                role = Role.Button
                selected = active
                onClick(label = label) {
                    latestOnA11yToggle()
                    true
                }
            }
            .pointerInput(label) {
                awaitEachGesture {
                    val down = awaitFirstDown(requireUnconsumed = false)
                    down.consume()
                    latestOnDown(down.uptimeMillis)
                    var settled = false
                    try {
                        val up = waitForUpOrCancellation()
                        settled = true
                        if (up != null) {
                            up.consume()
                            latestOnUp(up.uptimeMillis)
                        } else {
                            latestOnCancel()
                        }
                    } finally {
                        if (!settled) latestOnCancel()
                    }
                }
            }
            .padding(horizontal = 3.dp, vertical = 4.dp),
        contentAlignment = Alignment.Center,
    ) {
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            icon?.invoke(tint)
            Text(
                text = label,
                color = tint,
                fontSize = 11.sp,
                fontWeight = if (active) FontWeight.SemiBold else FontWeight.Medium,
                maxLines = 1,
            )
            if (latched) {
                Box(
                    Modifier
                        .size(4.dp)
                        .clip(RoundedCornerShape(50))
                        .background(Color(0xFF93C5FD)),
                )
            }
        }
    }
}
