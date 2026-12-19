package com.arteam.node.ui.components

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.Send
import androidx.compose.material.icons.rounded.Bolt
import androidx.compose.material.icons.rounded.Stop
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.unit.IntSize
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlin.math.hypot
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.arteam.node.data.model.RunState
import com.arteam.node.ui.theme.LocalSemanticColors

/**
 * Custom expressive Bloom orb wrapping an agent avatar with animated state rings.
 */
@Composable
internal fun BloomAgentOrb(
    avatar: String,
    accentColor: Color,
    runState: RunState,
    modifier: Modifier = Modifier,
    size: Dp = 32.dp,
) {
    val active = runState == RunState.WORKING || runState == RunState.WAITING
    val infinite = rememberInfiniteTransition(label = "orb")
    val pulse by if (active) {
        infinite.animateFloat(
            initialValue = 0f,
            targetValue = 1f,
            animationSpec = infiniteRepeatable(
                animation = tween(if (runState == RunState.WORKING) 1400 else 2200, easing = FastOutSlowInEasing),
                repeatMode = RepeatMode.Restart,
            ),
            label = "orb_pulse",
        )
    } else {
        remember { androidx.compose.runtime.mutableFloatStateOf(0f) }
    }
    val rotation by if (runState == RunState.WORKING) {
        infinite.animateFloat(
            initialValue = 0f,
            targetValue = 360f,
            animationSpec = infiniteRepeatable(
                animation = tween(2800, easing = LinearEasing),
                repeatMode = RepeatMode.Restart,
            ),
            label = "orb_arc",
        )
    } else {
        remember { androidx.compose.runtime.mutableFloatStateOf(0f) }
    }

    val ringColor = when (runState) {
        RunState.WORKING -> accentColor
        RunState.WAITING -> LocalSemanticColors.current.warningAccent
        RunState.SLEEPING -> MaterialTheme.colorScheme.outline.copy(alpha = 0.5f)
        RunState.IDLE -> accentColor.copy(alpha = 0.25f)
    }

    Box(modifier = modifier.size(size), contentAlignment = Alignment.Center) {
        Canvas(modifier = Modifier.size(size)) {
            val radius = this.size.minDimension / 2f
            if (active) {
                drawCircle(
                    color = ringColor.copy(alpha = (1f - pulse) * 0.35f),
                    radius = radius * (0.78f + pulse * 0.22f),
                )
            }
            drawCircle(
                color = accentColor.copy(alpha = if (runState == RunState.SLEEPING) 0.1f else 0.18f),
                radius = radius * 0.82f,
            )
            if (runState == RunState.WORKING) {
                val stroke = 2.dp.toPx()
                val inset = stroke
                drawArc(
                    color = ringColor,
                    startAngle = rotation,
                    sweepAngle = 110f,
                    useCenter = false,
                    topLeft = Offset(inset, inset),
                    size = Size(this.size.width - inset * 2, this.size.height - inset * 2),
                    style = Stroke(width = stroke, cap = StrokeCap.Round),
                )
            } else {
                drawCircle(
                    color = ringColor,
                    radius = radius * 0.82f,
                    style = Stroke(width = 1.2.dp.toPx()),
                )
            }
        }
        Text(
            text = avatar.ifBlank { "✦" },
            fontSize = (size.value * 0.44f).sp,
            fontWeight = FontWeight.SemiBold,
            color = if (runState == RunState.SLEEPING) MaterialTheme.colorScheme.onSurfaceVariant else accentColor,
        )
    }
}

/**
 * Custom Canvas circular context-window meter inspired by Bloom's ModelMeter.
 */
@Composable
internal fun ContextRingMeter(
    ratio: Float,
    modifier: Modifier = Modifier,
    size: Dp = 20.dp,
    strokeWidth: Dp = 2.5.dp,
) {
    val clamped = ratio.coerceIn(0f, 1f)
    val animatedSweep by animateFloatAsState(
        targetValue = clamped * 360f,
        animationSpec = spring(stiffness = Spring.StiffnessMediumLow),
        label = "context_sweep",
    )
    val semantic = LocalSemanticColors.current
    val track = MaterialTheme.colorScheme.surfaceContainerHighest
    val fill = when {
        clamped >= 0.90f -> MaterialTheme.colorScheme.error
        clamped >= 0.75f -> semantic.warningAccent
        else -> MaterialTheme.colorScheme.primary
    }

    Canvas(modifier = modifier.size(size)) {
        val stroke = strokeWidth.toPx()
        val inset = stroke / 2f
        val arcSize = Size(this.size.width - stroke, this.size.height - stroke)
        drawArc(
            color = track,
            startAngle = 0f,
            sweepAngle = 360f,
            useCenter = false,
            topLeft = Offset(inset, inset),
            size = arcSize,
            style = Stroke(width = stroke, cap = StrokeCap.Round),
        )
        if (animatedSweep > 1f) {
            drawArc(
                color = fill,
                startAngle = -90f,
                sweepAngle = animatedSweep,
                useCenter = false,
                topLeft = Offset(inset, inset),
                size = arcSize,
                style = Stroke(width = stroke, cap = StrokeCap.Round),
            )
        }
    }
}

