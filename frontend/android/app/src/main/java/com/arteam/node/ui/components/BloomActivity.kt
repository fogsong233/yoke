package com.arteam.node.ui.components

import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import com.arteam.node.ui.theme.BloomShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.material3.MaterialTheme
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.arteam.node.data.model.AgentInfo
import com.arteam.node.data.model.ChatMessage
import com.arteam.node.data.model.MessageStatus
import com.arteam.node.data.model.RunState
import com.arteam.node.logic.StreamMerger
import com.arteam.node.ui.theme.LocalBloomColors
import kotlin.math.PI
import kotlin.math.roundToInt
import kotlin.math.sin

private val READ_PATTERN = Regex("^(read|view|list|search|grep|glob|open|fetch|find|look)", RegexOption.IGNORE_CASE)
private val WRITE_PATTERN = Regex("^(write|writing|edit|apply.?patch|update|create|save|delete|replace)", RegexOption.IGNORE_CASE)
private val THINK_PATTERN = Regex("^(think|reason|plan)", RegexOption.IGNORE_CASE)
private val RUN_PATTERN = Regex("^(run|exec|bash|shell)", RegexOption.IGNORE_CASE)
private val MCP_PREFIX = Regex("^mcp__.+?__")

/**
 * Exact classifier matching `frontend/webview/src/themes/bloom/Activity.tsx#activity`.
 */
internal fun classifyActivityPhase(agent: AgentInfo?, message: ChatMessage? = null): BloomPhase {
    if (agent?.state == RunState.WAITING) return BloomPhase.WAITING
    val live = message?.takeIf { it.status == MessageStatus.STREAMING }
    if (live?.liveThinking != null) return BloomPhase.THINKING
    val activeTool = live?.events?.lastOrNull { ev ->
        ev.kind == "tool_use" && ev.toolResult == null && ev.resultLength == null && ev.durationMs == null
    }
    val rawName = activeTool?.let(StreamMerger::toolNameOf) ?: agent?.activity.orEmpty()
    val label = rawName.replace(MCP_PREFIX, "")
    return when {
        READ_PATTERN.containsMatchIn(label) -> BloomPhase.READING
        WRITE_PATTERN.containsMatchIn(label) -> BloomPhase.WRITING
        THINK_PATTERN.containsMatchIn(label) -> BloomPhase.THINKING
        activeTool != null || RUN_PATTERN.containsMatchIn(label) -> BloomPhase.RUNNING
        else -> BloomPhase.WORKING
    }
}

/**
 * Exact 6-state animated Bloom activity glyph from `Activity.tsx` + `activity.css` (22dp default).
 */
