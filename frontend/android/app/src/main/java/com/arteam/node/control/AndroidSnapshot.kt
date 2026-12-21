package com.arteam.node.control

import com.arteam.node.core.json
import com.arteam.node.surface.AndroidSnapshotOptions
import com.arteam.node.surface.ScreenBounds
import com.arteam.node.surface.VisualFrame

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import java.io.ByteArrayOutputStream
import org.json.JSONObject
import kotlin.math.roundToInt

internal data class AndroidSnapshot(val tree: JSONObject, val jpeg: ByteArray? = null)

internal data class AndroidImageCoordinates(
    val screen: ScreenBounds, val width: Int, val height: Int,
) {
    val scaleX get() = width.toDouble() / screen.width
    val scaleY get() = height.toDouble() / screen.height

    fun imageRect(bounds: ScreenBounds) = RectF(
        (bounds.x * scaleX).toFloat(), (bounds.y * scaleY).toFloat(),
        ((bounds.x + bounds.width) * scaleX).toFloat(), ((bounds.y + bounds.height) * scaleY).toFloat(),
    )

    fun wire() = json("width" to width, "height" to height, "scaleX" to scaleX, "scaleY" to scaleY)
}

internal data class ScreenMark(val id: Int, val bounds: ScreenBounds)

internal fun markScreenNodes(tree: AccessibleTree, screen: ScreenBounds): List<ScreenMark> {
    val used = mutableSetOf<ScreenBounds>()
    val candidates = tree.nodes.mapNotNull { node ->
        if (!node.optBoolean("enabled") || MARK_ACTIONS.none { node.optBoolean(it) }) return@mapNotNull null
        val rect = node.getJSONObject("bounds")
        val left = rect.getInt("x")
        val top = rect.getInt("y")
        val x = left.coerceIn(0, screen.width)
        val y = top.coerceIn(0, screen.height)
        val width = (left + rect.getInt("w")).coerceIn(0, screen.width) - x
        val height = (top + rect.getInt("h")).coerceIn(0, screen.height) - y
        if (width > 0 && height > 0) node to ScreenBounds(x, y, width, height) else null
    }
    // Prefer precise child targets before larger scrollable or clickable containers.
    return candidates.sortedBy { (_, rect) -> rect.width.toLong() * rect.height }
        .asSequence().filter { (_, rect) -> used.add(rect) }.take(40).mapIndexed { index, (node, rect) ->
            val id = index + 1
            node.put("somId", id)
            ScreenMark(id, rect)
        }.toList()
}

internal fun encodeAndroidSnapshot(
    display: ScreenBounds,
    packageName: String?,
    tree: AccessibleTree?,
    frame: VisualFrame?,
    options: AndroidSnapshotOptions,
): AndroidSnapshot {
    val data = (tree?.wire() ?: json()).put("packageName", packageName ?: JSONObject.NULL)
        .put("width", display.width).put("height", display.height).put("coordinateSpace", "screen_pixels")
    if (frame == null) return AndroidSnapshot(data)
    check(frame.sourceWidth == display.width && frame.sourceHeight == display.height) {
        "Android display geometry changed during capture. Request a new snapshot."
    }
    val pixels = frame.bitmap
    val scale = minOf(1.0, options.maxWidth.toDouble() / pixels.width)
    val size = AndroidImageCoordinates(display, (pixels.width * scale).roundToInt().coerceAtLeast(1),
        (pixels.height * scale).roundToInt().coerceAtLeast(1))
    val marks = if (options.annotate && tree != null) markScreenNodes(tree, display) else emptyList()
    data.put("image", size.wire())
    data.put("coordinateHint", "Actions and bounds use original screen pixels. Divide image x by image.scaleX and y by image.scaleY.")
    val resized = Bitmap.createScaledBitmap(pixels, size.width, size.height, true)
    try {
        val jpeg = if (marks.isEmpty()) jpeg(resized) else {
            val target = resized.copy(Bitmap.Config.ARGB_8888, true)
            try {
                drawMarks(target, size, marks)
                jpeg(target)
            } finally {
                target.recycle()
            }
        }
        return AndroidSnapshot(data, jpeg)
    } finally {
        if (resized !== pixels) resized.recycle()
    }
}

private fun drawMarks(bitmap: Bitmap, size: AndroidImageCoordinates, marks: List<ScreenMark>) {
    val canvas = Canvas(bitmap)
    val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        textSize = (bitmap.width / 48f).coerceIn(11f, 30f)
        strokeWidth = (textSize / 7).coerceAtLeast(1f)
    }
    for (mark in marks.asReversed()) {
        val rect = size.imageRect(mark.bounds)
        paint.color = Color.rgb(0, 85, 190)
        paint.style = Paint.Style.STROKE
        canvas.drawRect(rect, paint)
        paint.style = Paint.Style.FILL
        val label = mark.id.toString()
        val labelWidth = paint.measureText(label) + 8f
        val labelHeight = paint.textSize + 4f
        val x = rect.left.coerceIn(0f, (bitmap.width - labelWidth).coerceAtLeast(0f))
        val y = (rect.top - labelHeight).coerceIn(0f, (bitmap.height - labelHeight).coerceAtLeast(0f))
        canvas.drawRect(x, y, x + labelWidth, y + labelHeight, paint)
        paint.color = Color.WHITE
        canvas.drawText(label, x + 4, y + paint.textSize, paint)
    }
}

private fun jpeg(bitmap: Bitmap) = ByteArrayOutputStream().use { out ->
    check(bitmap.compress(Bitmap.CompressFormat.JPEG, 88, out)) { "Android could not encode the screenshot" }
    out.toByteArray()
}

private val MARK_ACTIONS = listOf("clickable", "editable", "longClickable", "scrollable")