/**
 * Animated gradient shimmer bar shown while an agent is actively thinking.
 */
@Composable
internal fun ThinkingShimmerBar(modifier: Modifier = Modifier) {
    val infinite = rememberInfiniteTransition(label = "shimmer")
    val shift by infinite.animateFloat(
        initialValue = -0.6f,
        targetValue = 1.6f,
        animationSpec = infiniteRepeatable(
            animation = tween(1350, easing = FastOutSlowInEasing),
            repeatMode = RepeatMode.Restart,
        ),
        label = "shimmer_shift",
    )
    val primary = MaterialTheme.colorScheme.primary
    val secondary = MaterialTheme.colorScheme.tertiary
    val track = MaterialTheme.colorScheme.surfaceContainerHighest

    Canvas(
        modifier = modifier
            .fillMaxWidth()
            .height(3.dp)
            .clip(CircleShape),
    ) {
        drawRoundRect(color = track, cornerRadius = CornerRadius(size.height / 2f))
        val w = size.width
        drawRoundRect(
            brush = Brush.horizontalGradient(
                colors = listOf(Color.Transparent, primary.copy(alpha = 0.85f), secondary.copy(alpha = 0.9f), Color.Transparent),
                startX = (shift - 0.35f) * w,
                endX = (shift + 0.35f) * w,
            ),
            cornerRadius = CornerRadius(size.height / 2f),
        )
    }
}

/**
 * Smooth animated blinking pill cursor for live streaming agent replies.
 */
@Composable
internal fun StreamingCursor(modifier: Modifier = Modifier) {
    val infinite = rememberInfiniteTransition(label = "cursor")
    val alpha by infinite.animateFloat(
        initialValue = 1f,
        targetValue = 0.2f,
        animationSpec = infiniteRepeatable(
            animation = tween(550, easing = FastOutSlowInEasing),
            repeatMode = RepeatMode.Reverse,
        ),
        label = "cursor_alpha",
    )
    Box(
        modifier = modifier
            .size(width = 7.dp, height = 16.dp)
            .graphicsLayer { this.alpha = alpha }
            .background(MaterialTheme.colorScheme.primary, RoundedCornerShape(3.dp)),
    )
}

/**
 * Smooth animated pill quota meter for sidebar & device status cards.
 */
@Composable
internal fun QuotaProgressBar(
    utilization: Float,
    modifier: Modifier = Modifier,
) {
    val clamped = utilization.coerceIn(0f, 1f)
    val animated by animateFloatAsState(
        targetValue = clamped,
        animationSpec = spring(dampingRatio = 0.85f, stiffness = Spring.StiffnessMediumLow),
        label = "quota_bar",
    )
    val semantic = LocalSemanticColors.current
    val track = MaterialTheme.colorScheme.surfaceContainerHighest
    val color = when {
        clamped >= 0.90f -> MaterialTheme.colorScheme.error
        clamped >= 0.72f -> semantic.warningAccent
        else -> MaterialTheme.colorScheme.primary
    }

    Canvas(
        modifier = modifier
            .fillMaxWidth()
            .height(6.dp)
            .clip(CircleShape),
    ) {
        drawRoundRect(color = track, cornerRadius = CornerRadius(size.height / 2f))
        val fillW = (size.width * animated).coerceAtLeast(if (animated > 0.01f) size.height else 0f)
        if (fillW > 0f) {
            drawRoundRect(
                color = color,
                size = Size(fillW, size.height),
                cornerRadius = CornerRadius(size.height / 2f),
            )
        }
    }
}

/**
 * Tactile spring-scaled press container for expressive quick-action cards.
 */
@Composable
internal fun BouncySurfaceCard(
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    containerColor: Color = MaterialTheme.colorScheme.surfaceContainerLow,
    shape: androidx.compose.ui.graphics.Shape = RoundedCornerShape(22.dp),
    content: @Composable () -> Unit,
) {
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale by animateFloatAsState(
        targetValue = if (pressed) 0.965f else 1f,
        animationSpec = spring(dampingRatio = Spring.DampingRatioMediumBouncy, stiffness = Spring.StiffnessMedium),
        label = "bouncy_scale",
    )
    Surface(
        modifier = modifier
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
            }
            .clip(shape)
            .clickable(interactionSource = interaction, indication = null, onClick = onClick),
        shape = shape,
        color = containerColor,
        content = content,
    )
}

internal enum class ComposerActionMode { SEND, STEER, STOP, DISABLED }

/**
 * Custom morphing composer button smoothly transitioning between Send, Steer (busy + text), and Stop (busy + empty).
 */