@Composable
internal fun BloomActivityGlyph(
    phase: BloomPhase,
    modifier: Modifier = Modifier,
    size: Dp = 20.dp,
    tint: Color = LocalBloomColors.current.accent,
) {
    val bloom = LocalBloomColors.current
    val infinite = rememberInfiniteTransition(label = "bloom_activity")
    val progress by infinite.animateFloat(
        initialValue = 0f,
        targetValue = 1f,
        animationSpec = infiniteRepeatable(
            animation = tween(
                durationMillis = when (phase) {
                    BloomPhase.READING -> 1300
                    BloomPhase.WRITING -> 950
                    BloomPhase.THINKING -> 1150
                    BloomPhase.WAITING -> 2800
                    BloomPhase.RUNNING -> 900
                    else -> 2200
                },
                easing = if (phase == BloomPhase.THINKING || phase == BloomPhase.WAITING || phase == BloomPhase.WORKING) {
                    LinearEasing
                } else {
                    FastOutSlowInEasing
                },
            ),
            repeatMode = if (phase == BloomPhase.WRITING || phase == BloomPhase.RUNNING) RepeatMode.Reverse else RepeatMode.Restart,
        ),
        label = "activity_p",
    )

    Canvas(modifier = modifier.size(size)) {
        val s = this.size.minDimension / 24f
        when (phase) {
            BloomPhase.READING -> {
                // Book base
                val book = Path().apply {
                    moveTo(12f * s, 7f * s)
                    quadraticTo(7f * s, 3f * s, 2f * s, 5f * s)
                    lineTo(2f * s, 18f * s)
                    quadraticTo(7f * s, 16f * s, 12f * s, 20f * s)
                    quadraticTo(17f * s, 16f * s, 22f * s, 18f * s)
                    lineTo(22f * s, 5f * s)
                    quadraticTo(17f * s, 3f * s, 12f * s, 7f * s)
                    close()
                }
                drawPath(book, color = tint.copy(alpha = 0.38f))
                // Flipping right-to-left page
                val flip = sin(progress * PI).toFloat()
                val pageWidth = (1f - 2f * progress) * 9f * s
                val page = Path().apply {
                    moveTo(12f * s, 7f * s)
                    lineTo(12f * s + pageWidth, (3.2f - flip * 1.6f) * s)
                    lineTo(12f * s + pageWidth, (16.2f - flip * 1.2f) * s)
                    lineTo(12f * s, 20f * s)
                    close()
                }
                drawPath(page, color = tint)
            }
            BloomPhase.WRITING -> {
                drawRoundRect(
                    color = tint.copy(alpha = 0.36f),
                    topLeft = Offset(2f * s, 18.2f * s),
                    size = Size(20f * s, 2.8f * s),
                    cornerRadius = CornerRadius(1.4f * s, 1.4f * s),
                )
                val bobX = (progress - 0.5f) * 3.4f * s
                val bobY = -absSin(progress) * 1.8f * s
                translate(left = bobX, top = bobY) {
                    val pencil = Path().apply {
                        moveTo(5.2f * s, 16.0f * s)
                        lineTo(6.4f * s, 11.2f * s)
                        lineTo(14.5f * s, 3.2f * s)
                        cubicTo(16.0f * s, 1.8f * s, 18.4f * s, 4.2f * s, 17.0f * s, 5.7f * s)
                        lineTo(9.0f * s, 13.8f * s)
                        close()
                    }
                    drawPath(pencil, color = tint)
                }
            }
            BloomPhase.THINKING -> {
                clipRect {
                    val shift = progress * 12f * s
                    val wave = Path().apply {
                        var x = -12f * s + shift
                        moveTo(x, 12f * s)
                        while (x < 36f * s) {
                            quadraticTo(x + 3f * s, 4.5f * s, x + 6f * s, 12f * s)
                            quadraticTo(x + 9f * s, 19.5f * s, x + 12f * s, 12f * s)
                            x += 12f * s
                        }
                    }
                    drawPath(
                        wave,
                        color = tint,
                        style = Stroke(width = 3.2f * s, cap = StrokeCap.Round, join = StrokeJoin.Round),
                    )
                }
            }
            BloomPhase.WAITING -> {
                drawCircle(color = tint.copy(alpha = 0.30f), radius = 10f * s, center = Offset(12f * s, 12f * s))
                rotate(degrees = progress * 360f, pivot = Offset(12f * s, 12f * s)) {
                    drawLine(tint, Offset(12f * s, 12f * s), Offset(12f * s, 6.2f * s), 2.8f * s, cap = StrokeCap.Round)
                }
                drawLine(tint, Offset(12f * s, 12f * s), Offset(16.0f * s, 14.0f * s), 2.8f * s, cap = StrokeCap.Round)
            }
            BloomPhase.RUNNING -> {
                drawRoundRect(
                    color = tint.copy(alpha = 0.28f),
                    topLeft = Offset(1.2f * s, 3.2f * s),
                    size = Size(21.6f * s, 17.6f * s),
                    cornerRadius = CornerRadius(5.5f * s, 5.5f * s),
                )
                val chevron = Path().apply {
                    moveTo(6.2f * s, 9.0f * s)
                    lineTo(9.4f * s, 12.0f * s)
                    lineTo(6.2f * s, 15.0f * s)
                }
                drawPath(chevron, color = tint, style = Stroke(2.6f * s, cap = StrokeCap.Round, join = StrokeJoin.Round))
                val cursorAlpha = if (progress > 0.35f) 1f else 0.2f
                drawRoundRect(
                    color = tint.copy(alpha = cursorAlpha),
                    topLeft = Offset(12.0f * s, 13.8f * s),
                    size = Size(6.0f * s, 2.5f * s),
                    cornerRadius = CornerRadius(1.25f * s, 1.25f * s),
                )
            }
            else -> {
                rotate(degrees = progress * 360f, pivot = Offset(12f * s, 12f * s)) {
                    listOf(0f, 60f, 120f).forEach { deg ->
                        rotate(degrees = deg, pivot = Offset(12f * s, 12f * s)) {
                            drawRoundRect(
                                color = tint,
                                topLeft = Offset(9.2f * s, 1.5f * s),
                                size = Size(5.6f * s, 21f * s),
                                cornerRadius = CornerRadius(2.8f * s, 2.8f * s),
                            )
                        }
                    }
                }
                drawCircle(color = bloom.pane, radius = 3.0f * s, center = Offset(12f * s, 12f * s))
            }
        }
    }
}

private fun absSin(t: Float): Float = kotlin.math.abs(sin(t * PI).toFloat())

/**
 * Exact Bloom ModelMeter from `frontend/webview/src/themes/bloom/ModelMeter.tsx`:
 * model label + inline percentage pill whose background fills horizontally with context window ratio.
 */
@Composable
internal fun BloomModelMeter(
    model: String?,
    contextUsed: Long?,
    contextWindow: Long?,
    modifier: Modifier = Modifier,
) {
    val bloom = LocalBloomColors.current
    val shortModel = model?.substringAfterLast('/')?.takeIf { it.isNotBlank() }
    val ratio = if (contextUsed != null && contextWindow != null && contextWindow > 0L) {
        (contextUsed.toDouble() / contextWindow.toDouble()).toFloat().coerceIn(0f, 1f)
    } else null

    if (shortModel == null && ratio == null) return

    Row(
        modifier = modifier,
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(5.dp),
    ) {
        if (shortModel != null) {
            Text(
                text = shortModel,
                fontSize = 12.sp,
                fontWeight = FontWeight.Medium,
                color = bloom.dim,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        if (ratio != null) {
            val pct = (ratio * 100f).roundToInt()
            val fillColor = when {
                pct >= 90 -> bloom.mix(bloom.error, bloom.pane, .24f)
                pct >= 70 -> bloom.mix(bloom.warning, bloom.pane, .22f)
                else -> bloom.mix(bloom.sel, bloom.soft, .78f)
            }
            val textColor = when {
                pct >= 90 -> bloom.error
                pct >= 70 -> bloom.warning
                else -> bloom.strong
            }
            Box(
                modifier = Modifier
                    .clip(BloomShape(999.dp))
                    .background(bloom.soft)
                    .drawBehind {
                        drawRect(
                            color = fillColor,
                            size = Size(size.width * pct / 100f, size.height),
                        )
                    }
                    .padding(horizontal = 6.dp, vertical = 1.dp),
            ) {
                Text(
                    text = "$pct%",
                    style = MaterialTheme.typography.labelMedium.copy(
                        fontFeatureSettings = "tnum", fontSize = 11.5.sp, lineHeight = 16.sp,
                        fontWeight = FontWeight.Bold,
                    ),
                    color = textColor,
                )
            }
        }
    }
}
