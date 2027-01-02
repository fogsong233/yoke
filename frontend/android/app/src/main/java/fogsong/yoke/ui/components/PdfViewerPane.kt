package fogsong.yoke.ui.components

import android.graphics.Bitmap
import android.graphics.Color as AndroidColor
import android.graphics.pdf.PdfRenderer
import android.os.ParcelFileDescriptor
import android.util.LruCache
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.rememberTransformableState
import androidx.compose.foundation.gestures.transformable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.List
import androidx.compose.material.icons.automirrored.rounded.NavigateBefore
import androidx.compose.material.icons.automirrored.rounded.NavigateNext
import androidx.compose.material.icons.rounded.AutoAwesome
import androidx.compose.material.icons.rounded.Bookmark
import androidx.compose.material.icons.rounded.BookmarkBorder
import androidx.compose.material.icons.rounded.Delete
import androidx.compose.material.icons.rounded.Edit
import androidx.compose.material.icons.rounded.QuestionAnswer
import androidx.compose.material.icons.rounded.ZoomIn
import androidx.compose.material.icons.rounded.ZoomOut
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Tab
import androidx.compose.material3.TabRow
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import fogsong.yoke.core.UiText
import fogsong.yoke.data.cache.PdfAskMarker
import fogsong.yoke.data.cache.PdfBookmark
import fogsong.yoke.data.cache.PdfCacheProgress
import fogsong.yoke.data.cache.PdfChunkStore
import fogsong.yoke.data.cache.PdfStudyState
import fogsong.yoke.data.cache.PdfStudyStore
import fogsong.yoke.logic.CenterClient
import fogsong.yoke.ui.theme.BloomShape
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.FlowPreview
import kotlinx.coroutines.flow.debounce
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import com.tom_roush.pdfbox.io.RandomAccessBuffer

internal typealias PdfAskCallback = (
    docKey: String,
    path: String,
    page: Int,
    yRatio: Float,
    quote: String,
    question: String,
    sendNow: Boolean,
) -> Unit

/**
 * Native zero-WebView PDF study reader backed by `PdfRenderer` + sparse 64 KB
 * byte-range caching (`StorageManager.openProxyFileDescriptor`) + PDFBox outline/text.
 */
