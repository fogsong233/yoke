package com.arteam.node.ui.components

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Outline
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import com.arteam.node.ui.theme.LocalBloomColors
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin

/**
 * 12-point scalloped star polygon matching Web Bloom's `.bloom-swatch[aria-pressed="true"]`
 * clip-path in `webview/src/themes/bloom/styles.css`.
 */
internal object BloomScallopedBadgeShape : Shape {
    override fun createOutline(size: Size, layoutDirection: LayoutDirection, density: Density): Outline {
        val cx = size.width / 2f
        val cy = size.height / 2f
        val rOuter = minOf(cx, cy)
        val rInner = rOuter * 0.80f
        val points = 12
        val path = Path()
        val steps = points * 2
        for (i in 0 until steps) {
            val angle = -PI / 2.0 + i * (2.0 * PI / steps)
            val r = if (i % 2 == 0) rOuter else rInner
            val x = cx + (r * cos(angle)).toFloat()
            val y = cy + (r * sin(angle)).toFloat()
            if (i == 0) path.moveTo(x, y) else path.lineTo(x, y)
        }
        path.close()
        return Outline.Generic(path)
    }
}

/**
 * Exact 4-lobe Bloom clover brand mark from `Art.tsx` (`mark`).
 */
@Composable
internal fun BloomMarkIcon(
    modifier: Modifier = Modifier,
    size: Dp = 32.dp,
    tint: Color = LocalBloomColors.current.accent,
) {
    Canvas(modifier = modifier.size(size)) {
        val scale = this.size.minDimension / 24f
        val centers = listOf(
            Offset(12f * scale, 6.2f * scale),
            Offset(17.8f * scale, 12f * scale),
            Offset(12f * scale, 17.8f * scale),
            Offset(6.2f * scale, 12f * scale),
        )
        val r = 4.65f * scale
        centers.forEach { c ->
            drawCircle(color = tint, radius = r, center = c)
        }
        drawCircle(color = tint, radius = 3.2f * scale, center = Offset(12f * scale, 12f * scale))
    }
}

/**
 * Exact 4-blade colorful pinwheel icon from `Art.tsx` (`palette`).
 */
@Composable
internal fun BloomPalettePinwheelIcon(
    modifier: Modifier = Modifier,
    size: Dp = 20.dp,
) {
    Canvas(modifier = modifier.size(size)) {
        val s = this.size.minDimension / 24f
        val blades = listOf(
            0f to Color(0xFF6E74F7),
            90f to Color(0xFF2DBB98),
            180f to Color(0xFFEC6A9F),
            270f to Color(0xFFF2A44D),
        )
        blades.forEach { (deg, color) ->
            rotate(degrees = deg, pivot = Offset(12f * s, 12f * s)) {
                val p = Path().apply {
                    moveTo(12f * s, 12f * s)
                    cubicTo(12f * s, 7.5f * s, 16f * s, 4f * s, 19.5f * s, 7.5f * s)
                    cubicTo(22.5f * s, 10.5f * s, 18.5f * s, 12f * s, 12f * s, 12f * s)
                    close()
                }
                drawPath(p, color = color)
            }
        }
    }
}

/**
 * Exact warm amber Sun icon from `Art.tsx` (`light_mode`, `#FFB626`).
 */
@Composable
internal fun BloomSunIcon(
    modifier: Modifier = Modifier,
    size: Dp = 20.dp,
    tint: Color = Color(0xFFFFB626),
) {
    Canvas(modifier = modifier.size(size)) {
        val s = this.size.minDimension / 24f
        val cx = 12f * s
        val cy = 12f * s
        drawCircle(color = tint, radius = 5.2f * s, center = Offset(cx, cy))
        val stroke = 2.1f * s
        for (i in 0 until 8) {
            val a = i * (PI / 4.0)
            val x1 = cx + (7.6f * s * cos(a)).toFloat()
            val y1 = cy + (7.6f * s * sin(a)).toFloat()
            val x2 = cx + (10.1f * s * cos(a)).toFloat()
            val y2 = cy + (10.1f * s * sin(a)).toFloat()
            drawLine(color = tint, start = Offset(x1, y1), end = Offset(x2, y2), strokeWidth = stroke, cap = StrokeCap.Round)
        }
    }
}

/**
 * Exact crescent Moon + sparkle star icon from `Art.tsx` (`dark_mode`).
 */
@Composable
internal fun BloomMoonIcon(
    modifier: Modifier = Modifier,
    size: Dp = 20.dp,
    tint: Color = LocalBloomColors.current.accent,
) {
    Canvas(modifier = modifier.size(size)) {
        val s = this.size.minDimension / 24f
        val moon = Path().apply {
            moveTo(14.5f * s, 3.2f * s)
            cubicTo(8.8f * s, 3.4f * s, 4.2f * s, 8.1f * s, 4.2f * s, 13.8f * s)
            cubicTo(4.2f * s, 19.6f * s, 8.9f * s, 21.8f * s, 14.2f * s, 20.8f * s)
            cubicTo(16.9f * s, 20.2f * s, 19.1f * s, 18.6f * s, 20.3f * s, 16.4f * s)
            cubicTo(16.6f * s, 17.0f * s, 12.6f * s, 14.5f * s, 11.9f * s, 10.6f * s)
            cubicTo(11.3f * s, 7.6f * s, 12.6f * s, 4.9f * s, 14.5f * s, 3.2f * s)
            close()
        }
        drawPath(moon, color = tint)
        val star = Path().apply {
            moveTo(18.5f * s, 4.0f * s)
            lineTo(19.3f * s, 6.4f * s)
            lineTo(21.7f * s, 7.2f * s)
            lineTo(19.3f * s, 8.0f * s)
            lineTo(18.5f * s, 10.4f * s)
            lineTo(17.7f * s, 8.0f * s)
            lineTo(15.3f * s, 7.2f * s)
            lineTo(17.7f * s, 6.4f * s)
            close()
        }
        drawPath(star, color = tint)
    }
}