@Composable
internal fun MorphingComposerButton(
    mode: ComposerActionMode,
    onSend: () -> Unit,
    onSteer: () -> Unit,
    onStop: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val bg = when (mode) {
        ComposerActionMode.SEND -> MaterialTheme.colorScheme.primary
        ComposerActionMode.STEER -> MaterialTheme.colorScheme.tertiary
        ComposerActionMode.STOP -> MaterialTheme.colorScheme.errorContainer
        ComposerActionMode.DISABLED -> MaterialTheme.colorScheme.surfaceContainerHighest
    }
    val fg = when (mode) {
        ComposerActionMode.SEND -> MaterialTheme.colorScheme.onPrimary
        ComposerActionMode.STEER -> MaterialTheme.colorScheme.onTertiary
        ComposerActionMode.STOP -> MaterialTheme.colorScheme.onErrorContainer
        ComposerActionMode.DISABLED -> MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.5f)
    }
    val enabled = mode != ComposerActionMode.DISABLED
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale by animateFloatAsState(
        targetValue = if (pressed && enabled) 0.9f else 1f,
        animationSpec = spring(dampingRatio = Spring.DampingRatioMediumBouncy, stiffness = Spring.StiffnessMedium),
        label = "composer_btn_scale",
    )

    Surface(
        modifier = modifier
            .size(44.dp)
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
            }
            .clip(if (mode == ComposerActionMode.STOP) RoundedCornerShape(14.dp) else CircleShape)
            .clickable(enabled = enabled, interactionSource = interaction, indication = null) {
                when (mode) {
                    ComposerActionMode.SEND -> onSend()
                    ComposerActionMode.STEER -> onSteer()
                    ComposerActionMode.STOP -> onStop()
                    ComposerActionMode.DISABLED -> Unit
                }
            },
        color = bg,
        shape = if (mode == ComposerActionMode.STOP) RoundedCornerShape(14.dp) else CircleShape,
    ) {
        Box(contentAlignment = Alignment.Center) {
            AnimatedContent(
                targetState = mode,
                transitionSpec = {
                    (fadeIn(tween(150)) + scaleIn(initialScale = 0.7f, animationSpec = tween(150))) togetherWith
                        (fadeOut(tween(120)) + scaleOut(targetScale = 0.7f, animationSpec = tween(120)))
                },
                label = "composer_icon",
            ) { target ->
                val icon = when (target) {
                    ComposerActionMode.STEER -> Icons.Rounded.Bolt
                    ComposerActionMode.STOP -> Icons.Rounded.Stop
                    else -> Icons.AutoMirrored.Rounded.Send
                }
                val desc = when (target) {
                    ComposerActionMode.SEND -> "发送"
                    ComposerActionMode.STEER -> "实时插话"
                    ComposerActionMode.STOP -> "停止"
                    ComposerActionMode.DISABLED -> "发送"
                }
                Icon(icon, contentDescription = desc, tint = fg, modifier = Modifier.size(20.dp))
            }
        }
    }
}

internal fun parseHexColor(hex: String, fallback: Color): Color = runCatching {
    val cleaned = hex.trim().removePrefix("#")
    val value = cleaned.toLong(16)
    when (cleaned.length) {
        6 -> Color(0xFF000000L or value)
        8 -> Color(value)
        else -> fallback
    }
}.getOrDefault(fallback)

/**
 * Custom radial circular reveal transition matching Bloom's web reveal() curve:
 * cubic-bezier(0.2, 0.8, 0.2, 1), expanding from the last tapped point (or center).
 */
@Composable
internal fun CircularRevealPulse(
    triggerKey: Any,
    origin: Offset?,
    rippleColor: Color,
    modifier: Modifier = Modifier,
    content: @Composable () -> Unit,
) {
    val progress = remember { Animatable(1f) }
    var lastKey by remember { mutableStateOf<Any?>(triggerKey) }
    var containerSize by remember { mutableStateOf(IntSize.Zero) }

    LaunchedEffect(triggerKey) {
        if (lastKey != triggerKey) {
            lastKey = triggerKey
            progress.snapTo(0f)
            progress.animateTo(
                targetValue = 1f,
                animationSpec = tween(durationMillis = 440, easing = CubicBezierEasing(0.2f, 0.8f, 0.2f, 1f)),
            )
        }
    }

    val p = progress.value
    Box(
        modifier = modifier
            .onSizeChanged { containerSize = it }
            .drawWithContent {
                drawContent()
                if (p < 0.999f && containerSize.width > 0 && containerSize.height > 0) {
                    val cx = origin?.x ?: (size.width / 2f)
                    val cy = origin?.y ?: (size.height / 2f)
                    val maxR = hypot(
                        maxOf(cx, size.width - cx),
                        maxOf(cy, size.height - cy),
                    )
                    val radius = maxR * p
                    val ringPath = Path().apply {
                        addOval(Rect(cx - radius, cy - radius, cx + radius, cy + radius))
                    }
                    clipPath(ringPath) {
                        drawCircle(
                            color = rippleColor.copy(alpha = (1f - p) * 0.22f),
                            radius = radius,
                            center = Offset(cx, cy),
                        )
                    }
                    drawCircle(
                        color = rippleColor.copy(alpha = (1f - p) * 0.45f),
                        radius = radius,
                        center = Offset(cx, cy),
                        style = Stroke(width = (3.dp.toPx() * (1f - p)).coerceAtLeast(1f)),
                    )
                }
            },
    ) {
        content()
    }
}
