package com.arteam.node.ui.screens.board

import androidx.compose.animation.AnimatedVisibility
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
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.HelpOutline
import androidx.compose.material.icons.rounded.BugReport
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.ExpandMore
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
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.arteam.node.data.model.IssueInfo
import com.arteam.node.data.model.IssueModuleInfo
import com.arteam.node.data.model.ObjectiveInfo
import com.arteam.node.data.model.ProjectInfo
import com.arteam.node.ui.components.MarkdownView
import com.arteam.node.ui.theme.LocalBloomColors
import com.arteam.node.ui.theme.LocalSemanticColors
import com.arteam.node.ui.theme.StatusPill
import com.arteam.node.ui.theme.bloomSplicedShape

@Composable
internal fun BoardScreen(
    project: ProjectInfo,
    issueModules: List<IssueModuleInfo>,
    onBack: () -> Unit,
    onOpenWorkspace: (String) -> Unit,
) {
    val bloom = LocalBloomColors.current
    var tab by remember { mutableIntStateOf(0) }
    val activeObjectives = remember(project.objectives) { project.objectives.filter { !it.archived } }
    val openIssueCount = remember(issueModules) {
        issueModules.sumOf { mod ->
            mod.issues.count { it.state == "open" || it.state == "decision" } +
                mod.groups.sumOf { g -> g.issues.count { it.state == "open" || it.state == "decision" } }
        }
    }

    Column(
        modifier = Modifier.fillMaxSize().background(bloom.bg).navigationBarsPadding(),
    ) {
        // Bloom Panel Header (`panels.css`: 44dp circular back button + bold title)
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Surface(onClick = onBack, shape = CircleShape, color = bloom.pane, modifier = Modifier.size(44.dp)) {
                Box(contentAlignment = Alignment.Center) {
                    Icon(Icons.AutoMirrored.Rounded.ArrowBack, contentDescription = "返回", tint = bloom.ink, modifier = Modifier.size(20.dp))
                }
            }
            Column(Modifier.weight(1f)) {
                Text(project.name, fontSize = 19.sp, fontWeight = FontWeight.SemiBold, color = bloom.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text("项目看板", fontSize = 12.sp, color = bloom.dim)
            }
        }

        // Bloom Pill Tab Switcher (`--soft` track, `--accent` active pill)
        Surface(
            shape = CircleShape,
            color = bloom.soft,
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp),
        ) {
            Row(modifier = Modifier.padding(4.dp), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                BloomSegmentTab("目标 (${activeObjectives.size})", tab == 0, Modifier.weight(1f)) { tab = 0 }
                BloomSegmentTab("问题 ($openIssueCount)", tab == 1, Modifier.weight(1f)) { tab = 1 }
            }
        }

        if (tab == 0) {
            if (activeObjectives.isEmpty()) {
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    Text("暂无活跃目标", color = bloom.dim)
                }
            } else {
                LazyColumn(
                    contentPadding = PaddingValues(16.dp),
                    verticalArrangement = Arrangement.spacedBy(3.dp),
                ) {
                    itemsIndexed(activeObjectives, key = { _, it -> it.id }) { idx, obj ->
                        ObjectiveCard(
                            obj = obj,
                            shape = bloomSplicedShape(idx, activeObjectives.size, outer = 22.dp, inner = 5.dp),
                            onOpenWorkspace = onOpenWorkspace,
                        )
                    }
                }
            }
        } else {
            if (issueModules.isEmpty()) {
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    Text("暂无问题模块", color = bloom.dim)
                }
            } else {
                LazyColumn(
                    contentPadding = PaddingValues(16.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    itemsIndexed(issueModules, key = { _, it -> it.id }) { _, mod ->
                        IssueModuleCard(mod)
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
    Surface(
        onClick = onClick,
        shape = CircleShape,
        color = if (selected) bloom.accent else bloom.soft,
        modifier = modifier,
    ) {
        Box(modifier = Modifier.padding(vertical = 9.dp), contentAlignment = Alignment.Center) {
            Text(
                text = label,
                style = MaterialTheme.typography.labelLarge,
                fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
                color = if (selected) bloom.on else bloom.dim,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

@Composable
private fun ObjectiveCard(
    obj: ObjectiveInfo,
    shape: RoundedCornerShape,
    onOpenWorkspace: (String) -> Unit,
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
                StatusPill(obj.priority, pBg, pFg)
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
                    text = obj.status,
                    style = MaterialTheme.typography.labelSmall,
                    color = if (obj.status == "active") bloom.ok else bloom.dim,
                )
                if (obj.tasks.isNotEmpty()) {
                    Text(
                        text = "任务 $doneCount/${obj.tasks.size}",
                        style = MaterialTheme.typography.labelSmall,
                        color = bloom.dim,
                    )
                }
                val openDecisions = obj.decisions.count { it.outcome.isNullOrBlank() }
                if (openDecisions > 0) {
                    StatusPill("$openDecisions 待决定", semantic.warningBg, semantic.warningAccent)
                }
                Spacer(Modifier.weight(1f))
                Icon(
                    Icons.Rounded.ExpandMore,
                    contentDescription = null,
                    modifier = Modifier.size(18.dp).rotate(if (expanded) 180f else 0f),
                    tint = bloom.dim,
                )
            }
            AnimatedVisibility(visible = expanded) {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    obj.context?.takeIf { it.isNotBlank() }?.let { ctx ->
                        Surface(shape = RoundedCornerShape(16.dp), color = bloom.soft) {
                            Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                obj.contextCommit?.let {
                                    Text(it, style = MaterialTheme.typography.labelSmall, fontFamily = FontFamily.Monospace, color = bloom.accent)
                                }
                                MarkdownView(ctx, selectable = false)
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
                            Text(task.text, style = MaterialTheme.typography.bodySmall, color = bloom.ink, modifier = Modifier.weight(1f))
                        }
                    }
                    obj.decisions.forEach { d ->
                        Surface(
                            shape = RoundedCornerShape(14.dp),
                            color = if (d.outcome.isNullOrBlank()) semantic.warningBg else bloom.soft,
                        ) {
                            Row(Modifier.fillMaxWidth().padding(10.dp), verticalAlignment = Alignment.Top) {
                                Icon(Icons.AutoMirrored.Rounded.HelpOutline, contentDescription = null, modifier = Modifier.size(16.dp), tint = semantic.warningAccent)
                                Spacer(Modifier.width(8.dp))
                                Column {
                                    Text(d.question, style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.Medium, color = bloom.ink)
                                    d.outcome?.takeIf { it.isNotBlank() }?.let {
                                        Text("结论：$it", style = MaterialTheme.typography.bodySmall, color = bloom.ok)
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
private fun IssueModuleCard(mod: IssueModuleInfo) {
    val bloom = LocalBloomColors.current
    Surface(
        shape = RoundedCornerShape(24.dp),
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
            mod.issues.forEach { IssueRow(it) }
            mod.groups.forEach { g ->
                Text(g.title, style = MaterialTheme.typography.labelLarge, color = bloom.accent)
                g.issues.forEach { IssueRow(it) }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun IssueRow(issue: IssueInfo) {
    val bloom = LocalBloomColors.current
    val semantic = LocalSemanticColors.current
    Surface(
        shape = RoundedCornerShape(14.dp),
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
                StatusPill(issue.state, bg, fg)
                issue.evidence?.let {
                    StatusPill(it, bloom.sel, bloom.selink)
                }
            }
            Text(issue.text, style = MaterialTheme.typography.bodySmall, color = bloom.ink)
        }
    }
}