@OptIn(ExperimentalFoundationApi::class, ExperimentalMaterial3Api::class, FlowPreview::class)
@Composable
internal fun PdfViewerPane(
    pdfBytes: ByteArray? = null,
    pdfUrl: String? = null,
    docKey: String = pdfUrl ?: "memory-pdf",
    path: String = "document.pdf",
    client: CenterClient? = null,
    initialPage: Int? = null,
    onAskPdf: PdfAskCallback? = null,
    onJumpToMessage: ((workspaceId: String, messageId: String) -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val studyStore = remember(context) { PdfStudyStore.get(context) }
    var study by remember(docKey) { mutableStateOf(studyStore.load(docKey)) }
    DisposableEffect(studyStore, docKey) {
        study = studyStore.load(docKey)
        val unsub = studyStore.observe(docKey) { study = studyStore.load(docKey) }
        onDispose(unsub)
    }

    val renderMutex = remember(docKey, pdfUrl, pdfBytes) { Mutex() }
    val bitmapCache = remember(docKey, pdfUrl, pdfBytes) {
        object : LruCache<Int, Bitmap>(8) {}
    }

    var chunkStore by remember(docKey, pdfUrl, pdfBytes) { mutableStateOf<PdfChunkStore?>(null) }
    var tempFile by remember(docKey, pdfUrl, pdfBytes) { mutableStateOf<File?>(null) }
    var descriptor by remember(docKey, pdfUrl, pdfBytes) { mutableStateOf<ParcelFileDescriptor?>(null) }
    var renderer by remember(docKey, pdfUrl, pdfBytes) { mutableStateOf<PdfRenderer?>(null) }
    var metadata by remember(docKey, pdfUrl, pdfBytes) { mutableStateOf<PdfDocumentMetadata?>(null) }
    var pageCount by remember(docKey, pdfUrl, pdfBytes) { mutableIntStateOf(0) }
    var defaultAspect by remember(docKey, pdfUrl, pdfBytes) { mutableFloatStateOf(0.77f) }
    var outline by remember(docKey, pdfUrl, pdfBytes) { mutableStateOf<List<PdfOutlineEntry>>(emptyList()) }
    var progress by remember(docKey, pdfUrl, pdfBytes) { mutableStateOf<PdfCacheProgress?>(null) }
    var error by remember(docKey, pdfUrl, pdfBytes) { mutableStateOf<String?>(null) }
    var initialScrollDone by remember(docKey, pdfUrl, pdfBytes) { mutableStateOf(false) }

    var scale by remember(docKey) { mutableFloatStateOf(1f) }
    var offset by remember(docKey) { mutableStateOf(Offset.Zero) }
    val transform = rememberTransformableState { zoomChange, panChange, _ ->
        scale = (scale * zoomChange).coerceIn(1f, 4f)
        offset = if (scale > 1f) offset + panChange else Offset.Zero
    }

    val listState = rememberLazyListState()
    val currentPage by remember {
        derivedStateOf { (listState.firstVisibleItemIndex + 1).coerceAtLeast(1) }
    }

    var showStudySheet by remember { mutableStateOf(false) }
    var sheetTab by remember { mutableIntStateOf(0) }
    var showJumpDialog by remember { mutableStateOf(false) }
    var jumpInput by remember { mutableStateOf("") }
    var editingBookmark by remember { mutableStateOf<PdfBookmark?>(null) }
    var bookmarkDraft by remember { mutableStateOf("") }

    var askSheetPage by remember { mutableStateOf<Int?>(null) }
    var passages by remember { mutableStateOf<List<PdfTextPassage>>(emptyList()) }
    var loadingPassages by remember { mutableStateOf(false) }
    var selectedQuote by remember { mutableStateOf("") }
    var selectedYRatio by remember { mutableFloatStateOf(0.1f) }
    var questionDraft by remember { mutableStateOf("") }

    LaunchedEffect(docKey, pdfUrl, pdfBytes) {
        error = null
        outline = emptyList()
        pageCount = 0
        initialScrollDone = false
        val opened = withContext(Dispatchers.IO) {
            runCatching {
                when {
                    pdfUrl != null && client != null -> {
                        val session = client.pdfChunkSession(pdfUrl)
                            ?: error(UiText.center_address_not_configured)
                        val store = PdfChunkStore(
                            cacheRoot = PdfChunkStore.cacheDir(context),
                            url = pdfUrl,
                            docKey = docKey,
                            origin = session.second.origin,
                            httpClient = session.first,
                            onProgress = { p -> progress = p },
                        )
                        val initial = store.open()
                        progress = initial
                        val pfd = store.openPdfFileDescriptor(context)
                        val r = PdfRenderer(pfd)
                        val meta = runCatching { PdfDocumentMetadata(context, store.openRandomAccessRead()) }.getOrNull()
                        val aspect = if (r.pageCount > 0) {
                            r.openPage(0).use { pg -> pg.width.toFloat() / pg.height.coerceAtLeast(1) }
                        } else 0.77f
                        arrayOf<Any?>(store, null, pfd, r, meta, aspect)
                    }
                    pdfBytes != null -> {
                        val file = File(context.cacheDir, "pdf_preview_${System.nanoTime()}.pdf")
                        file.writeBytes(pdfBytes)
                        val pfd = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
                        val r = PdfRenderer(pfd)
                        val meta = runCatching { PdfDocumentMetadata(context, RandomAccessBuffer(pdfBytes)) }.getOrNull()
                        val aspect = if (r.pageCount > 0) {
                            r.openPage(0).use { pg -> pg.width.toFloat() / pg.height.coerceAtLeast(1) }
                        } else 0.77f
                        progress = PdfCacheProgress(pdfBytes.size.toLong(), pdfBytes.size.toLong(), true)
                        arrayOf<Any?>(null, file, pfd, r, meta, aspect)
                    }
                    else -> error(UiText.cannot_open_pdf)
                }
            }
        }
        opened.onSuccess { parts ->
            val store = parts[0] as PdfChunkStore?
            val file = parts[1] as File?
            val pfd = parts[2] as ParcelFileDescriptor
            val r = parts[3] as PdfRenderer
            val meta = parts[4] as PdfDocumentMetadata?
            val aspect = parts[5] as Float
            if (isActive) {
                chunkStore = store
                tempFile = file
                descriptor = pfd
                renderer = r
                metadata = meta
                pageCount = r.pageCount
                defaultAspect = aspect.coerceIn(0.4f, 2.2f)
                if (meta != null) {
                    val parsedOutline = withContext(Dispatchers.IO) { meta.extractOutline() }
                    if (isActive) outline = parsedOutline
                }
            } else {
                runCatching { meta?.close() }
                runCatching { r.close() }
                runCatching { pfd.close() }
                runCatching { store?.close() }
                runCatching { file?.delete() }
            }
        }.onFailure {
            error = it.message ?: UiText.cannot_open_pdf
        }
    }

    DisposableEffect(docKey, pdfUrl, pdfBytes) {
        onDispose {
            runCatching { metadata?.close() }
            runCatching { renderer?.close() }
            runCatching { descriptor?.close() }
            runCatching { chunkStore?.close() }
            runCatching { tempFile?.delete() }
            bitmapCache.evictAll()
            metadata = null
            renderer = null
            descriptor = null
            chunkStore = null
            tempFile = null
        }
    }

    LaunchedEffect(pageCount, initialPage) {
        if (pageCount <= 0 || initialScrollDone) return@LaunchedEffect
        initialScrollDone = true
        val target = (initialPage ?: study.lastPage).coerceIn(1, pageCount)
        if (target > 1) listState.scrollToItem(target - 1)
    }

    LaunchedEffect(pageCount, initialPage, initialScrollDone) {
        if (initialScrollDone && initialPage != null && pageCount > 0) {
            listState.animateScrollToItem((initialPage - 1).coerceIn(0, pageCount - 1))
        }
    }

    LaunchedEffect(docKey, pageCount) {
        if (pageCount <= 0) return@LaunchedEffect
        snapshotFlow { currentPage }
            .debounce(300)
            .collect { page -> studyStore.setLastPage(docKey, page) }
    }

    LaunchedEffect(askSheetPage, metadata) {
        val page = askSheetPage ?: return@LaunchedEffect
        val meta = metadata
        loadingPassages = true
        passages = if (meta != null) {
            withContext(Dispatchers.IO) { meta.extractPassages(page) }
        } else {
            emptyList()
        }
        loadingPassages = false
        if (selectedQuote.isBlank() && passages.isNotEmpty()) {
            selectedQuote = passages.first().text.take(600)
            selectedYRatio = passages.first().yRatio
        }
    }

    val markersByPage = remember(study.markers) { study.markers.groupBy { it.page } }
    val currentBookmark = remember(study.bookmarks, currentPage) {
        study.bookmarks.firstOrNull { it.page == currentPage }
    }
    val cacheLabel = progress?.let { p ->
        if (p.totalBytes <= 0L) null
        else if (p.complete) UiText.pdf_cached
        else UiText.pdf_cached_percent(((p.cachedBytes * 100L) / p.totalBytes).toInt().coerceIn(0, 99))
    }

    fun jumpTo(page: Int) {
        if (pageCount <= 0) return
        val target = page.coerceIn(1, pageCount)
        scope.launch { listState.animateScrollToItem(target - 1) }
    }

    fun openAskSheet(page: Int) {
        selectedQuote = ""
        selectedYRatio = 0.1f
        questionDraft = ""
        askSheetPage = page
    }

    Column(
        modifier = modifier.fillMaxSize(),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        when {
            error != null -> Box(
                Modifier.fillMaxSize().padding(24.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(error.orEmpty(), color = MaterialTheme.colorScheme.error)
            }
            renderer == null || pageCount <= 0 -> Box(
                Modifier.fillMaxSize(),
                contentAlignment = Alignment.Center,
            ) {
                CircularProgressIndicator(strokeWidth = 3.dp)
            }
            else -> {
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxWidth()
                        .background(Color(0xFF1A1D21), BloomShape(12.dp))
                        .clip(BloomShape(12.dp))
                        .transformable(state = transform, canPan = { scale > 1f }),
                ) {
                    LazyColumn(
                        state = listState,
                        modifier = Modifier
                            .fillMaxSize()
                            .graphicsLayer(
                                scaleX = scale,
                                scaleY = scale,
                                translationX = offset.x,
                                translationY = offset.y,
                            ),
                        contentPadding = PaddingValues(vertical = 10.dp, horizontal = 8.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        items((0 until pageCount).toList(), key = { it }) { pageIdx ->
                            val pageNumber = pageIdx + 1
                            val pageMarkers = markersByPage[pageNumber].orEmpty()
                            var bitmap by remember(pageIdx, renderer) {
                                mutableStateOf(bitmapCache.get(pageIdx))
                            }
                            LaunchedEffect(renderer, pageIdx) {
                                val r = renderer ?: return@LaunchedEffect
                                val cached = bitmapCache.get(pageIdx)
                                if (cached != null) {
                                    bitmap = cached
                                    return@LaunchedEffect
                                }
                                val rendered = withContext(Dispatchers.IO) {
                                    renderMutex.withLock {
                                        runCatching {
                                            r.openPage(pageIdx).use { pg ->
                                                val targetW = 1280
                                                val ratio = targetW.toFloat() / pg.width.coerceAtLeast(1)
                                                val targetH = (pg.height * ratio).toInt().coerceIn(200, 2800)
                                                val bmp = Bitmap.createBitmap(targetW, targetH, Bitmap.Config.ARGB_8888)
                                                bmp.eraseColor(AndroidColor.WHITE)
                                                pg.render(bmp, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                                                bmp
                                            }
                                        }.getOrNull()
                                    }
                                }
                                if (rendered != null && isActive) {
                                    bitmapCache.put(pageIdx, rendered)
                                    bitmap = rendered
                                }
                            }
                            BoxWithConstraints(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(end = if (pageMarkers.isNotEmpty()) 22.dp else 0.dp)
                                    .aspectRatio(
                                        bitmap?.let { it.width.toFloat() / it.height.coerceAtLeast(1) }
                                            ?: defaultAspect,
                                    )
                                    .background(Color.White, BloomShape(6.dp))
                                    .combinedClickable(
                                        onClick = {},
                                        onLongClick = { if (onAskPdf != null) openAskSheet(pageNumber) },
                                    ),
                            ) {
                                if (bitmap != null) {
                                    Image(
                                        bitmap = bitmap!!.asImageBitmap(),
                                        contentDescription = UiText.pdf_page(pageNumber),
                                        contentScale = ContentScale.FillWidth,
                                        modifier = Modifier.fillMaxSize(),
                                    )
                                } else {
                                    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                                        CircularProgressIndicator(strokeWidth = 2.dp, modifier = Modifier.size(22.dp))
                                    }
                                }
                                Surface(
                                    color = Color(0x88000000),
                                    shape = BloomShape(6.dp),
                                    modifier = Modifier
                                        .align(Alignment.BottomStart)
                                        .padding(6.dp),
                                ) {
                                    Text(
                                        text = pageNumber.toString(),
                                        color = Color.White,
                                        fontSize = 10.sp,
                                        modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
                                    )
                                }
                                pageMarkers.forEachIndexed { idx, marker ->
                                    val yFraction = (marker.yRatio + idx * 0.04f).coerceIn(0.06f, 0.92f)
                                    Surface(
                                        onClick = { onJumpToMessage?.invoke(marker.workspaceId, marker.messageId) },
                                        shape = CircleShape,
                                        color = MaterialTheme.colorScheme.primaryContainer,
                                        tonalElevation = 4.dp,
                                        modifier = Modifier
                                            .align(Alignment.TopEnd)
                                            .padding(top = maxHeight * yFraction)
                                            .size(24.dp),
                                    ) {
                                        Box(contentAlignment = Alignment.Center) {
                                            Text(
                                                text = "?",
                                                fontSize = 12.sp,
                                                fontWeight = FontWeight.Bold,
                                                color = MaterialTheme.colorScheme.onPrimaryContainer,
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                Surface(
                    shape = BloomShape(18.dp),
                    color = MaterialTheme.colorScheme.surfaceContainerLow,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(2.dp),
                    ) {
                        IconButton(
                            onClick = { showStudySheet = true },
                            modifier = Modifier.size(36.dp),
                        ) {
                            Icon(Icons.AutoMirrored.Rounded.List, contentDescription = UiText.pdf_outline, modifier = Modifier.size(19.dp))
                        }
                        FilledTonalIconButton(
                            enabled = currentPage > 1,
                            onClick = { jumpTo(currentPage - 1) },
                            modifier = Modifier.size(32.dp),
                        ) {
                            Icon(Icons.AutoMirrored.Rounded.NavigateBefore, contentDescription = UiText.previous_page, modifier = Modifier.size(18.dp))
                        }
                        Text(
                            text = "$currentPage / $pageCount",
                            style = MaterialTheme.typography.labelLarge,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier
                                .clickable {
                                    jumpInput = currentPage.toString()
                                    showJumpDialog = true
                                }
                                .padding(horizontal = 6.dp, vertical = 4.dp),
                        )
                        FilledTonalIconButton(
                            enabled = currentPage < pageCount,
                            onClick = { jumpTo(currentPage + 1) },
                            modifier = Modifier.size(32.dp),
                        ) {
                            Icon(Icons.AutoMirrored.Rounded.NavigateNext, contentDescription = UiText.next_page, modifier = Modifier.size(18.dp))
                        }
                        Spacer(Modifier.weight(1f))
                        if (cacheLabel != null) {
                            Text(
                                text = cacheLabel,
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.padding(end = 4.dp),
                            )
                        }
                        IconButton(
                            onClick = {
                                if (currentBookmark != null) studyStore.removeBookmark(docKey, currentBookmark.id)
                                else studyStore.addBookmark(docKey, currentPage, UiText.pdf_page(currentPage))
                            },
                            modifier = Modifier.size(34.dp),
                        ) {
                            Icon(
                                if (currentBookmark != null) Icons.Rounded.Bookmark else Icons.Rounded.BookmarkBorder,
                                contentDescription = if (currentBookmark != null) UiText.pdf_remove_bookmark else UiText.pdf_add_bookmark,
                                modifier = Modifier.size(18.dp),
                            )
                        }
                        IconButton(
                            onClick = {
                                scale = if (scale > 1.05f) 1f else 1.75f
                                if (scale == 1f) offset = Offset.Zero
                            },
                            modifier = Modifier.size(34.dp),
                        ) {
                            Icon(
                                if (scale > 1.05f) Icons.Rounded.ZoomOut else Icons.Rounded.ZoomIn,
                                contentDescription = UiText.pdf_jump_page,
                                modifier = Modifier.size(18.dp),
                            )
                        }
                        if (onAskPdf != null) {
                            IconButton(
                                onClick = { openAskSheet(currentPage) },
                                modifier = Modifier.size(34.dp),
                            ) {
                                Icon(Icons.Rounded.AutoAwesome, contentDescription = UiText.pdf_ask_ai, modifier = Modifier.size(18.dp))
                            }
                        }
                    }
                }
            }
        }
    }

    if (showJumpDialog) {
        AlertDialog(
            onDismissRequest = { showJumpDialog = false },
            title = { Text(UiText.pdf_jump_page) },
            text = {
                OutlinedTextField(
                    value = jumpInput,
                    onValueChange = { jumpInput = it.filter(Char::isDigit) },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    singleLine = true,
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    jumpInput.toIntOrNull()?.let { jumpTo(it) }
                    showJumpDialog = false
                }) { Text(UiText.pdf_ok) }
            },
            dismissButton = {
                TextButton(onClick = { showJumpDialog = false }) { Text(UiText.pdf_cancel) }
            },
        )
    }

    if (editingBookmark != null) {
        val target = editingBookmark!!
        AlertDialog(
            onDismissRequest = { editingBookmark = null },
            title = { Text(UiText.pdf_rename_bookmark) },
            text = {
                OutlinedTextField(
                    value = bookmarkDraft,
                    onValueChange = { bookmarkDraft = it },
                    placeholder = { Text(UiText.pdf_bookmark_placeholder) },
                    singleLine = true,
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    studyStore.renameBookmark(docKey, target.id, bookmarkDraft)
                    editingBookmark = null
                }) { Text(UiText.pdf_ok) }
            },
            dismissButton = {
                TextButton(onClick = { editingBookmark = null }) { Text(UiText.pdf_cancel) }
            },
        )
    }

    if (showStudySheet) {
        ModalBottomSheet(
            onDismissRequest = { showStudySheet = false },
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        ) {
            Column(Modifier.fillMaxWidth().heightIn(max = 520.dp)) {
                TabRow(selectedTabIndex = sheetTab) {
                    Tab(selected = sheetTab == 0, onClick = { sheetTab = 0 }, text = { Text(UiText.pdf_outline) })
                    Tab(
                        selected = sheetTab == 1,
                        onClick = { sheetTab = 1 },
                        text = { Text("${UiText.pdf_bookmarks}${if (study.bookmarks.isNotEmpty()) " (${study.bookmarks.size})" else ""}") },
                    )
                    Tab(
                        selected = sheetTab == 2,
                        onClick = { sheetTab = 2 },
                        text = { Text("${UiText.pdf_markers}${if (study.markers.isNotEmpty()) " (${study.markers.size})" else ""}") },
                    )
                }
                LazyColumn(
                    modifier = Modifier.fillMaxWidth(),
                    contentPadding = PaddingValues(12.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    when (sheetTab) {
                        0 -> {
                            if (outline.isEmpty()) {
                                item { Text(UiText.pdf_no_outline, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(16.dp)) }
                            } else {
                                items(outline) { entry ->
                                    Row(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .clickable(enabled = entry.page != null) {
                                                entry.page?.let { jumpTo(it) }
                                                showStudySheet = false
                                            }
                                            .padding(start = (entry.depth * 14).dp, top = 8.dp, bottom = 8.dp, end = 8.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        Text(entry.title, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                                        entry.page?.let {
                                            Text(UiText.pdf_short_page(it), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                        }
                                    }
                                    HorizontalDivider(thickness = 0.5.dp, color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.4f))
                                }
                            }
                        }
                        1 -> {
                            item {
                                OutlinedButton(
                                    onClick = { studyStore.addBookmark(docKey, currentPage, UiText.pdf_page(currentPage)) },
                                    modifier = Modifier.fillMaxWidth(),
                                ) {
                                    Text("+ ${UiText.pdf_add_bookmark} (${UiText.pdf_short_page(currentPage)})")
                                }
                            }
                            if (study.bookmarks.isEmpty()) {
                                item { Text(UiText.pdf_no_bookmarks, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(16.dp)) }
                            } else {
                                items(study.bookmarks, key = { it.id }) { bm ->
                                    Surface(shape = BloomShape(10.dp), color = MaterialTheme.colorScheme.surfaceContainer) {
                                        Row(
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .clickable {
                                                    jumpTo(bm.page)
                                                    showStudySheet = false
                                                }
                                                .padding(horizontal = 12.dp, vertical = 8.dp),
                                            verticalAlignment = Alignment.CenterVertically,
                                        ) {
                                            Column(Modifier.weight(1f)) {
                                                Text(bm.label, maxLines = 1, overflow = TextOverflow.Ellipsis, fontWeight = FontWeight.Medium)
                                                Text(UiText.pdf_short_page(bm.page), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                            }
                                            IconButton(onClick = {
                                                bookmarkDraft = bm.label
                                                editingBookmark = bm
                                            }) { Icon(Icons.Rounded.Edit, contentDescription = UiText.pdf_rename_bookmark, modifier = Modifier.size(18.dp)) }
                                            IconButton(onClick = { studyStore.removeBookmark(docKey, bm.id) }) {
                                                Icon(Icons.Rounded.Delete, contentDescription = UiText.pdf_delete, modifier = Modifier.size(18.dp))
                                            }
                                        }
                                    }
                                }
                            }
                        }
                        else -> {
                            if (study.markers.isEmpty()) {
                                item { Text(UiText.pdf_no_markers, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(16.dp)) }
                            } else {
                                items(study.markers, key = { it.id }) { marker ->
                                    PdfMarkerCard(
                                        marker = marker,
                                        onJumpPage = {
                                            jumpTo(marker.page)
                                            showStudySheet = false
                                        },
                                        onJumpMessage = onJumpToMessage?.let { cb ->
                                            {
                                                showStudySheet = false
                                                cb(marker.workspaceId, marker.messageId)
                                            }
                                        },
                                        onDelete = { studyStore.removeMarker(docKey, marker.id) },
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    if (askSheetPage != null) {
        val page = askSheetPage!!
        ModalBottomSheet(
            onDismissRequest = { askSheetPage = null },
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = 16.dp, vertical = 10.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Text("${UiText.pdf_ask_ai} · ${UiText.pdf_short_page(page)}", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                when {
                    loadingPassages -> Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp)
                        Text(UiText.pdf_extracting_text)
                    }
                    passages.isEmpty() -> Text(UiText.pdf_no_text, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    else -> {
                        passages.take(12).forEach { passage ->
                            val active = selectedQuote == passage.text.take(600)
                            Surface(
                                onClick = {
                                    selectedQuote = passage.text.take(600)
                                    selectedYRatio = passage.yRatio
                                },
                                shape = BloomShape(10.dp),
                                color = if (active) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surfaceContainer,
                            ) {
                                SelectionContainer {
                                    Text(
                                        text = passage.text,
                                        maxLines = 4,
                                        overflow = TextOverflow.Ellipsis,
                                        style = MaterialTheme.typography.bodySmall,
                                        modifier = Modifier.fillMaxWidth().padding(10.dp),
                                    )
                                }
                            }
                        }
                    }
                }
                OutlinedTextField(
                    value = questionDraft,
                    onValueChange = { questionDraft = it },
                    placeholder = { Text(UiText.pdf_question_placeholder) },
                    modifier = Modifier.fillMaxWidth(),
                    maxLines = 3,
                )
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    OutlinedButton(
                        enabled = selectedQuote.isNotBlank() || questionDraft.isNotBlank(),
                        onClick = {
                            onAskPdf?.invoke(docKey, path, page, selectedYRatio, selectedQuote, questionDraft, false)
                            askSheetPage = null
                        },
                        modifier = Modifier.weight(1f),
                    ) { Text(UiText.pdf_insert_draft) }
                    Button(
                        enabled = selectedQuote.isNotBlank() || questionDraft.isNotBlank(),
                        onClick = {
                            onAskPdf?.invoke(docKey, path, page, selectedYRatio, selectedQuote, questionDraft, true)
                            askSheetPage = null
                        },
                        modifier = Modifier.weight(1f),
                    ) { Text(UiText.pdf_send_now) }
                }
                Spacer(Modifier.height(8.dp))
            }
        }
    }
}

@Composable
private fun PdfMarkerCard(
    marker: PdfAskMarker,
    onJumpPage: () -> Unit,
    onJumpMessage: (() -> Unit)?,
    onDelete: () -> Unit,
) {
    Surface(shape = BloomShape(10.dp), color = MaterialTheme.colorScheme.surfaceContainer) {
        Column(Modifier.fillMaxWidth().padding(10.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                Icon(Icons.Rounded.QuestionAnswer, contentDescription = null, modifier = Modifier.size(15.dp), tint = MaterialTheme.colorScheme.primary)
                Spacer(Modifier.width(6.dp))
                Text(
                    marker.promptPreview.ifBlank { UiText.pdf_page(marker.page) },
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    fontWeight = FontWeight.Medium,
                    modifier = Modifier.weight(1f).clickable(onClick = onJumpPage),
                )
                Text(UiText.pdf_short_page(marker.page), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            if (marker.quote.isNotBlank()) {
                Text(
                    marker.quote,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                if (onJumpMessage != null) {
                    TextButton(onClick = onJumpMessage) { Text(UiText.pdf_jump_to_message) }
                }
                Spacer(Modifier.weight(1f))
                IconButton(onClick = onDelete, modifier = Modifier.size(30.dp)) {
                    Icon(Icons.Rounded.Delete, contentDescription = UiText.pdf_delete, modifier = Modifier.size(16.dp))
                }
            }
        }
    }
}
