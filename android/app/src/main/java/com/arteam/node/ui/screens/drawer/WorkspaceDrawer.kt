package com.arteam.node.ui.screens.drawer

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Archive
import androidx.compose.material.icons.rounded.ChatBubbleOutline
import androidx.compose.material.icons.rounded.Computer
import androidx.compose.material.icons.rounded.CreateNewFolder
import androidx.compose.material.icons.rounded.DeleteSweep
import androidx.compose.material.icons.rounded.Download
import androidx.compose.material.icons.rounded.ExpandLess
import androidx.compose.material.icons.rounded.ExpandMore
import androidx.compose.material.icons.rounded.Folder
import androidx.compose.material.icons.rounded.Hub
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material.icons.rounded.SmartToy
import androidx.compose.material3.Badge
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalDrawerSheet
import androidx.compose.material3.NavigationDrawerItem
import androidx.compose.material3.NavigationDrawerItemDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.arteam.node.data.model.CenterUiState
import com.arteam.node.data.download.DownloadEntry
import com.arteam.node.data.model.ProjectInfo
import com.arteam.node.data.model.WorkspaceInfo
import com.arteam.node.ui.components.QuotaProgressBar
import com.arteam.node.ui.theme.LocalSemanticColors

@Composable
internal fun WorkspaceDrawerSheet(
    state: CenterUiState,
    activeWorkspaceId: String?,
    downloads: List<DownloadEntry>,
    onSelectWorkspace: (String) -> Unit,
    onNewChat: (String?) -> Unit,
    onNewProject: () -> Unit,
    onOpenSearch: () -> Unit,
    onOpenSurfaces: () -> Unit,
    onOpenDownloads: () -> Unit,
    onOpenSettings: () -> Unit,
    onOpenBoard: (String) -> Unit,
    onPurgeArchived: (String?) -> Unit,
) {
    val semantic = LocalSemanticColors.current
    val activeProjects = remember(state.projects) { state.projects.filter { !it.isArchived && !it.taskProject } }
    val activeWorkspaces = remember(state.workspaces) { state.workspaces.filter { !it.isArchived } }
    val archivedWorkspaces = remember(state.workspaces) { state.workspaces.filter { it.isArchived } }
    val independentChats = remember(activeWorkspaces) {
        activeWorkspaces
            .filter { it.projectLink == null }
            .sortedByDescending { it.sortTimestamp }
    }
    val expandedProjects = remember { mutableStateMapOf<String, Boolean>() }
    var showArchived by remember { mutableStateOf(false) }
    val activeDownloads = remember(downloads) { downloads.count { it.isActive } }

    ModalDrawerSheet(
        modifier = Modifier.fillMaxHeight(),
        drawerContainerColor = MaterialTheme.colorScheme.surfaceContainerLow,
    ) {
        // Brand & quick header
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = 20.dp, end = 12.dp, top = 16.dp, bottom = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(
                modifier = Modifier
                    .size(34.dp)
                    .clip(RoundedCornerShape(10.dp))
                    .background(MaterialTheme.colorScheme.primaryContainer),
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    Icons.Rounded.Hub,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.onPrimaryContainer,
                    modifier = Modifier.size(20.dp),
                )
            }
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f)) {
                Text(
                    text = "Arteam",
                    style = MaterialTheme.typography.titleLarge,
                    fontWeight = FontWeight.SemiBold,
                )
                Text(
                    text = if (state.connected) "已连接" else "正在重连…",
                    style = MaterialTheme.typography.labelSmall,
                    color = if (state.connected) semantic.success else MaterialTheme.colorScheme.error,
                )
            }
            IconButton(onClick = onOpenSearch) {
                Icon(Icons.Rounded.Search, contentDescription = "搜索消息")
            }
            FilledTonalIconButton(onClick = { onNewChat(null) }) {
                Icon(Icons.Rounded.Add, contentDescription = "新建对话")
            }
        }

        // Quick action pills
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 6.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            DrawerQuickChip(
                icon = Icons.Rounded.ChatBubbleOutline,
                label = "新对话",
                modifier = Modifier.weight(1f),
                onClick = { onNewChat(null) },
            )
            DrawerQuickChip(
                icon = Icons.Rounded.CreateNewFolder,
                label = "新项目",
                modifier = Modifier.weight(1f),
                onClick = onNewProject,
            )
        }

        LazyColumn(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth(),
        ) {
            // Independent conversations
            if (independentChats.isNotEmpty()) {
                item(key = "hdr_chats") {
                    DrawerSectionLabel("对话", count = independentChats.size)
                }
                items(independentChats, key = { "ws_${it.id}" }) { ws ->
                    WorkspaceNavRow(
                        ws = ws,
                        selected = ws.id == activeWorkspaceId,
                        indented = false,
                        onClick = { onSelectWorkspace(ws.id) },
                    )
                }
            }

            // Projects
            if (activeProjects.isNotEmpty()) {
                item(key = "hdr_projects") {
                    DrawerSectionLabel("项目", count = activeProjects.size)
                }
                activeProjects.forEach { project ->
                    val members = activeWorkspaces
                        .filter { it.projectLink?.projectId == project.id }
                        .sortedWith(
                            compareByDescending<WorkspaceInfo> { it.projectLink?.role == "lead" }
                                .thenByDescending { it.sortTimestamp },
                        )
                    val expanded = expandedProjects[project.id] ?: (members.any { it.id == activeWorkspaceId } || activeProjects.size <= 3)
                    item(key = "proj_${project.id}") {
                        ProjectGroupHeader(
                            project = project,
                            memberCount = members.size,
                            busy = members.any { it.isBusy },
                            expanded = expanded,
                            onToggle = { expandedProjects[project.id] = !expanded },
                            onBoard = { onOpenBoard(project.id) },
                            onNewTask = { onNewChat(project.id) },
                        )
                    }
                    if (expanded) {
                        items(members, key = { "pm_${project.id}_${it.id}" }) { ws ->
                            WorkspaceNavRow(
                                ws = ws,
                                selected = ws.id == activeWorkspaceId,
                                indented = true,
                                onClick = { onSelectWorkspace(ws.id) },
                            )
                        }
                    }
                }
            }

            if (independentChats.isEmpty() && activeProjects.isEmpty()) {
                item(key = "empty") {
                    Text(
                        text = if (state.initialized) "还没有会话，点击上方「新对话」或「新项目」开始。" else "正在同步工作区…",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(horizontal = 20.dp, vertical = 24.dp),
                    )
                }
            }

            // Archived section
            if (archivedWorkspaces.isNotEmpty()) {
                item(key = "archived_hdr") {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { showArchived = !showArchived }
                            .padding(start = 20.dp, end = 8.dp, top = 12.dp, bottom = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(
                            Icons.Rounded.Archive,
                            contentDescription = null,
                            modifier = Modifier.size(16.dp),
                            tint = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        Spacer(Modifier.width(8.dp))
                        Text(
                            text = "已归档 (${archivedWorkspaces.size})",
                            style = MaterialTheme.typography.labelLarge,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.weight(1f),
                        )
                        if (showArchived) {
                            TextButton(onClick = { onPurgeArchived(null) }) {
                                Icon(Icons.Rounded.DeleteSweep, contentDescription = null, modifier = Modifier.size(16.dp))
                                Spacer(Modifier.width(4.dp))
                                Text("清理", style = MaterialTheme.typography.labelMedium)
                            }
                        }
                        Icon(
                            if (showArchived) Icons.Rounded.ExpandLess else Icons.Rounded.ExpandMore,
                            contentDescription = null,
                            tint = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
                if (showArchived) {
                    items(archivedWorkspaces, key = { "arch_${it.id}" }) { ws ->
                        WorkspaceNavRow(
                            ws = ws,
                            selected = ws.id == activeWorkspaceId,
                            indented = false,
                            onClick = { onSelectWorkspace(ws.id) },
                        )
                    }
                }
            }
        }

        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.5f))

        // Quota snapshot if available
        val quota = state.systemStatus?.quota?.firstOrNull()
        if (quota != null) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 20.dp, vertical = 10.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        text = quota.label,
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.weight(1f),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    quota.fiveHour?.let {
                        Text(
                            text = "5h ${(it.utilization * 100).toInt()}%",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.primary,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }
                }
                quota.fiveHour?.let {
                    QuotaProgressBar(utilization = it.utilization.toFloat())
                }
            }
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.35f))
        }

        // Bottom tools row
        Column(modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp)) {
            val onlineHosts = state.hosts.count { it.connected }
            NavigationDrawerItem(
                icon = { Icon(Icons.Rounded.Computer, contentDescription = null) },
                label = { Text("设备与屏幕") },
                badge = {
                    if (state.hosts.isNotEmpty()) {
                        Text(
                            "$onlineHosts/${state.hosts.size} 在线",
                            style = MaterialTheme.typography.labelSmall,
                            color = if (onlineHosts > 0) semantic.success else MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                },
                selected = false,
                onClick = onOpenSurfaces,
                colors = NavigationDrawerItemDefaults.colors(unselectedContainerColor = MaterialTheme.colorScheme.surfaceContainerLow),
            )
            NavigationDrawerItem(
                icon = { Icon(Icons.Rounded.Download, contentDescription = null) },
                label = { Text("下载管理") },
                badge = {
                    if (activeDownloads > 0) {
                        Badge { Text(activeDownloads.toString()) }
                    } else if (downloads.isNotEmpty()) {
                        Text("${downloads.size}", style = MaterialTheme.typography.labelSmall)
                    }
                },
                selected = false,
                onClick = onOpenDownloads,
                colors = NavigationDrawerItemDefaults.colors(unselectedContainerColor = MaterialTheme.colorScheme.surfaceContainerLow),
            )
            NavigationDrawerItem(
                icon = { Icon(Icons.Rounded.Settings, contentDescription = null) },
                label = { Text("设置") },
                selected = false,
                onClick = onOpenSettings,
                colors = NavigationDrawerItemDefaults.colors(unselectedContainerColor = MaterialTheme.colorScheme.surfaceContainerLow),
            )
        }
    }
}

