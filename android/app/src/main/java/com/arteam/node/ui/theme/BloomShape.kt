package com.arteam.node.ui.theme

import androidx.compose.foundation.shape.CornerBasedShape
import androidx.compose.foundation.shape.CornerSize
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Outline
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import kotlin.math.cos
import kotlin.math.pow
import kotlin.math.sin

// CSS corner-shape: superellipse(1.5). Sample once, then scale each quadrant
// by its own radius, including the interpolated message tail.
private val curve = List(25) { i ->
    val angle = i * Math.PI / 48
    val power = 2.0 / 2.0.pow(1.5)
    cos(angle).pow(power).toFloat() to sin(angle).pow(power).toFloat()
}

internal fun BloomShape(radius: Dp) = BloomShape(radius, radius, radius, radius)
internal fun BloomShape(topStart: Dp = 0.dp, topEnd: Dp = 0.dp,
    bottomEnd: Dp = 0.dp, bottomStart: Dp = 0.dp): CornerBasedShape =
    SmoothCorners(CornerSize(topStart), CornerSize(topEnd), CornerSize(bottomEnd), CornerSize(bottomStart))

private class SmoothCorners(a: CornerSize, b: CornerSize, c: CornerSize, d: CornerSize) :
    CornerBasedShape(a, b, c, d) {
    override fun copy(topStart: CornerSize, topEnd: CornerSize, bottomEnd: CornerSize, bottomStart: CornerSize) =
        SmoothCorners(topStart, topEnd, bottomEnd, bottomStart)

    override fun createOutline(size: Size, topStart: Float, topEnd: Float, bottomEnd: Float,
        bottomStart: Float, layoutDirection: LayoutDirection): Outline {
        val w = size.width
        val h = size.height
        val ltr = layoutDirection == LayoutDirection.Ltr
        val scale = minOf(1f, w / maxOf(1f, topStart + topEnd, bottomStart + bottomEnd))
        val tl = (if (ltr) topStart else topEnd) * scale
        val tr = (if (ltr) topEnd else topStart) * scale
        val bl = (if (ltr) bottomStart else bottomEnd) * scale
        val br = (if (ltr) bottomEnd else bottomStart) * scale
        return Outline.Generic(Path().apply {
            moveTo(tl, 0f)
            curve.forEach { (x, y) -> lineTo(w - tr + tr * y, tr - tr * x) }
            curve.forEach { (x, y) -> lineTo(w - br + br * x, h - br + br * y) }
            curve.forEach { (x, y) -> lineTo(bl - bl * y, h - bl + bl * x) }
            curve.forEach { (x, y) -> lineTo(tl - tl * x, tl - tl * y) }
            close()
        })
    }
}
