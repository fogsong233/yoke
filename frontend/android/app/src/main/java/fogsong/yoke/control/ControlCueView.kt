package fogsong.yoke.control

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.os.SystemClock
import android.view.View
import fogsong.yoke.surface.ScreenPoint

internal class ControlCueView(context: Context) : View(context) {
    private val density = resources.displayMetrics.density
    private val pen = Paint(Paint.ANTI_ALIAS_FLAG)
    private val location = IntArray(2)
    private var cue: AiVisualCue? = null
    private var started = 0L

    fun render(state: AiControlUiState) {
        cue = state.cue
        started = SystemClock.uptimeMillis()
        invalidate()
    }

    override fun onDraw(canvas: Canvas) {
        val cue = cue ?: return
        val elapsed = SystemClock.uptimeMillis() - started
        val duration = cue.durationMs.coerceAtLeast(300)
        val remaining = duration + 160 - elapsed
        if (remaining <= 0) return
        val fraction = (elapsed.toFloat() / duration).coerceIn(0f, 1f)
        getLocationOnScreen(location)
        canvas.save()
        canvas.translate(-location[0].toFloat(), -location[1].toFloat())
        pen.color = Color.WHITE
        pen.alpha = (200 * (remaining / 160f).coerceAtMost(1f)).toInt()
        val point = when (val target = cue.target) {
            is AiVisualTarget.Point -> target.point
            is AiVisualTarget.Bounds -> with(target.bounds) {
                pen.style = Paint.Style.STROKE
                pen.strokeWidth = density
                canvas.drawRect(x.toFloat(), y.toFloat(), (x + width).toFloat(), (y + height).toFloat(), pen)
                null
            }
            is AiVisualTarget.Path -> ScreenPoint(
                target.from.x + (target.to.x - target.from.x) * fraction,
                target.from.y + (target.to.y - target.from.y) * fraction,
            )
            is AiVisualTarget.Pinch -> target.center
        }
        if (point != null) {
            pen.style = Paint.Style.FILL
            canvas.drawCircle(point.x, point.y, density * 3, pen)
        }
        canvas.restore()
        postInvalidateOnAnimation()
    }
}
