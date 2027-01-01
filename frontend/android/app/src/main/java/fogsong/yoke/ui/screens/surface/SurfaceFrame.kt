package fogsong.yoke.ui.screens.surface

import android.graphics.Bitmap
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.key
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.layout
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import fogsong.yoke.data.model.CenterUiState
import fogsong.yoke.data.model.RemoteSurfaceInfo
import fogsong.yoke.surface.SurfaceFrameRegion
import fogsong.yoke.surface.SurfaceVideo
import fogsong.yoke.surface.TextureVideoView
import kotlin.math.roundToInt

/**
 * Pure GPU layer transform mapping the fixed 1.0x [baseRect] layout onto [contentBounds].
 * Keeping the underlying TextureView laid out at [baseRect] avoids per-frame SurfaceTexture
 * reallocations and GL_MAX_TEXTURE_SIZE overflows when zooming up to 10x.
 */
internal data class SurfaceLayerTransform(
    val scaleX: Float,
    val scaleY: Float,
    val translationX: Float,
    val translationY: Float,
)

internal fun computeSurfaceLayerTransform(baseRect: Rect, contentBounds: Rect): SurfaceLayerTransform {
    if (baseRect.isEmpty || contentBounds.isEmpty) {
        return SurfaceLayerTransform(1f, 1f, 0f, 0f)
    }
    return SurfaceLayerTransform(
        scaleX = contentBounds.width / baseRect.width,
        scaleY = contentBounds.height / baseRect.height,
        translationX = contentBounds.center.x - baseRect.center.x,
        translationY = contentBounds.center.y - baseRect.center.y,
    )
}

/**
 * Renders the live video/bitmap/ROI remote frame laid out at the bounded 1.0x [baseRect] and
 * GPU-transformed via [graphicsLayer] onto [contentBounds], ensuring 1:1 coordinate alignment
 * with [SurfaceMapping] without ever reallocating the TextureView surface during pinch zoom.
 */
@Composable
internal fun SurfaceFrame(
    state: CenterUiState,
    surface: RemoteSurfaceInfo,
    remote: IntSize,
    baseRect: Rect,
    contentBounds: Rect,
    video: SurfaceVideo?,
    bitmap: Bitmap?,
    region: SurfaceFrameRegion?,
    modifier: Modifier = Modifier,
) {
    val coordW = remote.width
    val coordH = remote.height
    Box(
        modifier = modifier.fillMaxSize().clipToBounds(),
    ) {
        if (!baseRect.isEmpty && !contentBounds.isEmpty) {
            val baseWidth = baseRect.width.roundToInt().coerceAtLeast(1)
            val baseHeight = baseRect.height.roundToInt().coerceAtLeast(1)
            val baseLeft = baseRect.left.roundToInt()
            val baseTop = baseRect.top.roundToInt()
            val transform = computeSurfaceLayerTransform(baseRect, contentBounds)
            Box(
                Modifier
                    .layout { measurable, constraints ->
                        val placeable = measurable.measure(Constraints.fixed(baseWidth, baseHeight))
                        layout(constraints.maxWidth, constraints.maxHeight) {
                            placeable.place(baseLeft, baseTop)
                        }
                    }
                    .graphicsLayer {
                        transformOrigin = TransformOrigin.Center
                        scaleX = transform.scaleX
                        scaleY = transform.scaleY
                        translationX = transform.translationX
                        translationY = transform.translationY
                    },
            ) {
                if (video != null) key(video) {
                    AndroidView(
                        modifier = Modifier.fillMaxSize(),
                        factory = { context ->
                            TextureVideoView(context, video).apply {
                                contentDescription = surface.title
                            }
                        },
                        onReset = null,
                        onRelease = TextureVideoView::dispose,
                    )
                }
                if (bitmap != null && (video == null || region != null)) Image(
                    bitmap = bitmap.asImageBitmap(),
                    contentDescription = surface.title,
                    contentScale = if (region == null) ContentScale.Fit else ContentScale.FillBounds,
                    modifier = if (region == null) Modifier.fillMaxSize() else Modifier.layout { child, constraints ->
                        val scaleX = constraints.maxWidth.toFloat() / remote.width
                        val scaleY = constraints.maxHeight.toFloat() / remote.height
                        val left = (region.x * scaleX).roundToInt()
                        val top = (region.y * scaleY).roundToInt()
                        val width = ((region.x + region.width) * scaleX).roundToInt() - left
                        val height = ((region.y + region.height) * scaleY).roundToInt() - top
                        val image = child.measure(Constraints.fixed(width.coerceAtLeast(1), height.coerceAtLeast(1)))
                        layout(constraints.maxWidth, constraints.maxHeight) { image.place(left, top) }
                    },
                )
                val accent = MaterialTheme.colorScheme.primary
                if (surface.controlMode == "ai") Canvas(modifier = Modifier.fillMaxSize()) {
                    state.surfaceOverlays.lastOrNull()?.let { ov ->
                        if (ov.rectX != null && ov.rectY != null && ov.rectW != null && ov.rectH != null) {
                            val normalized = isNormalizedOverlay(ov.rectX, ov.rectY, ov.rectW, ov.rectH)
                            val left = mapOverlayCoord(ov.rectX, coordW, size.width, normalized)
                            val top = mapOverlayCoord(ov.rectY, coordH, size.height, normalized)
                            val w = mapOverlayCoord(ov.rectW, coordW, size.width, normalized)
                            val h = mapOverlayCoord(ov.rectH, coordH, size.height, normalized)
                            drawRect(
                                color = accent.copy(alpha = 0.65f),
                                topLeft = Offset(left, top),
                                size = Size(w, h),
                                style = Stroke(width = 1.dp.toPx()),
                            )
                        }
                        if (ov.pointX != null && ov.pointY != null) {
                            val normalized = isNormalizedOverlay(ov.pointX, ov.pointY)
                            val px = mapOverlayCoord(ov.endX ?: ov.pointX, coordW, size.width, normalized)
                            val py = mapOverlayCoord(ov.endY ?: ov.pointY, coordH, size.height, normalized)
                            drawCircle(
                                color = accent.copy(alpha = 0.65f),
                                radius = 3.dp.toPx(),
                                center = Offset(px, py),
                            )
                        }
                    }
                }
            }
        }
    }
}
