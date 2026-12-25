package fogsong.yoke.ui.components

import fogsong.yoke.core.UiText
import android.graphics.Bitmap
import android.graphics.Color as AndroidColor
import android.graphics.pdf.PdfRenderer
import android.os.ParcelFileDescriptor
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.rememberTransformableState
import androidx.compose.foundation.gestures.transformable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import fogsong.yoke.ui.theme.BloomShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.NavigateBefore
import androidx.compose.material.icons.automirrored.rounded.NavigateNext
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.isActive
import kotlinx.coroutines.withContext

/**
 * Native zero-WebView PDF viewer backed by Android's built-in PdfRenderer.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun PdfViewerPane(
    pdfBytes: ByteArray,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    var tempFile by remember(pdfBytes) { mutableStateOf<File?>(null) }
    var descriptor by remember(pdfBytes) { mutableStateOf<ParcelFileDescriptor?>(null) }
    var renderer by remember(pdfBytes) { mutableStateOf<PdfRenderer?>(null) }
    var pageCount by remember(pdfBytes) { mutableIntStateOf(0) }
    var pageIndex by remember(pdfBytes) { mutableIntStateOf(0) }
    var pageBitmap by remember(pdfBytes) { mutableStateOf<Bitmap?>(null) }
    var error by remember(pdfBytes) { mutableStateOf<String?>(null) }
    var scale by remember(pageIndex) { mutableFloatStateOf(1f) }
    var offset by remember(pageIndex) { mutableStateOf(Offset.Zero) }
    val transform = rememberTransformableState { zoomChange, panChange, _ ->
        scale = (scale * zoomChange).coerceIn(1f, 4f)
        offset = if (scale > 1f) offset + panChange else Offset.Zero
    }

    LaunchedEffect(pdfBytes) {
        val opened = withContext(Dispatchers.IO) {
            runCatching {
                val file = File(context.cacheDir, "pdf_preview_${System.nanoTime()}.pdf")
                file.writeBytes(pdfBytes)
                val pfd = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
                val r = try {
                    PdfRenderer(pfd)
                } catch (t: Throwable) {
                    runCatching { pfd.close() }
                    runCatching { file.delete() }
                    throw t
                }
                Triple(file, pfd, r)
            }
        }
        opened.onSuccess { (file, pfd, r) ->
            if (isActive) {
                tempFile = file
                descriptor = pfd
                renderer = r
                pageCount = r.pageCount
                pageIndex = 0
                error = null
            } else {
                runCatching { r.close() }
                runCatching { pfd.close() }
                runCatching { file.delete() }
            }
        }.onFailure {
            error = it.message ?: UiText.cannot_open_pdf
        }
    }

    LaunchedEffect(renderer, pageIndex) {
        val r = renderer ?: return@LaunchedEffect
        if (pageIndex !in 0 until pageCount) return@LaunchedEffect
        val rendered = withContext(Dispatchers.IO) {
            runCatching {
                r.openPage(pageIndex).use { page ->
                    val targetW = 1440
                    val ratio = targetW.toFloat() / page.width.coerceAtLeast(1)
                    val targetH = (page.height * ratio).toInt().coerceIn(200, 3200)
                    val bmp = Bitmap.createBitmap(targetW, targetH, Bitmap.Config.ARGB_8888)
                    bmp.eraseColor(AndroidColor.WHITE)
                    page.render(bmp, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                    bmp
                }
            }.getOrNull()
        }
        pageBitmap = rendered
    }

    DisposableEffect(pdfBytes) {
        onDispose {
            runCatching { renderer?.close() }
            runCatching { descriptor?.close() }
            runCatching { tempFile?.delete() }
            renderer = null
            descriptor = null
            tempFile = null
        }
    }

    Column(
        modifier = modifier.fillMaxSize(),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        when {
            error != null -> Box(Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
                Text(error!!, color = MaterialTheme.colorScheme.error)
            }
            pageBitmap == null -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                CircularProgressIndicator(strokeWidth = 3.dp)
            }
            else -> {
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxWidth()
                        .background(Color(0xFF1E1E1E), BloomShape(14.dp)),
                    contentAlignment = Alignment.Center,
                ) {
                    Image(
                        bitmap = pageBitmap!!.asImageBitmap(),
                        contentDescription = UiText.pdf_page(pageIndex + 1),
                        contentScale = ContentScale.Fit,
                        modifier = Modifier
                            .fillMaxSize()
                            .padding(8.dp)
                            .graphicsLayer(
                                scaleX = scale,
                                scaleY = scale,
                                translationX = offset.x,
                                translationY = offset.y,
                            )
                            .transformable(state = transform, canPan = { scale > 1f }),
                    )
                }
                Surface(
                    shape = BloomShape(20.dp),
                    color = MaterialTheme.colorScheme.surfaceContainerLow,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.Center,
                    ) {
                        FilledTonalIconButton(
                            enabled = pageIndex > 0,
                            onClick = { pageIndex-- },
                            modifier = Modifier.size(38.dp),
                        ) {
                            Icon(Icons.AutoMirrored.Rounded.NavigateBefore, contentDescription = UiText.previous_page)
                        }
                        Spacer(Modifier.width(16.dp))
                        Text(
                            text = "${pageIndex + 1} / $pageCount",
                            style = MaterialTheme.typography.titleSmall,
                            fontWeight = FontWeight.SemiBold,
                        )
                        Spacer(Modifier.width(16.dp))
                        FilledTonalIconButton(
                            enabled = pageIndex < pageCount - 1,
                            onClick = { pageIndex++ },
                            modifier = Modifier.size(38.dp),
                        ) {
                            Icon(Icons.AutoMirrored.Rounded.NavigateNext, contentDescription = UiText.next_page)
                        }
                    }
                }
            }
        }
    }
}
