package fogsong.yoke.ui.screens.board

import fogsong.yoke.core.UiText
import fogsong.yoke.data.model.FileViewResult
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CircleShape
import fogsong.yoke.ui.theme.BloomShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.HelpOutline
import androidx.compose.material.icons.rounded.BugReport
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.Flag
import androidx.compose.material.icons.rounded.RadioButtonUnchecked
import androidx.compose.material.icons.rounded.Schedule
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import fogsong.yoke.data.media.ImageLoader
import fogsong.yoke.data.model.IssueInfo
import fogsong.yoke.data.model.IssueModuleInfo
import fogsong.yoke.data.model.ObjectiveInfo
import fogsong.yoke.data.model.ProjectInfo
import fogsong.yoke.ui.components.BloomArtIcon
import fogsong.yoke.ui.components.MarkdownView
import fogsong.yoke.ui.theme.BloomEase
import fogsong.yoke.ui.theme.LocalBloomColors
import fogsong.yoke.ui.theme.LocalSemanticColors
import fogsong.yoke.ui.theme.StatusPill
import fogsong.yoke.ui.theme.bloomSplicedShape

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun BoardScreen(
    project: ProjectInfo,
    issueModules: List<IssueModuleInfo>,
    onBack: () -> Unit,
    onOpenWorkspace: (String) -> Unit,
    onOpenFile: (String) -> Unit,
    loadNote: suspend (String) -> FileViewResult,
    embeddedInStage: Boolean = false,
    imageLoader: ImageLoader? = null,
) {
    val bloom = LocalBloomColors.current
    var tab by remember { mutableIntStateOf(0) }
    var searchQuery by remember { mutableStateOf("") }
    val needle = searchQuery.trim().lowercase()
    var archive by remember { mutableStateOf(false) }
    var statuses by remember { mutableStateOf(setOf("active", "later")) }
    val activeObjectives = remember(project.objectives, needle, archive, statuses) {
        project.objectives.filter { obj ->
            obj.archived == archive && (archive || obj.status in statuses) && (needle.isEmpty() ||
                obj.title.lowercase().contains(needle) ||
                obj.id.lowercase().contains(needle) ||
                obj.goal.lowercase().contains(needle) ||
                listOfNotNull(obj.status, obj.priority, obj.area, obj.context, obj.notes, obj.reason)
                    .any { it.contains(needle, ignoreCase = true) } ||
                obj.dependsOn.any { it.contains(needle, ignoreCase = true) } ||
                obj.decisions.any { it.question.contains(needle, true) || it.outcome.orEmpty().contains(needle, true) } ||
                obj.tasks.any { it.text.lowercase().contains(needle) })
        }
    }
    val filteredModules = remember(issueModules, needle) {
        if (needle.isEmpty()) issueModules
        else issueModules.filter { mod ->
            mod.title.lowercase().contains(needle) ||
                mod.id.lowercase().contains(needle) ||
                mod.issues.any { it.text.lowercase().contains(needle) || it.id.lowercase().contains(needle) } ||
                mod.groups.any { g ->
                    g.title.lowercase().contains(needle) ||
                        g.issues.any { it.text.lowercase().contains(needle) || it.id.lowercase().contains(needle) }
                }
        }
    }
    val openIssueCount = remember(issueModules) {
        issueModules.sumOf { mod ->
            mod.issues.count { it.state == "open" || it.state == "decision" } +
                mod.groups.sumOf { g -> g.issues.count { it.state == "open" || it.state == "decision" } }
        }
    }

    Column(
        modifier = Modifier.fillMaxSize().background(bloom.bg).navigationBarsPadding(),
    ) {
        if (!embeddedInStage) {
            // Bloom Panel Header (`panels.css`: 44dp circular back button + bold title)
            Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Surface(onClick = onBack, shape = CircleShape, color = bloom.pane, modifier = Modifier.size(44.dp)) {
                    Box(contentAlignment = Alignment.Center) {
                        BloomArtIcon("expand_more", size = 20.dp, tint = bloom.ink, modifier = Modifier.rotate(90f))
                    }
                }
                Column(Modifier.weight(1f)) {
                    Text(project.name, fontSize = 19.sp, fontWeight = FontWeight.SemiBold, color = bloom.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(UiText.project_board, fontSize = 12.sp, color = bloom.dim)
                }
            }
        } else {
            Spacer(Modifier.height(6.dp))
        }

        // Bloom Pill Tab Switcher (`--soft` track, `--accent` active pill)
        Surface(
            shape = CircleShape,
            color = bloom.soft,
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp),
        ) {
            Row(modifier = Modifier.padding(4.dp), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                BloomSegmentTab(UiText.objectives(activeObjectives.size), tab == 0, Modifier.weight(1.34f)) { tab = 0 }
                BloomSegmentTab(UiText.issues(openIssueCount), tab == 1, Modifier.weight(1f)) { tab = 1 }
                BloomSegmentTab(UiText.notes, tab == 2, Modifier.weight(.76f)) { tab = 2 }
            }
        }

        if (tab == 2) {
            ProjectNotes(project.id, loadNote, onOpenFile, imageLoader = imageLoader)
            return@Column
        }

        // Bloom `bp-search` pill filter (`panels.css`: 44dp, 24dp radius, --pane)
        Surface(
            shape = BloomShape(24.dp),
            color = bloom.pane,
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp).height(44.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxSize().padding(horizontal = 14.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                BloomArtIcon("search", size = 18.dp, tint = bloom.dim)
                Box(modifier = Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
                    if (searchQuery.isEmpty()) {
                        Text(
                            if (tab == 0) UiText.filter_objectives_or_tasks else UiText.filter_issues,
                            fontSize = 14.sp,
                            color = bloom.dim,
                            maxLines = 1,
                        )
                    }
                    BasicTextField(
                        value = searchQuery,
                        onValueChange = { searchQuery = it },
                        singleLine = true,
                        textStyle = MaterialTheme.typography.bodyMedium.copy(color = bloom.ink, fontSize = 14.sp),
                        cursorBrush = SolidColor(bloom.accent),
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
                if (searchQuery.isNotEmpty()) {
                    Box(
                        modifier = Modifier.size(26.dp).clip(CircleShape).clickable { searchQuery = "" },
                        contentAlignment = Alignment.Center,
                    ) {
                        BloomArtIcon("close", size = 15.dp, tint = bloom.dim)
                    }
                }
            }
        }

        if (tab == 0) {
            FlowRow(modifier = Modifier.padding(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                project.objectives.filterNot { it.archived }.map { it.status }.distinct().forEach { status ->
                    fogsong.yoke.ui.components.BloomSelectPill(UiText.state(status), !archive && status in statuses) {
                        statuses = if (archive || status !in statuses) statuses + status else statuses - status
                        archive = false
                    }
                }
                if (project.objectives.any { it.archived }) {
                    fogsong.yoke.ui.components.BloomSelectPill(UiText.archived, archive) { archive = !archive }
                }
            }
            if (activeObjectives.isEmpty()) {
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    Text(if (needle.isEmpty()) UiText.no_active_objectives else UiText.no_matching_objectives, color = bloom.dim)
                }
            } else {
                LazyColumn(
                    contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 6.dp, bottom = 16.dp),
                    verticalArrangement = Arrangement.spacedBy(3.dp),
                ) {
                    itemsIndexed(activeObjectives, key = { _, it -> it.id }) { idx, obj ->
                        ObjectiveCard(
                            obj = obj,
                            shape = bloomSplicedShape(idx, activeObjectives.size, outer = 22.dp, inner = 5.dp),
                            onOpenWorkspace = onOpenWorkspace,
                            onOpenFile = onOpenFile,
                            imageLoader = imageLoader,
                        )
                    }
                }
            }
        } else {
            if (filteredModules.isEmpty()) {
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    Text(if (needle.isEmpty()) UiText.no_issue_modules else UiText.no_matching_issues, color = bloom.dim)
                }
            } else {
                LazyColumn(
                    contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 6.dp, bottom = 16.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    itemsIndexed(filteredModules, key = { _, it -> it.id }) { _, mod ->
                        IssueModuleCard(mod, onOpenFile, imageLoader)
                    }
                }
            }
        }
    }
}

