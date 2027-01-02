package fogsong.yoke.ui.screens.files

import fogsong.yoke.core.UiText
import fogsong.yoke.data.model.SharedFile
import android.widget.Toast
import androidx.compose.foundation.clickable
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.withStyle
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import fogsong.yoke.ui.theme.BloomShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import fogsong.yoke.data.download.DownloadFileHelper
import fogsong.yoke.data.media.ImageLoader
import fogsong.yoke.ui.screens.stage.LocalStageTouchCoordinator
import fogsong.yoke.data.model.DirEntryItem
import fogsong.yoke.data.model.GitChangedFile
import fogsong.yoke.logic.CenterClient
import fogsong.yoke.logic.FileTargetResolver
import fogsong.yoke.logic.markdown.FileRefMatcher
import fogsong.yoke.logic.markdown.SyntaxHighlighter
import fogsong.yoke.ui.components.BloomArtIcon
import fogsong.yoke.ui.components.BloomFileIcon
import fogsong.yoke.ui.components.HtmlFilePreview
import fogsong.yoke.ui.components.LocalMarkdownImageResolver
import fogsong.yoke.ui.components.MAX_HTML_PREVIEW_ASSET_BYTES
import fogsong.yoke.ui.components.MAX_HTML_PREVIEW_BYTES
import fogsong.yoke.ui.components.MarkdownView
import fogsong.yoke.ui.components.PdfViewerPane
import fogsong.yoke.ui.components.StageImageViewer
import fogsong.yoke.ui.components.copyToClipboard
import fogsong.yoke.ui.components.isHtmlPath
import fogsong.yoke.ui.screens.board.BloomSegmentTab
import fogsong.yoke.ui.theme.BloomEase
import fogsong.yoke.ui.theme.LocalBloomColors
import fogsong.yoke.ui.theme.LocalSemanticColors
import fogsong.yoke.ui.theme.bloomPressScale
import fogsong.yoke.ui.theme.bloomSplicedShape

// Android change tree and unified diff parser.

internal data class ChangeDirNode(
    val name: String,
    val path: String,
    val dirs: List<ChangeDirNode>,
    val files: List<GitChangedFile>,
)

internal sealed interface ChangeTreeRow {
    val depth: Int
    val key: String

    data class Folder(val dir: ChangeDirNode, override val depth: Int) : ChangeTreeRow {
        override val key: String get() = "d:${dir.path}"
    }

    data class File(val file: GitChangedFile, val displayName: String, override val depth: Int) : ChangeTreeRow {
        override val key: String get() = "f:${file.status}:${file.path}"
    }
}

internal enum class DiffRowKind { HUNK, CONTEXT, ADD, DEL, NOTE }

internal data class ParsedDiffRow(
    val kind: DiffRowKind,
    val oldLine: Int? = null,
    val newLine: Int? = null,
    val text: String,
)

private val HUNK_REGEX = Regex("""^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@""")

internal object ChangesTreeEngine {
    fun displayName(path: String): String {
        val trimmed = path.trimEnd('/')
        return trimmed.substringAfterLast('/') + if (trimmed == path) "" else "/"
    }

    /** Exact port of `ChangesView.tsx#changeTree`: builds compacted nested folder tree (like VS Code). */
    fun buildTree(files: List<GitChangedFile>): ChangeDirNode {
        class MutableNode(val name: String, val path: String) {
            val dirs = ArrayList<MutableNode>()
            val files = ArrayList<GitChangedFile>()
        }

        val root = MutableNode("", "")
        for (f in files) {
            var cur = root
            val segs = f.path.trimEnd('/').split('/')
            for (i in 0 until (segs.size - 1)) {
                val seg = segs[i]
                if (seg.isEmpty()) continue
                val nextPath = if (cur.path.isEmpty()) seg else "${cur.path}/$seg"
                var child = cur.dirs.firstOrNull { it.name == seg }
                if (child == null) {
                    child = MutableNode(seg, nextPath)
                    cur.dirs.add(child)
                }
                cur = child
            }
            cur.files.add(f)
        }

        fun freeze(node: MutableNode, isRoot: Boolean): ChangeDirNode {
            var cur = node
            var combinedName = cur.name
            while (!isRoot && cur.files.isEmpty() && cur.dirs.size == 1) {
                val only = cur.dirs[0]
                combinedName = if (combinedName.isEmpty()) only.name else "$combinedName/${only.name}"
                cur = only
            }
            val frozenDirs = cur.dirs.map { freeze(it, isRoot = false) }.sortedBy { it.name.lowercase() }
            val frozenFiles = cur.files.sortedBy { displayName(it.path).lowercase() }
            return ChangeDirNode(combinedName, cur.path, frozenDirs, frozenFiles)
        }

        return freeze(root, isRoot = true)
    }

    fun flattenVisible(tree: ChangeDirNode, closedFolders: Set<String>): List<ChangeTreeRow> {
        val out = ArrayList<ChangeTreeRow>()
        fun walk(dir: ChangeDirNode, depth: Int) {
            for (d in dir.dirs) {
                out.add(ChangeTreeRow.Folder(d, depth))
                if (d.path !in closedFolders) walk(d, depth + 1)
            }
            for (f in dir.files) {
                out.add(ChangeTreeRow.File(f, displayName(f.path), depth))
            }
        }
        walk(tree, 0)
        return out
    }

    /** Exact port of `ChangesView.tsx#parseDiff`: unified diff rows with old/new line numbers. */
    fun parseUnifiedDiff(diff: String): List<ParsedDiffRow> {
        val rows = ArrayList<ParsedDiffRow>()
        var o = 0
        var n = 0
        for (line in diff.split('\n')) {
            val m = HUNK_REGEX.find(line)
            when {
                m != null -> {
                    o = m.groupValues[1].toIntOrNull() ?: 0
                    n = m.groupValues[2].toIntOrNull() ?: 0
                    rows.add(ParsedDiffRow(DiffRowKind.HUNK, text = line))
                }
                line.startsWith("+") && !line.startsWith("+++") ->
                    rows.add(ParsedDiffRow(DiffRowKind.ADD, newLine = n++, text = line.drop(1)))
                line.startsWith("-") && !line.startsWith("---") ->
                    rows.add(ParsedDiffRow(DiffRowKind.DEL, oldLine = o++, text = line.drop(1)))
                line.startsWith("\\") ->
                    rows.add(ParsedDiffRow(DiffRowKind.NOTE, text = line.drop(2)))
                line.startsWith(" ") ->
                    rows.add(ParsedDiffRow(DiffRowKind.CONTEXT, oldLine = o++, newLine = n++, text = line.drop(1)))
            }
        }
        return rows
    }
}