/**
 * Exact Bloom paper-plane Send icon from `Art.tsx` (`send`).
 */
@Composable
internal fun BloomSendIcon(
    modifier: Modifier = Modifier,
    size: Dp = 20.dp,
    tint: Color = LocalBloomColors.current.on,
) {
    Canvas(modifier = modifier.size(size)) {
        val s = this.size.minDimension / 24f
        val p = Path().apply {
            moveTo(3.4f * s, 4.3f * s)
            lineTo(20.9f * s, 11.3f * s)
            cubicTo(21.6f * s, 11.6f * s, 21.6f * s, 12.4f * s, 20.9f * s, 12.7f * s)
            lineTo(3.4f * s, 19.7f * s)
            cubicTo(2.7f * s, 20.0f * s, 2.0f * s, 19.3f * s, 2.3f * s, 18.6f * s)
            lineTo(4.7f * s, 13.0f * s)
            lineTo(13.2f * s, 12.0f * s)
            lineTo(4.7f * s, 11.0f * s)
            lineTo(2.3f * s, 5.4f * s)
            cubicTo(2.0f * s, 4.7f * s, 2.7f * s, 4.0f * s, 3.4f * s, 4.3f * s)
            close()
        }
        drawPath(p, color = tint)
    }
}

/**
 * Exact Bloom Queue send icon (double-trail lines + paper plane) from `Art.tsx` (`queue`).
 */
@Composable
internal fun BloomQueueIcon(
    modifier: Modifier = Modifier,
    size: Dp = 18.dp,
    tint: Color = LocalBloomColors.current.ink,
) {
    Canvas(modifier = modifier.size(size)) {
        val s = this.size.minDimension / 24f
        val stroke = 2.0f * s
        drawLine(tint.copy(alpha = 0.55f), Offset(2.5f * s, 8.5f * s), Offset(7.2f * s, 8.5f * s), stroke, cap = StrokeCap.Round)
        drawLine(tint.copy(alpha = 0.55f), Offset(2.5f * s, 12.5f * s), Offset(8.5f * s, 12.5f * s), stroke, cap = StrokeCap.Round)
        drawLine(tint.copy(alpha = 0.55f), Offset(2.5f * s, 16.5f * s), Offset(6.2f * s, 16.5f * s), stroke, cap = StrokeCap.Round)
        val p = Path().apply {
            moveTo(10.5f * s, 5.2f * s)
            lineTo(21.5f * s, 12f * s)
            lineTo(10.5f * s, 18.8f * s)
            lineTo(12.8f * s, 12f * s)
            close()
        }
        drawPath(p, color = tint)
    }
}

/**
 * Exact Bloom Stop-all icon (rounded square inside ring) from `Art.tsx` (`stop_all`).
 */
@Composable
internal fun BloomStopAllIcon(
    modifier: Modifier = Modifier,
    size: Dp = 18.dp,
    tint: Color = LocalBloomColors.current.error,
) {
    Canvas(modifier = modifier.size(size)) {
        val s = this.size.minDimension / 24f
        drawCircle(
            color = tint,
            radius = 9.2f * s,
            center = Offset(12f * s, 12f * s),
            style = Stroke(width = 2.0f * s),
        )
        drawRoundRect(
            color = tint,
            topLeft = Offset(8.3f * s, 8.3f * s),
            size = Size(7.4f * s, 7.4f * s),
            cornerRadius = CornerRadius(2.0f * s, 2.0f * s),
        )
    }
}

/**
 * Exact Bloom Photo/Attach frame icon from `Art.tsx` (`attach`).
 */
@Composable
internal fun BloomAttachIcon(
    modifier: Modifier = Modifier,
    size: Dp = 20.dp,
    tint: Color = LocalBloomColors.current.dim,
) {
    Canvas(modifier = modifier.size(size)) {
        val s = this.size.minDimension / 24f
        drawRoundRect(
            color = tint,
            topLeft = Offset(3.2f * s, 4.2f * s),
            size = Size(17.6f * s, 15.6f * s),
            cornerRadius = CornerRadius(4.2f * s, 4.2f * s),
            style = Stroke(width = 1.9f * s, join = StrokeJoin.Round),
        )
        drawCircle(color = tint, radius = 1.8f * s, center = Offset(8.6f * s, 9.2f * s))
        val hills = Path().apply {
            moveTo(5.2f * s, 17.5f * s)
            lineTo(10.0f * s, 12.6f * s)
            lineTo(13.2f * s, 15.4f * s)
            lineTo(16.0f * s, 12.2f * s)
            lineTo(18.8f * s, 17.5f * s)
            close()
        }
        drawPath(hills, color = tint.copy(alpha = 0.72f))
    }
}