@Composable
private fun DrawerQuickChip(
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    label: String,
    modifier: Modifier = Modifier,
    onClick: () -> Unit,
) {
    Surface(
        modifier = modifier
            .clip(RoundedCornerShape(14.dp))
            .clickable(onClick = onClick),
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
        shape = RoundedCornerShape(14.dp),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.Center,
        ) {
            Icon(icon, contentDescription = null, modifier = Modifier.size(18.dp), tint = MaterialTheme.colorScheme.primary)
            Spacer(Modifier.width(6.dp))
            Text(label, style = MaterialTheme.typography.labelLarge, maxLines = 1)
        }
    }
}

@Composable
private fun DrawerSectionLabel(title: String, count: Int) {
    Text(
        text = "$title · $count",
        style = MaterialTheme.typography.labelMedium,
        color = MaterialTheme.colorScheme.primary,
        fontWeight = FontWeight.SemiBold,
        modifier = Modifier.padding(start = 24.dp, end = 20.dp, top = 12.dp, bottom = 4.dp),
    )
}

@Composable
private fun ProjectGroupHeader(
    project: ProjectInfo,
    memberCount: Int,
    busy: Boolean,
    expanded: Boolean,
    onToggle: () -> Unit,
    onBoard: () -> Unit,
    onNewTask: () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onToggle)
            .padding(start = 20.dp, end = 8.dp, top = 6.dp, bottom = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(
            Icons.Rounded.Folder,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.primary,
            modifier = Modifier.size(18.dp),
        )
        Spacer(Modifier.width(10.dp))
        Text(
            text = project.name,
            style = MaterialTheme.typography.titleSmall,
            fontWeight = FontWeight.SemiBold,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
        if (busy) {
            CircularProgressIndicator(modifier = Modifier.size(13.dp), strokeWidth = 1.8.dp)
            Spacer(Modifier.width(6.dp))
        } else {
            Text(
                text = memberCount.toString(),
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        TextButton(onClick = onBoard) {
            Text("看板", style = MaterialTheme.typography.labelSmall)
        }
        IconButton(onClick = onNewTask, modifier = Modifier.size(30.dp)) {
            Icon(Icons.Rounded.Add, contentDescription = "新建项目对话", modifier = Modifier.size(16.dp))
        }
        Icon(
            if (expanded) Icons.Rounded.ExpandLess else Icons.Rounded.ExpandMore,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.size(18.dp),
        )
    }
}

@Composable
private fun WorkspaceNavRow(
    ws: WorkspaceInfo,
    selected: Boolean,
    indented: Boolean,
    onClick: () -> Unit,
) {
    val lead = ws.projectLink?.role == "lead"
    NavigationDrawerItem(
        modifier = Modifier.padding(
            start = if (indented) 24.dp else 12.dp,
            end = 12.dp,
            top = 1.dp,
            bottom = 1.dp,
        ),
        icon = {
            if (ws.isBusy) {
                CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp)
            } else {
                Icon(
                    if (lead) Icons.Rounded.SmartToy else Icons.Rounded.ChatBubbleOutline,
                    contentDescription = null,
                    modifier = Modifier.size(18.dp),
                )
            }
        },
        label = {
            Text(
                text = ws.name,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                fontWeight = if (selected || ws.unread > 0) FontWeight.SemiBold else FontWeight.Normal,
            )
        },
        badge = {
            when {
                ws.awaitsUser -> Box(
                    Modifier
                        .size(8.dp)
                        .clip(CircleShape)
                        .background(LocalSemanticColors.current.warningAccent),
                )
                ws.unread > 0 -> Badge { Text(ws.unread.coerceAtMost(99).toString()) }
            }
        },
        selected = selected,
        onClick = onClick,
    )
}
