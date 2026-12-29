package fogsong.yoke.ui.screens.board

import fogsong.yoke.core.UiText
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import fogsong.yoke.ui.theme.BloomShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import fogsong.yoke.data.media.ImageLoader
import fogsong.yoke.data.model.DirEntryItem
import fogsong.yoke.data.model.FileViewResult
import fogsong.yoke.ui.components.BloomFileIcon
import fogsong.yoke.ui.components.BloomSelectPill
import fogsong.yoke.ui.components.MarkdownView
import fogsong.yoke.ui.theme.LocalBloomColors

internal fun noteChild(parent: String, entry: DirEntryItem): String? {
    val name = entry.name
    if (name.isBlank() || name == "." || name == ".." || '/' in name || '\\' in name) return null
    return "$parent/$name"
}

internal fun expandNoteFolder(path: String): Boolean =
    path.startsWith("notes/") && path.count { it == '/' } == 1 && path != "notes/_archive"

internal fun resolveNoteLink(current: String, link: String): String? {
    val path = link.substringBefore('#').substringBefore('?').replace('\\', '/')
    if (path.isBlank() || link.any { it.isISOControl() }) return null
    if (!path.startsWith("notes/") && !path.startsWith("./") && !path.startsWith("../")) return link
    if (!current.startsWith("notes/") || ':' in path) return null
    val parts = mutableListOf("notes")
    val relative = if (path.startsWith("notes/")) path.removePrefix("notes/")
        else current.removePrefix("notes/").substringBeforeLast('/', "").plus("/") + path
    for (part in relative.split('/')) {
        when (part) {
            "", "." -> continue
            ".." -> if (parts.size > 1) parts.removeAt(parts.lastIndex) else return null
            else -> parts.add(part)
        }
    }
    return parts.takeIf { it.size > 1 }?.joinToString("/")
}

@Composable
internal fun ProjectNotes(
    projectId: String,
    load: suspend (String) -> FileViewResult,
    openFile: (String) -> Unit,
    imageLoader: ImageLoader? = null,
) {
    var selected by remember(projectId) { mutableStateOf<String?>(null) }
    var revision by remember { mutableIntStateOf(0) }
    val listScroll = rememberScrollState()
    val path = selected
    BackHandler(path != null) { selected = null }
    Column(Modifier.fillMaxSize().padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            if (path != null) BloomSelectPill(UiText.all_notes, false) { selected = null }
            BloomSelectPill(UiText.refresh, false) { revision++ }
        }
        key(projectId, path, revision) {
            val scroll = if (path == null) listScroll else rememberScrollState()
            Column(Modifier.fillMaxWidth().verticalScroll(scroll), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                if (path != null) Text(path, color = LocalBloomColors.current.dim)
                NoteBranch(path ?: "notes", load, openFile, imageLoader) { selected = it }
            }
        }
    }
}

@Composable
private fun NoteBranch(
    path: String,
    load: suspend (String) -> FileViewResult,
    openFile: (String) -> Unit,
    imageLoader: ImageLoader?,
    select: (String) -> Unit,
) {
    val colors = LocalBloomColors.current
    val result by produceState<FileViewResult?>(null, path) { value = load(path) }
    val view = result
    when {
        view == null -> Text(UiText.loading_label, color = colors.dim)
        view.error != null -> Text(view.error, color = colors.error)
        view.isDirectory -> {
            if (view.entries.isEmpty()) Text(UiText.no_notes_yet, color = colors.dim)
            view.entries.forEach { entry ->
                val child = noteChild(path, entry) ?: return@forEach
                key(child) {
                    var expanded by remember { mutableStateOf(expandNoteFolder(child)) }
                    Surface(
                        shape = BloomShape(14.dp), color = colors.pane, modifier = Modifier.fillMaxWidth(),
                        onClick = { if (entry.isDir) expanded = !expanded else select(child) },
                    ) {
                        Row(Modifier.padding(12.dp), verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            BloomFileIcon(entry.name, entry.isDir)
                            Text(entry.name, color = colors.ink, modifier = Modifier.weight(1f))
                            if (entry.isDir) Text(if (expanded) "−" else "+", color = colors.dim)
                        }
                    }
                    if (entry.isDir && expanded) {
                        Column(Modifier.padding(start = 14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            NoteBranch(child, load, openFile, imageLoader, select)
                        }
                    }
                }
            }
        }
        view.content != null -> MarkdownView(view.content, imageLoader = imageLoader, onOpenFile = {
            resolveNoteLink(path, it)?.let { target ->
                if (target.startsWith("notes/")) select(target) else openFile(target)
            }
        })
        else -> BloomSelectPill(UiText.open_file, false) { openFile(path) }
    }
    if (view?.truncated == true) Text(UiText.only_the_first_part_is_shown, color = colors.dim)
}
