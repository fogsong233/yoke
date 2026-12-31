package fogsong.yoke.ui.screens.surface

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.key
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.layout
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import fogsong.yoke.data.model.CenterUiState
import fogsong.yoke.data.model.RemoteSurfaceInfo

import android.graphics.Bitmap
import fogsong.yoke.surface.SurfaceVideo
import fogsong.yoke.surface.TextureVideoView
import fogsong.yoke.surface.SurfaceFrameRegion
import me.saket.telephoto.zoomable.DoubleClickToZoomListener
import me.saket.telephoto.zoomable.ZoomableState
import me.saket.telephoto.zoomable.zoomable
import kotlin.math.roundToInt

@Composable
internal fun SurfaceFrame(
    state: CenterUiState,
    surface: RemoteSurfaceInfo,
    remote: IntSize,
    zoom: ZoomableState,
    input: SurfaceInput?,
    aspect: Float,
    video: SurfaceVideo?,
    bitmap: Bitmap?,
    region: SurfaceFrameRegion?,
    onTap: () -> Unit,
) {
    val coordW = remote.width
    val coordH = remote.height
    val doubleClick = remember(input) {
        if (input == null) DoubleClickToZoomListener.cycle(maxZoomFactor = 2.5f)
        else DoubleClickToZoomListener { _, _ -> }
    }
    Box(
        Modifier.fillMaxSize().directSurfaceInput(input, zoom, remote)
            .zoomable(state = zoom, onClick = if (input == null) ({ onTap() }) else null, onDoubleClick = doubleClick),
        contentAlignment = Alignment.Center,
    ) {
        Box(Modifier.aspectRatio(aspect)) {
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