@Composable
internal fun BloomSegmentTab(
    label: String,
    selected: Boolean,
    modifier: Modifier = Modifier,
    onClick: () -> Unit,
) {
    val bloom = LocalBloomColors.current
    Box(
        modifier = modifier.height(40.dp).clip(BloomShape(20.dp))
            .background(if (selected) bloom.accent else bloom.soft)
            .clickable(onClick = onClick).padding(horizontal = 9.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(label, fontSize = 13.sp, lineHeight = 17.sp,
            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
            color = if (selected) bloom.on else bloom.dim,
            maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

@Composable
private fun ObjectiveCard(
    obj: ObjectiveInfo,
    shape: androidx.compose.ui.graphics.Shape,
    onOpenWorkspace: (String) -> Unit,
    onOpenFile: (String) -> Unit,
    imageLoader: ImageLoader?,
) {
    val bloom = LocalBloomColors.current
    val semantic = LocalSemanticColors.current
    var expanded by remember(obj.id) { mutableStateOf(false) }
    val doneCount = obj.tasks.count { it.state == "done" }
    val (pBg, pFg) = when (obj.priority) {
        "high" -> bloom.mix(bloom.error, bloom.pane, 0.16f) to bloom.error
        "low" -> bloom.soft to bloom.dim
        else -> bloom.sel to bloom.selink
    }
    Surface(
        shape = shape,
        color = bloom.pane,
        modifier = Modifier.fillMaxWidth().clip(shape).clickable { expanded = !expanded },
    ) {
        Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Icon(Icons.Rounded.Flag, contentDescription = null, tint = bloom.accent, modifier = Modifier.size(18.dp))
                Text(
                    text = obj.title.ifBlank { obj.id },
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                    color = bloom.ink,
                    maxLines = if (expanded) 4 else 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                StatusPill(UiText.state(obj.priority), pBg, pFg)
            }
            if (obj.error != null) {
                Text(obj.error, style = MaterialTheme.typography.bodySmall, color = bloom.error)
                return@Column
            }
            if (obj.goal.isNotBlank()) {
                Text(
                    text = obj.goal,
                    style = MaterialTheme.typography.bodySmall,
                    color = bloom.dim,
                    maxLines = if (expanded) 12 else 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(
                    text = UiText.state(obj.status),
                    style = MaterialTheme.typography.labelSmall,
                    color = if (obj.status == "active") bloom.ok else bloom.dim,
                )
                if (obj.tasks.isNotEmpty()) {
                    Text(
                        text = UiText.tasks(doneCount, obj.tasks.size),
                        style = MaterialTheme.typography.labelSmall,
                        color = bloom.dim,
                    )
                }
                val openDecisions = obj.decisions.count { it.outcome.isNullOrBlank() }
                if (openDecisions > 0) {
                    StatusPill(UiText.pending(openDecisions), semantic.warningBg, semantic.warningAccent)
                }
                val chevronDeg by animateFloatAsState(
                    targetValue = if (expanded) 180f else 0f,
                    animationSpec = tween(240, easing = BloomEase),
                    label = "objChevron",
                )
                Spacer(Modifier.weight(1f))
                BloomArtIcon(
                    "expand_more",
                    size = 18.dp,
                    tint = bloom.dim,
                    modifier = Modifier.rotate(chevronDeg),
                )
            }
            if (obj.tasks.isNotEmpty()) {
                val frac = (doneCount.toFloat() / obj.tasks.size.toFloat()).coerceIn(0f, 1f)
                Box(
                    modifier = Modifier.fillMaxWidth().height(6.dp).clip(CircleShape).background(bloom.soft),
                ) {
                    Box(
                        modifier = Modifier
                            .fillMaxHeight()
                            .fillMaxWidth(frac)
                            .clip(CircleShape)
                            .background(if (frac >= 1f) bloom.ok else bloom.accent),
                    )
                }
            }
            AnimatedVisibility(visible = expanded) {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (obj.dependsOn.isNotEmpty()) {
                        Text(UiText.depends_on + obj.dependsOn.joinToString(), color = bloom.dim,
                            style = MaterialTheme.typography.bodySmall)
                    }
                    obj.reason?.takeIf { it.isNotBlank() }?.let {
                        MarkdownView(it, imageLoader = imageLoader, selectable = false, onOpenFile = onOpenFile)
                    }
                    obj.notes?.takeIf { it.isNotBlank() }?.let {
                        MarkdownView(it, imageLoader = imageLoader, selectable = false, onOpenFile = onOpenFile)
                    }
                    obj.context?.takeIf { it.isNotBlank() }?.let { ctx ->
                        Surface(shape = BloomShape(16.dp), color = bloom.soft) {
                            Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                obj.contextCommit?.let {
                                    Text(it, style = MaterialTheme.typography.labelSmall, fontFamily = FontFamily.Monospace, color = bloom.accent)
                                }
                                MarkdownView(ctx, imageLoader = imageLoader, selectable = false, onOpenFile = onOpenFile)
                            }
                        }
                    }
                    obj.tasks.forEach { task ->
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable(enabled = task.session != null) { task.session?.let(onOpenWorkspace) }
                                .padding(vertical = 3.dp),
                            verticalAlignment = Alignment.Top,
                        ) {
                            Icon(
                                when (task.state) {
                                    "done" -> Icons.Rounded.CheckCircle
                                    "doing" -> Icons.Rounded.Schedule
                                    else -> Icons.Rounded.RadioButtonUnchecked
                                },
                                contentDescription = null,
                                tint = when (task.state) {
                                    "done" -> bloom.ok
                                    "doing" -> bloom.accent
                                    else -> bloom.dim
                                },
                                modifier = Modifier.padding(top = 2.dp).size(15.dp),
                            )
                            Spacer(Modifier.width(8.dp))
                            MarkdownView(task.text, Modifier.weight(1f), imageLoader = imageLoader, selectable = false, onOpenFile = onOpenFile)
                        }
                    }
                    obj.decisions.forEach { d ->
                        Surface(
                            shape = BloomShape(14.dp),
                            color = if (d.outcome.isNullOrBlank()) semantic.warningBg else bloom.soft,
                        ) {
                            Row(Modifier.fillMaxWidth().padding(10.dp), verticalAlignment = Alignment.Top) {
                                Icon(Icons.AutoMirrored.Rounded.HelpOutline, contentDescription = null, modifier = Modifier.size(16.dp), tint = semantic.warningAccent)
                                Spacer(Modifier.width(8.dp))
                                Column {
                                    Text(d.question, style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.Medium, color = bloom.ink)
                                    d.outcome?.takeIf { it.isNotBlank() }?.let {
                                        Text(UiText.decision(it), style = MaterialTheme.typography.bodySmall, color = bloom.ok)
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

@Composable
private fun IssueModuleCard(mod: IssueModuleInfo, onOpenFile: (String) -> Unit, imageLoader: ImageLoader?) {
    val bloom = LocalBloomColors.current
    Surface(
        shape = BloomShape(24.dp),
        color = bloom.pane,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Icon(Icons.Rounded.BugReport, contentDescription = null, tint = bloom.accent, modifier = Modifier.size(18.dp))
                Text(mod.title.ifBlank { mod.id }, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold, color = bloom.ink)
            }
            if (mod.error != null) {
                Text(mod.error, style = MaterialTheme.typography.bodySmall, color = bloom.error)
                return@Column
            }
            mod.issues.forEach { IssueRow(it, onOpenFile, imageLoader) }
            mod.groups.forEach { g ->
                Text(g.title, style = MaterialTheme.typography.labelLarge, color = bloom.accent)
                g.issues.forEach { IssueRow(it, onOpenFile, imageLoader) }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun IssueRow(issue: IssueInfo, onOpenFile: (String) -> Unit, imageLoader: ImageLoader?) {
    val bloom = LocalBloomColors.current
    val semantic = LocalSemanticColors.current
    Surface(
        shape = BloomShape(14.dp),
        color = bloom.soft,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(Modifier.padding(11.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(issue.id, style = MaterialTheme.typography.labelSmall, fontFamily = FontFamily.Monospace, fontWeight = FontWeight.Bold, color = bloom.ink)
                val (bg, fg) = when (issue.state) {
                    "decision" -> semantic.warningBg to semantic.warningAccent
                    "accepted" -> bloom.pale to bloom.dim
                    else -> bloom.mix(bloom.error, bloom.pane, 0.16f) to bloom.error
                }
                StatusPill(UiText.state(issue.state), bg, fg)
                issue.evidence?.let {
                    StatusPill(it, bloom.sel, bloom.selink)
                }
            }
            if (issue.tags.isNotEmpty()) {
                Text(issue.tags.joinToString(" · "), color = bloom.dim, style = MaterialTheme.typography.labelSmall)
            }
            MarkdownView(issue.text, imageLoader = imageLoader, selectable = false, onOpenFile = onOpenFile)
        }
    }
}
