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
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import fogsong.yoke.surface.PeerAnswer
import org.webrtc.RendererCommon
import org.webrtc.SurfaceViewRenderer
import fogsong.yoke.data.model.CenterUiState
import fogsong.yoke.data.model.RemoteSurfaceInfo

import android.graphics.Bitmap
import fogsong.yoke.surface.SurfaceVideo
import me.saket.telephoto.zoomable.DoubleClickToZoomListener
import me.saket.telephoto.zoomable.ZoomableState
import me.saket.telephoto.zoomable.zoomable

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
                        SurfaceViewRenderer(context).apply {
                            init(PeerAnswer.renderContext, null)
                            setScalingType(RendererCommon.ScalingType.SCALE_ASPECT_FIT)
                            contentDescription = surface.title
                            video.attach(this)
                        }
                    },
                    onReset = null,
                    onRelease = { renderer ->
                        video.detach(renderer)
                        renderer.release()
                    },
                )
            } else if (bitmap != null) Image(
                bitmap = bitmap.asImageBitmap(),
                contentDescription = surface.title,
                contentScale = ContentScale.Fit,
                modifier = Modifier.fillMaxSize(),
            )
            // Overlay rects / action indicators mapped from surface pixels OR normalized [0..1]
            val accent = MaterialTheme.colorScheme.primary
            Canvas(modifier = Modifier.fillMaxSize()) {
                state.surfaceOverlays.forEach { ov ->
                    if (ov.rectX != null && ov.rectY != null && ov.rectW != null && ov.rectH != null) {
                        val normalized = isNormalizedOverlay(ov.rectX, ov.rectY, ov.rectW, ov.rectH)
                        val left = mapOverlayCoord(ov.rectX, coordW, size.width, normalized)
                        val top = mapOverlayCoord(ov.rectY, coordH, size.height, normalized)
                        val w = mapOverlayCoord(ov.rectW, coordW, size.width, normalized)
                        val h = mapOverlayCoord(ov.rectH, coordH, size.height, normalized)
                        drawRect(
                            color = accent.copy(alpha = 0.85f),
                            topLeft = Offset(left, top),
                            size = Size(w, h),
                            style = Stroke(width = 2.dp.toPx()),
                        )
                    }
                    if (ov.pointX != null && ov.pointY != null) {
                        val normalized = isNormalizedOverlay(ov.pointX, ov.pointY)
                        val px = mapOverlayCoord(ov.pointX, coordW, size.width, normalized)
                        val py = mapOverlayCoord(ov.pointY, coordH, size.height, normalized)
                        drawCircle(
                            color = accent.copy(alpha = 0.65f),
                            radius = 12.dp.toPx(),
                            center = Offset(px, py),
                            style = Stroke(width = 2.dp.toPx()),
                        )
                        if (ov.endX != null && ov.endY != null) {
                            val ex = mapOverlayCoord(ov.endX, coordW, size.width, normalized)
                            val ey = mapOverlayCoord(ov.endY, coordH, size.height, normalized)
                            drawLine(
                                color = accent.copy(alpha = 0.75f),
                                start = Offset(px, py),
                                end = Offset(ex, ey),
                                strokeWidth = 2.dp.toPx(),
                            )
                        }
                    }
                }
            }
        }
    }
}
