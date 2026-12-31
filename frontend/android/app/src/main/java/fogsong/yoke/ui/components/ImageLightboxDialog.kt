package fogsong.yoke.ui.components

import android.graphics.Bitmap
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Download
import androidx.compose.material.icons.rounded.FitScreen
import androidx.compose.material.icons.rounded.Remove
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import fogsong.yoke.core.UiText
import fogsong.yoke.data.media.ImageLoader
import kotlinx.coroutines.launch
import me.saket.telephoto.zoomable.DoubleClickToZoomListener
import me.saket.telephoto.zoomable.zoomable
import kotlin.math.roundToInt

@Composable
internal fun ImageLightboxDialog(
    bitmap: Bitmap,
    title: String,
    onDownload: (() -> Unit)?,
    imageLoader: ImageLoader? = null,
    sourceUrl: String? = null,
    onDismiss: () -> Unit,
) {
    var image by remember(bitmap, sourceUrl) { mutableStateOf(bitmap) }
    if (imageLoader != null && !sourceUrl.isNullOrBlank()) {
        LaunchedEffect(sourceUrl, imageLoader) {
            imageLoader.load(sourceUrl, maxDimPx = 4096)?.let { image = it }
        }
    }
    FullscreenCanvas(onDismiss) {
        val state = rememberCanvasZoom(Size(image.width.toFloat(), image.height.toFloat()))
        var visible by remember { mutableStateOf(true) }
        val scope = rememberCoroutineScope()
        val pages = rememberPagerState { 2 }
        LaunchedEffect(pages.settledPage) {
            if (pages.settledPage == 1) onDismiss()
        }
        HorizontalPager(
            state = pages,
            userScrollEnabled = (state.zoomFraction ?: 0f) <= 0.0001f,
            modifier = Modifier.fillMaxSize(),
        ) { page ->
            if (page == 0) {
                Image(
                    bitmap = image.asImageBitmap(),
                    contentDescription = title,
                    contentScale = ContentScale.Fit,
                    modifier = Modifier.fillMaxSize().zoomable(
                        state = state,
                        onClick = { visible = !visible },
                        onDoubleClick = DoubleClickToZoomListener.cycle(maxZoomFactor = 2.5f),
                    ),
                )
            }
        }
        // Keep the controls outside pager clipping, including during a cancelled back swipe.
        if (visible && !pages.isScrollInProgress) {
            val scrim = Color.Black.copy(alpha = .62f)
            Box(Modifier.fillMaxSize().safeDrawingPadding().padding(10.dp)) {
                Row(
                    modifier = Modifier.align(Alignment.TopCenter).background(scrim, CircleShape),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    IconButton(onClick = onDismiss) {
                        Icon(Icons.Rounded.Close, UiText.close_label, Modifier.size(20.dp), Color.White)
                    }
                    Text(title, Modifier.weight(1f), color = Color.White, fontSize = 13.sp,
                        maxLines = 1, overflow = TextOverflow.Ellipsis)
                    if (onDownload != null) IconButton(onClick = onDownload) {
                        Icon(Icons.Rounded.Download, UiText.download, Modifier.size(20.dp), Color.White)
                    }
                }
                Row(
                    modifier = Modifier.align(Alignment.BottomCenter).background(scrim, CircleShape),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    IconButton(onClick = { scope.launch { state.zoomBy(1f / 1.5f) } }) {
                        Icon(Icons.Rounded.Remove, UiText.zoom_out, Modifier.size(18.dp), Color.White)
                    }
                    TextButton(
                        onClick = { scope.launch { state.resetZoom() } },
                        modifier = Modifier.semantics { contentDescription = UiText.reset_zoom },
                    ) {
                        val scale = state.contentTransformation.scale.scaleX
                        Text("${(scale * 100).roundToInt()}%", fontSize = 13.sp, color = Color.White)
                    }
                    IconButton(onClick = { scope.launch { state.zoomBy(1.5f) } }) {
                        Icon(Icons.Rounded.Add, UiText.zoom_in, Modifier.size(18.dp), Color.White)
                    }
                    IconButton(onClick = { scope.launch {
                        val bounds = state.transformedContentBounds
                        val view = pages.layoutInfo.viewportSize
                        if (!bounds.isEmpty && view.width > 0 && view.height > 0) {
                            state.zoomBy(maxOf(view.width / bounds.width, view.height / bounds.height))
                        }
                    } }) {
                        Icon(Icons.Rounded.FitScreen, UiText.zoom_fill, Modifier.size(19.dp), Color.White)
                    }
                }
            }
        }
    }
}
