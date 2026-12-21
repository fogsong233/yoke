package com.arteam.node.control

import com.arteam.node.surface.ScreenPoint

import android.content.Context
import android.graphics.*
import android.os.SystemClock
import android.text.TextPaint
import android.text.TextUtils
import android.view.View
import kotlin.math.*

internal class ControlCueView(context: Context) : View(context) {
    private val density = resources.displayMetrics.density
    private val pen = TextPaint(Paint.ANTI_ALIAS_FLAG).apply { strokeCap = Paint.Cap.ROUND }
    private val location = IntArray(2)
    private var cue: AiVisualCue? = null
    private var started = 0L
    private var feedback: String? = null

    fun render(state: AiControlUiState) {
        val tip = state.afterTip.takeIf { state.phase == AiControlPhase.IDLE }
        if (tip == null) cue = state.cue
        feedback = tip
        started = SystemClock.uptimeMillis()
        invalidate()
    }

    override fun onDraw(canvas: Canvas) {
        val action = cue ?: return
        val elapsed = SystemClock.uptimeMillis() - started
        val end = if (feedback != null) 1450L else action.durationMs.coerceAtLeast(520) + 220
        if (elapsed >= end || width < 64 * density) return
        val opacity = ((end - elapsed) / 240f).coerceIn(0f, 1f)
        val t = (elapsed / action.durationMs.coerceAtLeast(340).toFloat()).coerceAtMost(1f)
        val progress = t * t * (3 - 2 * t)
        getLocationOnScreen(location)
        canvas.save()
        canvas.translate(-location[0].toFloat(), -location[1].toFloat())
        fun color(value: Int) {
            pen.color = value
            pen.alpha = (255 * opacity).toInt()
        }
        fun mark(x: Float, y: Float) {
            canvas.drawCircle(x, y, density * (9 + 9 * progress), pen)
            canvas.drawCircle(x, y, density * 2, pen)
        }
        fun arrow(x: Float, y: Float, dx: Float, dy: Float) {
            val angle = atan2(dy, dx)
            canvas.drawLine(x, y, x + dx, y + dy, pen)
            for (side in listOf(-0.6f, 0.6f)) {
                canvas.drawLine(x + dx, y + dy, x + dx - 10 * density * cos(angle + side),
                    y + dy - 10 * density * sin(angle + side), pen)
            }
        }
        var anchor = ScreenPoint(0f, 0f)
        pen.style = Paint.Style.STROKE
        for (outline in listOf(true, false)) {
            color(if (outline) Color.BLACK else Color.WHITE)
            pen.strokeWidth = density * if (outline) 5f else 2f
            anchor = when (val target = action.target) {
                is AiVisualTarget.Point -> target.point.also { mark(it.x, it.y) }
                is AiVisualTarget.Bounds -> with(target.bounds) {
                    canvas.drawRoundRect(x.toFloat(), y.toFloat(), (x + width).toFloat(), (y + height).toFloat(),
                        10 * density, 10 * density, pen)
                    ScreenPoint(x + width / 2f, y.toFloat())
                }
                is AiVisualTarget.Path -> with(target) {
                    val dx = (to.x - from.x) * progress
                    val dy = (to.y - from.y) * progress
                    arrow(from.x, from.y, dx, dy)
                    ScreenPoint(from.x + dx, from.y + dy)
                }
                is AiVisualTarget.Pinch -> with(target) {
                    for (sign in listOf(-0.5f, 0.5f)) {
                        val x = center.x + startSpan * sign
                        val dx = (endSpan - startSpan) * sign * progress
                        arrow(x, center.y, dx, 0f)
                        mark(x + dx, center.y)
                    }
                    center
                }
            }
        }
        canvas.restore()
        pen.style = Paint.Style.FILL
        pen.textSize = 14 * density
        val text = TextUtils.ellipsize((feedback ?: action.intent).replace('\n', ' '), pen,
            min(260 * density, width - 48 * density), TextUtils.TruncateAt.END).toString()
        val w = pen.measureText(text) + 24 * density
        val x = (anchor.x - location[0] - w / 2).coerceIn(8 * density, width - w - 8 * density)
        val y = anchor.y - location[1]
        val top = (if (y < 150 * density) y + 36 * density else y - 72 * density)
            .coerceIn(0f, (height - 40 * density).coerceAtLeast(0f))
        color(Color.BLACK)
        canvas.drawRoundRect(x, top, x + w, top + 36 * density, 18 * density, 18 * density, pen)
        color(Color.WHITE)
        canvas.drawText(text, x + 12 * density, top + 23 * density, pen)
        postInvalidateOnAnimation()
    }
}