@Composable
internal fun FilesScreen(
    rootId: String,
    rootName: String,
    isProject: Boolean,
    shared: SharedFile?,
    initialPath: String?,
    initialTab: Int = 0,
    client: CenterClient,
    imageLoader: ImageLoader,
    onDownload: (String, String?, Long) -> Unit,
    onBack: () -> Unit,
    deviceBrowser: Boolean = false,
    embeddedInStage: Boolean = false,
) {
    val bloom = LocalBloomColors.current
    val semantic = LocalSemanticColors.current
    val context = LocalContext.current
    val viewModel = remember(rootId, isProject, initialPath, initialTab, shared) {
        FilesViewModel(rootId, initialPath, client, initialTab, isProject, shared)
    }
    val ui by viewModel.state.collectAsState()
    androidx.activity.compose.BackHandler {
        if (!viewModel.navigateUp()) onBack()
    }
    val tab = ui.tab
    val currentPath = ui.currentPath
    val onDownloadUrl: (String, String?) -> Unit = { url, name -> onDownload(url, name, -1L) }
    val fileResult = ui.fileResult
    val loadingFile = ui.loadingFile
    val reloadTick = ui.reloadTick
    val diffFiles = ui.diffFiles
    val diffAgainst = ui.diffAgainst
    val selectedDiffFile = ui.selectedDiffFile
    val diffContent = ui.diffContent
    val loadingDiff = ui.loadingDiff
    val pdfBytes = ui.pdfBytes
    val pdfError = ui.pdfError
    val isPdfPath = ui.isPdfPath

    val closedFolders = remember(rootId) { mutableStateMapOf<String, Boolean>() }
    var sourceMode by remember(currentPath) { mutableStateOf(false) }
    val isHtmlFile = isHtmlPath(currentPath)
    val isMarkdownFile = currentPath.endsWith(".md", ignoreCase = true) || currentPath.endsWith(".mdx", ignoreCase = true)
    val isPreviewable = isMarkdownFile || isHtmlFile
    val rawFileUrl = remember(rootId, currentPath, isProject, shared, client) {
        client.rawFileUrl(rootId, currentPath, isProject, shared)
    }
    val resolveMarkdownImage = remember(rootId, isProject, shared, currentPath, client) {
        { rawRef: String ->
            if (shared != null) {
                val parsed = FileRefMatcher.parseTarget(rawRef)
                val p = parsed.path.replace('\\', '/')
                if (FileTargetResolver.isAbsolutePath(p) || p.startsWith("~")) null
                else {
                    val local = FileTargetResolver.resolveRelativeLink(currentPath, rawRef, shared = true)
                    client.rawFileUrl(rootId, local.path, isProject = false, shared = shared)
                }
            } else {
                val resolved = FileTargetResolver.resolveRelativeLink(currentPath, rawRef, isProject = isProject)
                client.rawFileUrl(rootId, resolved.path, isProject = isProject)
            }
        }
    }

    LaunchedEffect(viewModel, currentPath, reloadTick, tab) { if (tab == 0) viewModel.loadCurrentPath(forceRefresh = reloadTick > 0) }
    LaunchedEffect(tab, rootId, reloadTick, selectedDiffFile) { if (tab == 1 && selectedDiffFile == null) viewModel.loadDiffList(forceRefresh = reloadTick > 0) }
    LaunchedEffect(selectedDiffFile, diffAgainst, reloadTick, tab) { if (tab == 1 && selectedDiffFile != null) viewModel.loadSelectedDiff(forceRefresh = reloadTick > 0) }

    val changeTree = remember(diffFiles) { ChangesTreeEngine.buildTree(diffFiles) }
    val closedSet = closedFolders.entries.asSequence().filter { it.value }.map { it.key }.toSet()
    val visibleChangeRows = remember(changeTree, closedSet) {
        ChangesTreeEngine.flattenVisible(changeTree, closedSet)
    }
    val totalAdded = remember(diffFiles) { diffFiles.sumOf { it.added ?: 0 } }
    val totalRemoved = remember(diffFiles) { diffFiles.sumOf { it.removed ?: 0 } }

    Column(modifier = Modifier.fillMaxSize().background(bloom.bg).navigationBarsPadding()) {
        if (!embeddedInStage) {
            var menu by remember { mutableStateOf(false) }
            Row(Modifier.fillMaxWidth().padding(start = 18.dp, end = 12.dp, top = 8.dp, bottom = 8.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Box(Modifier.weight(1f)) {
                    Column(Modifier.clip(BloomShape(12.dp)).clickable { menu = true }) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(if (tab == 0) UiText.files else UiText.changes, fontSize = 21.sp,
                                fontWeight = FontWeight.Bold, letterSpacing = (-0.35).sp, color = bloom.ink)
                            BloomArtIcon("expand_more", size = 18.dp, tint = bloom.dim)
                        }
                        Text(rootName, fontSize = 14.sp, color = bloom.dim, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                    DropdownMenu(menu, { menu = false }, shape = BloomShape(18.dp), containerColor = bloom.pane) {
                        if (!deviceBrowser && !isProject && shared == null) DropdownMenuItem(
                            text = { Text(if (tab == 0) UiText.changes else UiText.files, color = bloom.ink) },
                            onClick = { menu = false; viewModel.selectTab(1 - tab) })
                        DropdownMenuItem(text = { Text(UiText.refresh, color = bloom.ink) },
                            onClick = { menu = false; viewModel.refresh() })
                    }
                }
                Surface(onClick = onBack, shape = CircleShape, color = bloom.soft, modifier = Modifier.size(44.dp)) {
                    Box(contentAlignment = Alignment.Center) { BloomArtIcon("close", size = 24.dp, tint = bloom.ink) }
                }
            }
        }

        ui.truncationNotice?.takeIf { !(tab == 0 && isHtmlFile && !sourceMode) }?.let { notice ->
            Surface(shape = BloomShape(10.dp), color = bloom.sel,
                modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp)) {
                Text(notice, color = bloom.selink, fontSize = 12.sp, modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp))
            }
        }
        if (tab == 0) {
            // Flush low-noise navigation bar: Up + path / device path input + Source/Preview + Copy + Download
            val isFileLoaded = isPdfPath || (fileResult != null && !fileResult.isDirectory && fileResult.error == null)
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(bloom.bg)
                    .heightIn(min = 40.dp)
                    .padding(horizontal = 10.dp, vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                if (shared == null && fileParent(currentPath) != null) {
                    Box(
                        modifier = Modifier
                            .size(30.dp)
                            .clip(BloomShape(8.dp))
                            .background(bloom.pane)
                            .clickable { viewModel.navigateUp() },
                        contentAlignment = Alignment.Center,
                    ) {
                        BloomArtIcon("expand_more", size = 16.dp, tint = bloom.strong, modifier = Modifier.rotate(180f))
                    }
                }
                if (deviceBrowser) {
                    var entry by remember(currentPath) { mutableStateOf(currentPath) }
                    val focus = androidx.compose.ui.platform.LocalFocusManager.current
                    fun go() {
                        focus.clearFocus()
                        val path = devicePath(entry)
                        if (path == currentPath) viewModel.refresh() else viewModel.openPath(path)
                    }
                    androidx.compose.foundation.text.BasicTextField(
                        value = entry, onValueChange = { entry = it }, singleLine = true,
                        modifier = Modifier
                            .weight(1f)
                            .clip(BloomShape(8.dp))
                            .background(bloom.pane)
                            .padding(horizontal = 10.dp, vertical = 7.dp),
                        textStyle = MaterialTheme.typography.bodySmall.copy(
                            color = bloom.ink,
                            fontFamily = FontFamily.Monospace,
                            fontSize = 12.sp,
                        ),
                        cursorBrush = androidx.compose.ui.graphics.SolidColor(bloom.accent),
                        keyboardOptions = androidx.compose.foundation.text.KeyboardOptions(
                            imeAction = androidx.compose.ui.text.input.ImeAction.Go),
                        keyboardActions = androidx.compose.foundation.text.KeyboardActions(onGo = { go() }),
                    )
                    Text(
                        text = UiText.go,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Medium,
                        color = bloom.selink,
                        modifier = Modifier
                            .clip(BloomShape(8.dp))
                            .background(bloom.sel)
                            .clickable { go() }
                            .padding(horizontal = 10.dp, vertical = 6.dp),
                    )
                } else Text(
                    text = if (currentPath == ".") "/" else currentPath,
                    fontSize = 12.sp,
                    fontFamily = FontFamily.Monospace,
                    color = bloom.dim,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f).padding(horizontal = 4.dp),
                )
                if (isFileLoaded && isPreviewable && fileResult?.content != null) {
                    Text(
                        text = if (sourceMode) UiText.preview else UiText.source,
                        fontSize = 11.5.sp,
                        fontWeight = FontWeight.Medium,
                        color = if (sourceMode) bloom.selink else bloom.dim,
                        modifier = Modifier
                            .clip(BloomShape(6.dp))
                            .background(if (sourceMode) bloom.sel else Color.Transparent)
                            .clickable { sourceMode = !sourceMode }
                            .padding(horizontal = 7.dp, vertical = 4.dp),
                    )
                }
                if (isFileLoaded && fileResult?.content != null) {
                    Text(
                        text = UiText.copy,
                        fontSize = 11.5.sp,
                        fontWeight = FontWeight.Medium,
                        color = bloom.dim,
                        modifier = Modifier
                            .clip(BloomShape(6.dp))
                            .clickable {
                                copyToClipboard(context, currentPath, fileResult.content)
                                Toast.makeText(context, UiText.file_contents_copied, Toast.LENGTH_SHORT).show()
                            }
                            .padding(horizontal = 7.dp, vertical = 4.dp),
                    )
                }
                if (isFileLoaded) {
                    rawFileUrl?.let { rawUrl ->
                        Box(
                            modifier = Modifier
                                .size(28.dp)
                                .clip(BloomShape(6.dp))
                                .clickable {
                                    onDownload(rawUrl, currentPath.substringAfterLast('/'), shared?.file?.size ?: fileResult?.size ?: -1L)
                                    Toast.makeText(context, UiText.added_to_downloads, Toast.LENGTH_SHORT).show()
                                },
                            contentAlignment = Alignment.Center,
                        ) {
                            BloomArtIcon("download", size = 15.dp, tint = bloom.dim)
                        }
                    }
                }
            }
            HorizontalDivider(thickness = 1.dp, color = bloom.rule.copy(alpha = 0.65f))

            val parts = remember(currentPath) {
                pathTrail(currentPath)
            }
            if (shared == null && parts.isNotEmpty()) {
                LazyRow(
                    contentPadding = PaddingValues(horizontal = 14.dp, vertical = 2.dp),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    item {
                        Surface(onClick = { viewModel.openPath(if (deviceBrowser) "~" else ".") }, shape = CircleShape, color = bloom.pane) {
                            Text(if (deviceBrowser) UiText.home else UiText.workspace_label, style = MaterialTheme.typography.labelMedium, color = bloom.dim, modifier = Modifier.padding(horizontal = 11.dp, vertical = 5.dp))
                        }
                    }
                    items(parts.indices.toList()) { idx ->
                        val target = parts[idx]
                        val last = idx == parts.lastIndex
                        Surface(onClick = { viewModel.openPath(target) }, shape = CircleShape, color = if (last) bloom.sel else bloom.pane) {
                            Text(target.substringAfterLast('/').ifEmpty { target }, style = MaterialTheme.typography.labelMedium, color = if (last) bloom.selink else bloom.ink, modifier = Modifier.padding(horizontal = 11.dp, vertical = 5.dp))
                        }
                    }
                }
            }

            val res = fileResult
            when {
                loadingFile -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = bloom.accent) }
                isPdfPath && pdfError != null -> FileReadFailure(pdfError, viewModel::refresh)
                isPdfPath && rawFileUrl != null -> PdfViewerPane(
                    pdfUrl = rawFileUrl,
                    docKey = fogsong.yoke.data.cache.PdfStudyProtocol.docKey(
                        hostId = null,
                        scope = shared?.let { "share:${it.target.device}:${it.target.folder.id}" } ?: rootId,
                        path = currentPath,
                    ),
                    path = currentPath,
                    client = client,
                    modifier = Modifier.fillMaxSize().padding(horizontal = 12.dp),
                )
                isPdfPath && pdfBytes != null -> PdfViewerPane(
                    pdfBytes = pdfBytes,
                    docKey = fogsong.yoke.data.cache.PdfStudyProtocol.docKey(
                        hostId = null,
                        scope = shared?.let { "share:${it.target.device}:${it.target.folder.id}" } ?: rootId,
                        path = currentPath,
                    ),
                    path = currentPath,
                    modifier = Modifier.fillMaxSize().padding(horizontal = 12.dp),
                )
                res?.error != null -> FileReadFailure(
                    reason = res.error,
                    retry = viewModel::refresh,
                    candidates = res.candidates,
                    onSelectCandidate = if (shared == null) viewModel::openPath else null,
                )
                res?.isDirectory == true -> {
                    val sorted = remember(res.entries) {
                        res.entries.sortedWith(compareByDescending<DirEntryItem> { it.isDir }.thenBy { it.name.lowercase() })
                    }
                    if (sorted.isEmpty()) {
                        Box(Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
                            Text(UiText.empty_folder, color = bloom.dim)
                        }
                    } else {
                        LazyColumn(
                            contentPadding = PaddingValues(top = 4.dp, bottom = 24.dp),
                        ) {
                            itemsIndexed(sorted, key = { _, it -> it.name }) { idx, entry ->
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .heightIn(min = 42.dp)
                                        .clickable {
                                            viewModel.openPath(childPath(currentPath, entry.name))
                                        }
                                        .padding(horizontal = 14.dp, vertical = 8.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                                ) {
                                    BloomFileIcon(name = entry.name, isDir = entry.isDir)
                                    Text(
                                        text = entry.name,
                                        fontSize = 14.sp,
                                        fontWeight = if (entry.isDir) FontWeight.Medium else FontWeight.Normal,
                                        color = bloom.ink,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f),
                                    )
                                    if (!entry.isDir && entry.size > 0) {
                                        Text(
                                            text = DownloadFileHelper.formatBytes(entry.size),
                                            fontFamily = FontFamily.Monospace,
                                            fontSize = 11.sp,
                                            color = bloom.mute,
                                        )
                                    } else if (entry.isDir) {
                                        BloomArtIcon("drawer_arrow", size = 14.dp, tint = bloom.mute)
                                    }
                                }
                                if (idx < sorted.lastIndex) {
                                    HorizontalDivider(
                                        modifier = Modifier.padding(start = 42.dp, end = 14.dp),
                                        thickness = 0.5.dp,
                                        color = bloom.rule.copy(alpha = 0.45f),
                                    )
                                }
                            }
                        }
                    }
                }
                res?.isImage == true -> {
                    rawFileUrl?.let { rawUrl ->
                        StageImageViewer(
                            alt = currentPath.substringAfterLast('/'),
                            url = rawUrl,
                            imageLoader = imageLoader,
                            onDownloadUrl = { url, name ->
                                onDownload(url, name, shared?.file?.size ?: res.size.takeIf { it > 0 } ?: -1L)
                            },
                            modifier = Modifier.fillMaxSize(),
                        )
                    }
                }
                res?.content != null -> {
                    if (isHtmlFile && !sourceMode) {
                        val effectiveHtmlPath = res.path.takeIf { it.isNotBlank() } ?: currentPath
                        HtmlFilePreview(
                            content = res.content,
                            truncated = res.truncated,
                            size = shared?.file?.size ?: res.size,
                            rawUrl = rawFileUrl,
                            fetchFullBytes = { url, force ->
                                client.fetchRawBytes(url, maxBytes = MAX_HTML_PREVIEW_BYTES, forceRefresh = force)
                            },
                            onViewSource = { sourceMode = true },
                            onDownload = rawFileUrl?.let { url ->
                                {
                                    onDownload(url, currentPath.substringAfterLast('/'), shared?.file?.size ?: res.size.takeIf { it > 0 } ?: -1L)
                                    Toast.makeText(context, UiText.added_to_downloads, Toast.LENGTH_SHORT).show()
                                }
                            },
                            reloadTick = reloadTick,
                            currentPath = effectiveHtmlPath,
                            shared = shared != null,
                            loadRelativeAsset = if (shared == null) {
                                { assetPath ->
                                    val url = client.rawFileUrl(rootId, assetPath, isProject)
                                    if (url != null) {
                                        client.fetchRawBytes(url, maxBytes = MAX_HTML_PREVIEW_ASSET_BYTES).getOrNull()
                                    } else null
                                }
                            } else null,
                            onOpenRelativeLink = if (shared == null) {
                                { ref -> viewModel.openPath(ref.path) }
                            } else null,
                            modifier = Modifier.fillMaxSize(),
                        )
                    } else if (isMarkdownFile && !sourceMode) {
                        Box(
                            modifier = Modifier
                                .fillMaxSize()
                                .background(bloom.bg)
                                .verticalScroll(rememberScrollState())
                                .padding(horizontal = 16.dp, vertical = 14.dp),
                        ) {
                            CompositionLocalProvider(LocalMarkdownImageResolver provides resolveMarkdownImage) {
                                MarkdownView(
                                    markdown = res.content,
                                    imageLoader = imageLoader,
                                    onOpenFile = if (shared == null) viewModel::openPath else null,
                                    onDownloadUrl = onDownloadUrl,
                                )
                            }
                        }
                    } else {
                        BloomCodeView(
                            content = res.content,
                            extension = currentPath.substringAfterLast('.', ""),
                            isDark = semantic.isDark,
                        )
                    }
                }
                else -> {
                    Box(Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
                        Text(UiText.binary_file_tap_above_to_download, color = bloom.dim)
                    }
                }
            }
        } else {
            // Compact folder tree and unified diff with line numbers.
            when {
                ui.diffError != null -> FileReadFailure(ui.diffError.orEmpty(), viewModel::refresh)
                loadingDiff -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = bloom.accent) }
                selectedDiffFile != null -> {
                    // Exact `.fp-bar` for open Diff: Back + file path + `+added -removed` + "Open file"
                    Surface(
                        shape = BloomShape(22.dp),
                        color = bloom.pane,
                        modifier = Modifier.fillMaxWidth().padding(start = 12.dp, end = 12.dp, bottom = 8.dp),
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).padding(6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            Surface(
                                onClick = { viewModel.selectDiffFile(null) },
                                shape = BloomShape(18.dp),
                                color = bloom.soft,
                                modifier = Modifier.size(40.dp),
                            ) {
                                Box(contentAlignment = Alignment.Center) {
                                    BloomArtIcon("expand_more", size = 18.dp, tint = bloom.strong, modifier = Modifier.rotate(90f))
                                }
                            }
                            Column(Modifier.weight(1f).padding(horizontal = 4.dp)) {
                                Text(
                                    text = selectedDiffFile.path,
                                    fontSize = 12.5.sp,
                                    fontWeight = FontWeight.Medium,
                                    color = bloom.ink,
                                    maxLines = 2,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                    selectedDiffFile.added?.takeIf { it > 0 }?.let {
                                        Text("+$it", color = semantic.diffAddText, fontFamily = FontFamily.Monospace, fontSize = 11.5.sp, fontWeight = FontWeight.SemiBold)
                                    }
                                    selectedDiffFile.removed?.takeIf { it > 0 }?.let {
                                        Text("−$it", color = semantic.diffRemoveText, fontFamily = FontFamily.Monospace, fontSize = 11.5.sp, fontWeight = FontWeight.SemiBold)
                                    }
                                }
                            }
                            if (selectedDiffFile.status != "deleted") {
                                Surface(
                                    onClick = {
                                        val targetPath = selectedDiffFile.path
                                        viewModel.selectDiffFile(null)
                                        viewModel.openPath(targetPath)
                                        viewModel.selectTab(0)
                                    },
                                    shape = BloomShape(18.dp),
                                    color = bloom.soft,
                                ) {
                                    Text(
                                        UiText.label_file,
                                        fontSize = 12.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        color = bloom.strong,
                                        modifier = Modifier.padding(horizontal = 11.dp, vertical = 8.dp),
                                    )
                                }
                            }
                        }
                    }

                    BloomUnifiedDiffView(
                        diffText = diffContent.orEmpty(),
                        extension = selectedDiffFile.path.substringAfterLast('.', ""),
                        isDark = semantic.isDark,
                    )
                }
                diffFiles.isEmpty() -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    Text(UiText.no_changes, color = bloom.dim)
                }
                else -> {
                    Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp)
                        .clip(BloomShape(20.dp)).background(bloom.pane)
                        .heightIn(min = 48.dp).padding(horizontal = 12.dp),
                        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                        val repo = ui.diffTop.replace('\\', '/').trimEnd('/').substringAfterLast('/').ifBlank { rootName }
                        Text(listOfNotNull(repo, ui.diffBranch).joinToString(" · "), Modifier.weight(1f),
                            fontSize = 15.sp, fontWeight = FontWeight.SemiBold, color = bloom.ink,
                            maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text("+$totalAdded", fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = semantic.diffAddText)
                        Text("−$totalRemoved", fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = semantic.diffRemoveText)
                    }
                    Text(buildAnnotatedString {
                        val base = ui.diffBase
                        if (base != null) {
                            append(UiText.against)
                            withStyle(SpanStyle(color = bloom.strong, fontWeight = FontWeight.Bold)) { append(base) }
                        } else append(UiText.not_committed)
                        append(if (diffFiles.size == 1) UiText.diff_file else UiText.diff_files(diffFiles.size))
                    }, Modifier.padding(horizontal = 18.dp, vertical = 11.dp), fontSize = 15.sp,
                        fontWeight = FontWeight.Medium, color = bloom.dim)
                    // Compact, collapsible directory tree.
                    LazyColumn(
                        contentPadding = PaddingValues(start = 12.dp, end = 20.dp, top = 2.dp, bottom = 24.dp),
                        verticalArrangement = Arrangement.spacedBy(3.dp),
                    ) {
                        itemsIndexed(visibleChangeRows, key = { _, row -> row.key }) { idx, row ->
                            val shape = bloomSplicedShape(idx, visibleChangeRows.size, outer = 18.dp, inner = 4.dp)
                            val indent = (row.depth * 14).coerceAtMost(56).dp
                            val interaction = remember { MutableInteractionSource() }
                            when (row) {
                                is ChangeTreeRow.Folder -> {
                                    val isClosed = row.dir.path in closedSet
                                    val caretRot by animateFloatAsState(
                                        targetValue = if (isClosed) 0f else 90f,
                                        animationSpec = tween(240, easing = BloomEase),
                                        label = "chg_caret",
                                    )
                                    Surface(
                                        onClick = {
                                            if (isClosed) closedFolders.remove(row.dir.path)
                                            else closedFolders[row.dir.path] = true
                                        },
                                        interactionSource = interaction,
                                        shape = shape,
                                        color = bloom.pane,
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .heightIn(min = 54.dp)
                                            .bloomPressScale(interaction, 0.975f),
                                    ) {
                                        Row(
                                            modifier = Modifier.padding(start = 12.dp + indent, end = 14.dp, top = 10.dp, bottom = 10.dp),
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                                        ) {
                                            BloomArtIcon("drawer_arrow", size = 20.dp, tint = bloom.strong, modifier = Modifier.rotate(caretRot))
                                            BloomFileIcon(name = row.dir.name, isDir = true)
                                            Text(
                                                text = row.dir.name,
                                                style = MaterialTheme.typography.bodyLarge,
                                                fontWeight = FontWeight.SemiBold,
                                                color = bloom.ink,
                                                maxLines = 2,
                                                overflow = TextOverflow.Ellipsis,
                                                modifier = Modifier.weight(1f),
                                            )
                                        }
                                    }
                                }
                                is ChangeTreeRow.File -> {
                                    val f = row.file
                                    val statusColor = when (f.statusLetter) {
                                        "A", "U" -> semantic.diffAddText
                                        "D" -> semantic.diffRemoveText
                                        else -> bloom.accent
                                    }
                                    Surface(
                                        onClick = { viewModel.selectDiffFile(f) },
                                        interactionSource = interaction,
                                        shape = shape,
                                        color = bloom.pane,
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .heightIn(min = 54.dp)
                                            .bloomPressScale(interaction, 0.975f),
                                    ) {
                                        Row(
                                            modifier = Modifier.padding(start = 12.dp + indent, end = 14.dp, top = 10.dp, bottom = 10.dp),
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                                        ) {
                                            Box(
                                                modifier = Modifier
                                                    .size(22.dp)
                                                    .clip(BloomShape(8.dp))
                                                    .background(statusColor.copy(alpha = 0.14f)),
                                                contentAlignment = Alignment.Center,
                                            ) {
                                                Text(
                                                    text = f.statusLetter,
                                                    fontFamily = FontFamily.Monospace,
                                                    fontSize = 11.sp,
                                                    fontWeight = FontWeight.Bold,
                                                    color = statusColor,
                                                )
                                            }
                                            BloomFileIcon(name = row.displayName, isDir = f.path.endsWith("/"))
                                            Text(
                                                text = row.displayName,
                                                style = MaterialTheme.typography.bodyLarge,
                                                color = bloom.ink,
                                                maxLines = 2,
                                                overflow = TextOverflow.Ellipsis,
                                                modifier = Modifier.weight(1f),
                                            )
                                            Row(horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                                                if (f.added == null && f.removed == null) {
                                                    Text(UiText.binary, fontSize = 11.sp, color = bloom.mute)
                                                } else {
                                                    f.added?.takeIf { it > 0 }?.let {
                                                        Text("+$it", color = semantic.diffAddText, fontFamily = FontFamily.Monospace, fontSize = 12.sp, fontWeight = FontWeight.Medium)
                                                    }
                                                    f.removed?.takeIf { it > 0 }?.let {
                                                        Text("−$it", color = semantic.diffRemoveText, fontFamily = FontFamily.Monospace, fontSize = 12.sp, fontWeight = FontWeight.Medium)
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

/** Code viewer with fixed line-number gutter + horizontal syntax-highlighted code (`FilesPanel.tsx#CodeView`) + optional line-range quoting. */
@Composable
internal fun BloomCodeView(
    content: String,
    extension: String,
    isDark: Boolean,
    filePath: String = "",
    onQuoteLines: ((String) -> Unit)? = null,
    verticalScrollState: androidx.compose.foundation.ScrollState = rememberScrollState(),
    targetLine: Int? = null,
    targetEndLine: Int? = null,
    jumpNonce: Int = 0,
) {
    val bloom = LocalBloomColors.current
    val lines = remember(content) {
        val raw = content.split('\n')
        if (raw.size > 1 && raw.last().isEmpty()) raw.dropLast(1) else raw
    }
    val lazyListState = rememberLazyListState()
    var selStart by remember(content) { mutableStateOf<Int?>(null) }
    var selEnd by remember(content) { mutableStateOf<Int?>(null) }
    LaunchedEffect(content, lines.size, targetLine, targetEndLine, jumpNonce) {
        val line = targetLine?.takeIf { it > 0 && lines.isNotEmpty() } ?: return@LaunchedEffect
        val clampedStart = line.coerceIn(1, lines.size)
        val clampedEnd = (targetEndLine ?: clampedStart).coerceIn(clampedStart, lines.size)
        selStart = clampedStart
        selEnd = clampedEnd
        lazyListState.scrollToItem((clampedStart - 1).coerceAtLeast(0))
    }
    val activeRange = remember(selStart, selEnd) {
        val a = selStart ?: return@remember null
        val b = selEnd ?: a
        minOf(a, b)..maxOf(a, b)
    }
    val useLazyLines = onQuoteLines != null || targetLine != null
    val highlightedLines = remember(lines, extension, isDark, bloom.ink, useLazyLines) {
        if (useLazyLines && lines.size <= 2500) {
            lines.map { line ->
                if (line.length <= 400 && extension.isNotBlank()) {
                    SyntaxHighlighter.highlight(line, extension, isDark, plainColor = if (isDark) null else bloom.ink)
                } else null
            }
        } else null
    }
    val gutterText = remember(lines.size) { (1..lines.size).joinToString("\n") }
    val highlightedFull = remember(content, extension, isDark, bloom.ink, useLazyLines) {
        if (!useLazyLines) {
            SyntaxHighlighter.highlight(content, extension, isDark, plainColor = if (isDark) null else bloom.ink)
        } else null
    }

    val touchCoordinator = LocalStageTouchCoordinator.current
    val codeHScroll = rememberScrollState()
    val codeScrollKey = remember(filePath, content.hashCode()) { "code:$filePath:${System.identityHashCode(codeHScroll)}" }
    DisposableEffect(touchCoordinator, codeScrollKey, codeHScroll) {
        touchCoordinator?.registerScroll(codeScrollKey, codeHScroll)
        onDispose { touchCoordinator?.unregisterScroll(codeScrollKey, codeHScroll) }
    }
    // Keep one uniform horizontal track width across all rows so shared codeHScroll never jumps when short lines enter viewport.
    val minCodeTrackDp = remember(lines) {
        val maxChars = lines.maxOfOrNull { it.length } ?: 0
        (maxChars * 7.6f + 28f).coerceAtMost(3600f).dp
    }
    val gutterRule = bloom.rule.copy(alpha = 0.65f)
    val gutterBg = bloom.pane.copy(alpha = 0.50f)

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(bloom.bg),
    ) {
        if (useLazyLines) {
            LazyColumn(
                state = lazyListState,
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(top = 8.dp, bottom = if (activeRange != null) 68.dp else 20.dp),
            ) {
                itemsIndexed(lines) { idx, rawLine ->
                    val lineNo = idx + 1
                    val selected = activeRange != null && lineNo in activeRange
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .background(if (selected) bloom.sel.copy(alpha = 0.55f) else Color.Transparent)
                            .drawBehind {
                                if (selected) {
                                    drawLine(
                                        color = bloom.accent,
                                        start = Offset(1.dp.toPx(), 0f),
                                        end = Offset(1.dp.toPx(), size.height),
                                        strokeWidth = 2.dp.toPx(),
                                    )
                                }
                            }
                            .clickable {
                                when {
                                    selStart == null -> {
                                        selStart = lineNo
                                        selEnd = lineNo
                                    }
                                    selStart == lineNo && selEnd == lineNo -> {
                                        selStart = null
                                        selEnd = null
                                    }
                                    selStart != null && selEnd == selStart -> {
                                        selEnd = lineNo
                                    }
                                    else -> {
                                        selStart = lineNo
                                        selEnd = lineNo
                                    }
                                }
                            },
                    ) {
                        Text(
                            text = lineNo.toString(),
                            fontFamily = FontFamily.Monospace,
                            fontSize = 11.sp,
                            lineHeight = 19.5.sp,
                            color = if (selected) bloom.selink else bloom.mute,
                            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                            textAlign = TextAlign.End,
                            modifier = Modifier
                                .widthIn(min = 44.dp)
                                .background(if (selected) Color.Transparent else gutterBg)
                                .drawBehind {
                                    val x = size.width - 0.5.dp.toPx()
                                    drawLine(
                                        color = gutterRule,
                                        start = Offset(x, 0f),
                                        end = Offset(x, size.height),
                                        strokeWidth = 1.dp.toPx(),
                                    )
                                }
                                .padding(start = 8.dp, end = 8.dp, top = 0.5.dp, bottom = 0.5.dp),
                        )
                        Box(
                            modifier = Modifier
                                .weight(1f)
                                .horizontalScroll(codeHScroll)
                                .padding(start = 10.dp, end = 16.dp, top = 0.5.dp, bottom = 0.5.dp),
                        ) {
                            Box(Modifier.widthIn(min = minCodeTrackDp)) {
                                val styled = highlightedLines?.get(idx) ?: remember(rawLine, extension, isDark, bloom.ink) {
                                    if (rawLine.length <= 400 && extension.isNotBlank()) {
                                        SyntaxHighlighter.highlight(rawLine, extension, isDark, plainColor = if (isDark) null else bloom.ink)
                                    } else null
                                }
                                if (styled != null) {
                                    Text(
                                        text = styled,
                                        fontFamily = FontFamily.Monospace,
                                        fontSize = 12.5.sp,
                                        lineHeight = 19.5.sp,
                                        softWrap = false,
                                    )
                                } else {
                                    Text(
                                        text = rawLine,
                                        fontFamily = FontFamily.Monospace,
                                        fontSize = 12.5.sp,
                                        lineHeight = 19.5.sp,
                                        color = bloom.ink,
                                        softWrap = false,
                                    )
                                }
                            }
                        }
                    }
                }
            }
        } else {
            Row(
                modifier = Modifier
                    .fillMaxSize()
                    .verticalScroll(verticalScrollState)
                    .padding(vertical = 8.dp),
            ) {
                Text(
                    text = gutterText,
                    fontFamily = FontFamily.Monospace,
                    fontSize = 11.sp,
                    lineHeight = 19.5.sp,
                    color = bloom.mute,
                    textAlign = TextAlign.End,
                    modifier = Modifier
                        .widthIn(min = 44.dp)
                        .background(gutterBg)
                        .drawBehind {
                            val x = size.width - 0.5.dp.toPx()
                            drawLine(
                                color = gutterRule,
                                start = Offset(x, 0f),
                                end = Offset(x, size.height),
                                strokeWidth = 1.dp.toPx(),
                            )
                        }
                        .padding(start = 8.dp, end = 8.dp),
                )
                SelectionContainer {
                    Box(
                        modifier = Modifier
                            .weight(1f)
                            .horizontalScroll(codeHScroll)
                            .padding(start = 10.dp, end = 16.dp),
                    ) {
                        Text(
                            text = highlightedFull!!,
                            fontFamily = FontFamily.Monospace,
                            fontSize = 12.5.sp,
                            lineHeight = 19.5.sp,
                            softWrap = false,
                        )
                    }
                }
            }
        }

            if (activeRange != null && onQuoteLines != null) {
                Surface(
                    shape = CircleShape,
                    color = bloom.accent,
                    contentColor = bloom.on,
                    shadowElevation = 4.dp,
                    modifier = Modifier
                        .align(Alignment.BottomCenter)
                        .padding(bottom = 14.dp),
                ) {
                    Row(
                        modifier = Modifier.padding(start = 14.dp, end = 8.dp, top = 7.dp, bottom = 7.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Text(
                            text = "${UiText.quote_selected_lines} · ${UiText.lines_selected(activeRange.first, activeRange.last)}",
                            fontSize = 12.5.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = bloom.on,
                            modifier = Modifier.clickable {
                                val snippet = lines
                                    .subList((activeRange.first - 1).coerceAtLeast(0), activeRange.last.coerceAtMost(lines.size))
                                    .joinToString("\n")
                                val loc = if (activeRange.first == activeRange.last) {
                                    "$filePath:${activeRange.first}"
                                } else {
                                    "$filePath:${activeRange.first}-${activeRange.last}"
                                }
                                val formatted = "`$loc`\n```$extension\n$snippet\n```"
                                selStart = null
                                selEnd = null
                                onQuoteLines(formatted)
                            },
                        )
                        Surface(
                            onClick = { selStart = null; selEnd = null },
                            shape = CircleShape,
                            color = bloom.on.copy(alpha = 0.18f),
                            modifier = Modifier.size(22.dp),
                        ) {
                            Box(contentAlignment = Alignment.Center) {
                                BloomArtIcon("close", size = 13.dp, tint = bloom.on)
                            }
                        }
                    }
                }
            }
    }
}

/** Unified diff viewer with dual line numbers, change colors, and optional line-range quoting. */
@Composable
internal fun BloomUnifiedDiffView(
    diffText: String,
    extension: String,
    isDark: Boolean,
    filePath: String = "",
    onQuoteLines: ((String) -> Unit)? = null,
) {
    val bloom = LocalBloomColors.current
    val semantic = LocalSemanticColors.current
    val rows = remember(diffText) { ChangesTreeEngine.parseUnifiedDiff(diffText) }
    var selStart by remember(diffText) { mutableStateOf<Int?>(null) }
    var selEnd by remember(diffText) { mutableStateOf<Int?>(null) }
    val activeRange = remember(selStart, selEnd) {
        val a = selStart ?: return@remember null
        val b = selEnd ?: a
        minOf(a, b)..maxOf(a, b)
    }

    if (rows.isEmpty()) {
        Box(Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
            Text(UiText.no_text_changes, color = bloom.dim)
        }
        return
    }

    val touchCoordinator = LocalStageTouchCoordinator.current
    val hScroll = rememberScrollState()
    val diffScrollKey = remember(filePath, diffText.hashCode()) { "diff:$filePath:${System.identityHashCode(hScroll)}" }
    DisposableEffect(touchCoordinator, diffScrollKey, hScroll) {
        touchCoordinator?.registerScroll(diffScrollKey, hScroll)
        onDispose { touchCoordinator?.unregisterScroll(diffScrollKey, hScroll) }
    }
    val minDiffTrackDp = remember(rows) {
        val maxChars = rows.maxOfOrNull { it.text.length } ?: 0
        (maxChars * 7.6f + 28f).coerceAtMost(3600f).dp
    }
    val gutterRule = bloom.rule.copy(alpha = 0.65f)

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(bloom.bg),
    ) {
        SelectionContainer {
            LazyColumn(
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(top = 6.dp, bottom = if (activeRange != null) 68.dp else 18.dp),
            ) {
                itemsIndexed(rows) { rowIdx, r ->
                    val isSelected = activeRange != null && rowIdx in activeRange
                    val rowBg = when {
                        isSelected -> bloom.sel.copy(alpha = 0.55f)
                        r.kind == DiffRowKind.ADD -> semantic.diffAddBg
                        r.kind == DiffRowKind.DEL -> semantic.diffRemoveBg
                        r.kind == DiffRowKind.HUNK -> semantic.diffHunkBg
                        else -> Color.Transparent
                    }
                    val signColor = when (r.kind) {
                        DiffRowKind.ADD -> semantic.diffAddText
                        DiffRowKind.DEL -> semantic.diffRemoveText
                        DiffRowKind.HUNK -> semantic.diffHunkText
                        else -> bloom.mute
                    }
                    val selectable = onQuoteLines != null && r.kind != DiffRowKind.HUNK && r.kind != DiffRowKind.NOTE
                    if (r.kind == DiffRowKind.HUNK && rowIdx > 0) {
                        HorizontalDivider(thickness = 0.5.dp, color = gutterRule)
                    }
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .background(rowBg)
                            .drawBehind {
                                if (isSelected) {
                                    drawLine(
                                        color = bloom.accent,
                                        start = Offset(1.dp.toPx(), 0f),
                                        end = Offset(1.dp.toPx(), size.height),
                                        strokeWidth = 2.dp.toPx(),
                                    )
                                }
                            }
                            .then(
                                if (selectable) {
                                    Modifier.clickable {
                                        when {
                                            selStart == null -> {
                                                selStart = rowIdx
                                                selEnd = rowIdx
                                            }
                                            selStart == rowIdx && selEnd == rowIdx -> {
                                                selStart = null
                                                selEnd = null
                                            }
                                            selStart != null && selEnd == selStart -> {
                                                selEnd = rowIdx
                                            }
                                            else -> {
                                                selStart = rowIdx
                                                selEnd = rowIdx
                                            }
                                        }
                                    }
                                } else Modifier,
                            )
                            .padding(
                                horizontal = 8.dp,
                                vertical = if (r.kind == DiffRowKind.HUNK) 4.dp else 0.5.dp,
                            ),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        if (r.kind == DiffRowKind.HUNK || r.kind == DiffRowKind.NOTE) {
                            Spacer(Modifier.width(56.dp))
                            Box(Modifier.weight(1f).horizontalScroll(hScroll)) {
                                Text(
                                    text = r.text,
                                    fontFamily = FontFamily.Monospace,
                                    fontSize = 11.sp,
                                    lineHeight = 18.sp,
                                    fontWeight = FontWeight.Medium,
                                    color = signColor,
                                    softWrap = false,
                                )
                            }
                        } else {
                            Text(
                                text = r.oldLine?.toString() ?: "",
                                fontFamily = FontFamily.Monospace,
                                fontSize = 10.5.sp,
                                lineHeight = 19.5.sp,
                                color = bloom.mute,
                                textAlign = TextAlign.End,
                                modifier = Modifier.width(26.dp),
                            )
                            Spacer(Modifier.width(4.dp))
                            Text(
                                text = r.newLine?.toString() ?: "",
                                fontFamily = FontFamily.Monospace,
                                fontSize = 10.5.sp,
                                lineHeight = 19.5.sp,
                                color = bloom.mute,
                                textAlign = TextAlign.End,
                                modifier = Modifier
                                    .width(26.dp)
                                    .drawBehind {
                                        val x = size.width + 3.dp.toPx()
                                        drawLine(
                                            color = gutterRule,
                                            start = Offset(x, 0f),
                                            end = Offset(x, size.height),
                                            strokeWidth = 1.dp.toPx(),
                                        )
                                    },
                            )
                            Spacer(Modifier.width(6.dp))
                            Text(
                                text = when (r.kind) {
                                    DiffRowKind.ADD -> "+"
                                    DiffRowKind.DEL -> "−"
                                    else -> " "
                                },
                                fontFamily = FontFamily.Monospace,
                                fontSize = 12.sp,
                                lineHeight = 19.5.sp,
                                fontWeight = FontWeight.Bold,
                                color = signColor,
                                textAlign = TextAlign.Center,
                                modifier = Modifier.width(14.dp),
                            )
                            val lineHighlighted = remember(r.text, extension, isDark, bloom.ink) {
                                if (r.text.length <= 400 && extension.isNotBlank()) {
                                    SyntaxHighlighter.highlight(r.text, extension, isDark, plainColor = if (isDark) null else bloom.ink)
                                } else null
                            }
                            Box(modifier = Modifier.weight(1f).horizontalScroll(hScroll).padding(end = 14.dp)) {
                                Box(Modifier.widthIn(min = minDiffTrackDp)) {
                                    if (lineHighlighted != null) {
                                        Text(
                                            text = lineHighlighted,
                                            fontFamily = FontFamily.Monospace,
                                            fontSize = 12.5.sp,
                                            lineHeight = 19.5.sp,
                                            softWrap = false,
                                        )
                                    } else {
                                        Text(
                                            text = r.text,
                                            fontFamily = FontFamily.Monospace,
                                            fontSize = 12.5.sp,
                                            lineHeight = 19.5.sp,
                                            color = bloom.ink,
                                            softWrap = false,
                                        )
                                    }
                                }
                            }
                        }
                    }
                    if (r.kind == DiffRowKind.HUNK) {
                        HorizontalDivider(thickness = 0.5.dp, color = gutterRule)
                    }
                }
            }
        }

            if (activeRange != null && onQuoteLines != null) {
                val chosen = rows.subList(activeRange.first, (activeRange.last + 1).coerceAtMost(rows.size))
                val lineNums = chosen.mapNotNull { it.newLine ?: it.oldLine }
                val label = if (lineNums.isNotEmpty()) {
                    UiText.lines_selected(lineNums.first(), lineNums.last())
                } else {
                    UiText.lines_selected(activeRange.first + 1, activeRange.last + 1)
                }
                Surface(
                    shape = CircleShape,
                    color = bloom.accent,
                    contentColor = bloom.on,
                    shadowElevation = 4.dp,
                    modifier = Modifier
                        .align(Alignment.BottomCenter)
                        .padding(bottom = 14.dp),
                ) {
                    Row(
                        modifier = Modifier.padding(start = 14.dp, end = 8.dp, top = 7.dp, bottom = 7.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Text(
                            text = "${UiText.quote_selected_lines} · $label",
                            fontSize = 12.5.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = bloom.on,
                            modifier = Modifier.clickable {
                                val body = chosen.joinToString("\n") { row ->
                                    val prefix = when (row.kind) {
                                        DiffRowKind.ADD -> "+"
                                        DiffRowKind.DEL -> "-"
                                        else -> " "
                                    }
                                    prefix + row.text
                                }
                                val loc = if (lineNums.isNotEmpty()) {
                                    if (lineNums.first() == lineNums.last()) "$filePath:${lineNums.first()}"
                                    else "$filePath:${lineNums.first()}-${lineNums.last()}"
                                } else filePath
                                selStart = null
                                selEnd = null
                                onQuoteLines("`$loc`\n```diff\n$body\n```")
                            },
                        )
                        Surface(
                            onClick = { selStart = null; selEnd = null },
                            shape = CircleShape,
                            color = bloom.on.copy(alpha = 0.18f),
                            modifier = Modifier.size(22.dp),
                        ) {
                            Box(contentAlignment = Alignment.Center) {
                                BloomArtIcon("close", size = 13.dp, tint = bloom.on)
                            }
                        }
                    }
                }
            }
    }
}

@Composable
internal fun FileReadFailure(
    reason: String,
    retry: () -> Unit,
    candidates: List<String> = emptyList(),
    onSelectCandidate: ((String) -> Unit)? = null,
) {
    val bloom = LocalBloomColors.current
    Column(
        Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(14.dp, Alignment.CenterVertically),
    ) {
        Text(reason, color = bloom.error, textAlign = TextAlign.Center)
        if (candidates.isNotEmpty() && onSelectCandidate != null) {
            Surface(
                shape = BloomShape(18.dp),
                color = bloom.pane,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(
                    modifier = Modifier.padding(vertical = 8.dp),
                    verticalArrangement = Arrangement.spacedBy(2.dp),
                ) {
                    Text(
                        text = UiText.matching_files,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = bloom.dim,
                        modifier = Modifier.padding(horizontal = 14.dp, vertical = 4.dp),
                    )
                    candidates.forEach { candidate ->
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable { onSelectCandidate(candidate) }
                                .padding(horizontal = 14.dp, vertical = 9.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            BloomFileIcon(name = candidate.substringAfterLast('/'), isDir = false)
                            Text(
                                text = candidate,
                                fontSize = 13.sp,
                                fontFamily = FontFamily.Monospace,
                                color = bloom.ink,
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f),
                            )
                        }
                    }
                }
            }
        }
        Text(
            UiText.retry,
            color = bloom.on,
            modifier = Modifier
                .clip(BloomShape(22.dp))
                .background(bloom.accent)
                .clickable(onClick = retry)
                .padding(horizontal = 24.dp, vertical = 12.dp),
        )
    }
}
