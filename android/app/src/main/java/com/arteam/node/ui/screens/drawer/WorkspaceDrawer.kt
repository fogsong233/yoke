package com.arteam.node.ui.screens.drawer

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Archive
import androidx.compose.material.icons.rounded.ChatBubbleOutline
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.CreateNewFolder
import androidx.compose.material.icons.rounded.Dashboard
import androidx.compose.material.icons.rounded.DeleteSweep
import androidx.compose.material.icons.rounded.Devices
import androidx.compose.material.icons.rounded.ExpandMore
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalDrawerSheet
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
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.arteam.node.data.download.DownloadEntry
import com.arteam.node.data.model.CenterUiState
import com.arteam.node.data.model.ProjectInfo
import com.arteam.node.data.model.RunState
import com.arteam.node.data.model.WorkspaceInfo
import com.arteam.node.ui.components.BloomActivityGlyph
import com.arteam.node.ui.components.BloomMarkIcon
import com.arteam.node.ui.components.QuotaProgressBar
import com.arteam.node.ui.components.classifyActivityPhase
import com.arteam.node.ui.theme.BloomEase
import com.arteam.node.ui.theme.LocalBloomColors
import com.arteam.node.ui.theme.bloomPressScale

/**
 * Exact Web Bloom Drawer (`webview/src/themes/bloom/drawer.css`):
 * - `28dp` right-rounded `--bg` sheet (no harsh divider lines)
 * - Rotating clover brand mark + Arteam title + circular Devices & Settings buttons (NO Downloads row!)
 * - `46dp` `--pane` pill search bar + `46dp` `17dp`-radius `--accent` `+` create button
 * - `22dp` pill conversation rows with `BloomActivityGlyph`
 * - Expandable `.drawer-group` project cards (`28dp` -> `34dp` outer, `5dp` inset, `20/4/29dp` spliced child rows!)
 */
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
    val bloom = LocalBloomColors.current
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
    var showCreateMenu by remember { mutableStateOf(false) }
    val activeDownloads = remember(downloads) { downloads.count { it.isActive } }
    val onlineHosts = remember(state.hosts) { state.hosts.count { it.connected } }

    ModalDrawerSheet(
        modifier = Modifier.fillMaxHeight().widthIn(max = 360.dp),
        drawerContainerColor = bloom.bg,
        drawerContentColor = bloom.ink,
        drawerShape = RoundedCornerShape(topEnd = 28.dp, bottomEnd = 28.dp),
    ) {
        Column(modifier = Modifier.fillMaxHeight().statusBarsPadding()) {
            // 1. Bloom Drawer Header (rotating clover mark + title + Devices + Settings)
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(start = 18.dp, end = 12.dp, top = 12.dp, bottom = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                val markInteraction = remember { MutableInteractionSource() }
                val markPressed by markInteraction.collectIsPressedAsState()
                val markRotate by animateFloatAsState(
                    targetValue = if (markPressed) 32f else 0f,
                    animationSpec = tween(260, easing = BloomEase),
                    label = "clover_rot",
                )
                Box(
                    modifier = Modifier
                        .size(36.dp)
                        .clip(CircleShape)
                        .clickable(interactionSource = markInteraction, indication = null) { showCreateMenu = false },
                    contentAlignment = Alignment.Center,
                ) {
                    BloomMarkIcon(
                        size = 32.dp,
                        tint = bloom.accent,
                        modifier = Modifier.rotate(markRotate),
                    )
                }
                Column(Modifier.weight(1f)) {
                    Text(
                        text = "Arteam",
                        fontSize = 20.sp,
                        fontWeight = FontWeight.SemiBold,
                        letterSpacing = (-0.4).sp,
                        color = bloom.ink,
                    )
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                        Box(
                            modifier = Modifier
                                .size(7.dp)
                                .clip(CircleShape)
                                .background(if (state.connected) bloom.ok else bloom.error),
                        )
                        Text(
                            text = if (state.connected) {
                                if (state.hosts.isNotEmpty()) "$onlineHosts/${state.hosts.size} 设备在线" else "已连接"
                            } else "重连中…",
                            fontSize = 11.5.sp,
                            color = bloom.dim,
                        )
                    }
                }
                // Devices / Live Screens ghost button
                val devInteraction = remember { MutableInteractionSource() }
                Surface(
                    onClick = onOpenSurfaces,
                    interactionSource = devInteraction,
                    shape = CircleShape,
                    color = bloom.soft,
                    modifier = Modifier.size(40.dp).bloomPressScale(devInteraction, 0.90f),
                ) {
                    Box(contentAlignment = Alignment.Center) {
                        Icon(Icons.Rounded.Devices, contentDescription = "设备与屏幕", tint = bloom.ink, modifier = Modifier.size(20.dp))
                    }
                }
                // Unified Native Settings button (also hosts Downloads inside Settings!)
                val setInteraction = remember { MutableInteractionSource() }
                Box {
                    Surface(
                        onClick = onOpenSettings,
                        interactionSource = setInteraction,
                        shape = CircleShape,
                        color = bloom.soft,
                        modifier = Modifier.size(40.dp).bloomPressScale(setInteraction, 0.90f),
                    ) {
                        Box(contentAlignment = Alignment.Center) {
                            Icon(Icons.Rounded.Settings, contentDescription = "设置与下载", tint = bloom.ink, modifier = Modifier.size(20.dp))
                        }
                    }
                    if (activeDownloads > 0) {
                        Box(
                            modifier = Modifier
                                .align(Alignment.TopEnd)
                                .size(10.dp)
                                .clip(CircleShape)
                                .background(bloom.accent),
                        )
                    }
                }
            }

            // 2. Bloom Search Bar (`46dp` `32dp`-radius `--pane`) + Create Button (`46dp` `17dp`-radius `--accent`)
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 14.dp, vertical = 6.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                val searchInteraction = remember { MutableInteractionSource() }
                Surface(
                    onClick = onOpenSearch,
                    interactionSource = searchInteraction,
                    shape = RoundedCornerShape(32.dp),
                    color = bloom.pane,
                    modifier = Modifier
                        .weight(1f)
                        .height(46.dp)
                        .bloomPressScale(searchInteraction, 0.97f),
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 15.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Icon(Icons.Rounded.Search, contentDescription = null, tint = bloom.dim, modifier = Modifier.size(19.dp))
                        Text("搜索消息…", style = MaterialTheme.typography.bodyMedium, color = bloom.mute)
                    }
                }

                val createInteraction = remember { MutableInteractionSource() }
                val plusRotate by animateFloatAsState(
                    targetValue = if (showCreateMenu) 45f else 0f,
                    animationSpec = tween(260, easing = BloomEase),
                    label = "create_rot",
                )
                Surface(
                    onClick = { showCreateMenu = !showCreateMenu },
                    interactionSource = createInteraction,
                    shape = RoundedCornerShape(17.dp),
                    color = bloom.accent,
                    contentColor = bloom.on,
                    modifier = Modifier
                        .size(46.dp)
                        .bloomPressScale(createInteraction, 0.90f),
                ) {
                    Box(contentAlignment = Alignment.Center) {
                        Icon(
                            Icons.Rounded.Add,
                            contentDescription = "新建",
                            tint = bloom.on,
                            modifier = Modifier.size(23.dp).rotate(plusRotate),
                        )
                    }
                }
            }

            // Expandable Bloom two-card Start chooser (exact `start.css` spliced radii)
            AnimatedVisibility(
                visible = showCreateMenu,
                enter = expandVertically(tween(260, easing = BloomEase)) + fadeIn(tween(180)),
                exit = shrinkVertically(tween(180)) + fadeOut(tween(120)),
            ) {
                Column(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 4.dp),
                    verticalArrangement = Arrangement.spacedBy(3.dp),
                ) {
                    DrawerStartOption(
                        shape = RoundedCornerShape(topStart = 22.dp, topEnd = 22.dp, bottomStart = 6.dp, bottomEnd = 6.dp),
                        icon = Icons.Rounded.ChatBubbleOutline,
                        title = "新建独立对话",
                        subtitle = "任意在线设备快速开聊",
                        onClick = { showCreateMenu = false; onNewChat(null) },
                    )
                    DrawerStartOption(
                        shape = RoundedCornerShape(topStart = 6.dp, topEnd = 6.dp, bottomStart = 22.dp, bottomEnd = 22.dp),
                        icon = Icons.Rounded.CreateNewFolder,
                        title = "新建项目",
                        subtitle = "目录、看板与多会话协作",
                        onClick = { showCreateMenu = false; onNewProject() },
                    )
                }
            }

            // 3. Scrollable conversations & Bloom `.drawer-group` projects
            LazyColumn(
                modifier = Modifier.weight(1f).fillMaxWidth(),
                contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                if (independentChats.isNotEmpty()) {
                    item(key = "hdr_chats") {
                        DrawerSectionLabel("对话", count = independentChats.size)
                    }
                    items(independentChats, key = { "ws_${it.id}" }) { ws ->
                        BloomConversationPill(
                            ws = ws,
                            selected = ws.id == activeWorkspaceId,
                            onClick = { onSelectWorkspace(ws.id) },
                        )
                    }
                }

                if (activeProjects.isNotEmpty()) {
                    item(key = "hdr_projects") {
                        DrawerSectionLabel("项目", count = activeProjects.size)
                    }
                    items(activeProjects, key = { "proj_${it.id}" }) { project ->
                        val members = activeWorkspaces
                            .filter { it.projectLink?.projectId == project.id }
                            .sortedWith(
                                compareByDescending<WorkspaceInfo> { it.projectLink?.role == "lead" }
                                    .thenByDescending { it.sortTimestamp },
                            )
                        val expanded = expandedProjects[project.id]
                            ?: (members.any { it.id == activeWorkspaceId } || activeProjects.size <= 3)
                        BloomProjectGroupCard(
                            project = project,
                            members = members,
                            activeWorkspaceId = activeWorkspaceId,
                            expanded = expanded,
                            onToggle = { expandedProjects[project.id] = !expanded },
                            onSelectWorkspace = onSelectWorkspace,
                            onOpenBoard = { onOpenBoard(project.id) },
                            onNewTask = { onNewChat(project.id) },
                        )
                    }
                }

                if (independentChats.isEmpty() && activeProjects.isEmpty()) {
                    item(key = "empty") {
                        Text(
                            text = if (state.initialized) "还没有会话，点击上方 + 按钮开始。" else "正在同步工作区…",
                            style = MaterialTheme.typography.bodyMedium,
                            color = bloom.dim,
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 24.dp),
                        )
                    }
                }

                if (archivedWorkspaces.isNotEmpty()) {
                    item(key = "archived_hdr") {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(18.dp))
                                .clickable { showArchived = !showArchived }
                                .padding(horizontal = 12.dp, vertical = 8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Icon(Icons.Rounded.Archive, contentDescription = null, modifier = Modifier.size(16.dp), tint = bloom.dim)
                            Spacer(Modifier.width(8.dp))
                            Text(
                                text = "已归档 (${archivedWorkspaces.size})",
                                style = MaterialTheme.typography.labelLarge,
                                color = bloom.dim,
                                modifier = Modifier.weight(1f),
                            )
                            if (showArchived) {
                                TextButton(onClick = { onPurgeArchived(null) }, contentPadding = PaddingValues(horizontal = 8.dp)) {
                                    Icon(Icons.Rounded.DeleteSweep, contentDescription = null, tint = bloom.error, modifier = Modifier.size(16.dp))
                                    Spacer(Modifier.width(4.dp))
                                    Text("清理", style = MaterialTheme.typography.labelSmall, color = bloom.error)
                                }
                            }
                            Icon(
                                Icons.Rounded.ExpandMore,
                                contentDescription = null,
                                tint = bloom.dim,
                                modifier = Modifier.size(18.dp).rotate(if (showArchived) 180f else 0f),
                            )
                        }
                    }
                    if (showArchived) {
                        items(archivedWorkspaces, key = { "arch_${it.id}" }) { ws ->
                            BloomConversationPill(
                                ws = ws,
                                selected = ws.id == activeWorkspaceId,
                                onClick = { onSelectWorkspace(ws.id) },
                            )
                        }
                    }
                }
            }

            // 4. Compact Bloom Quota Card (only when available)
            val quota = state.systemStatus?.quota?.firstOrNull()
            if (quota != null) {
                Surface(
                    shape = RoundedCornerShape(22.dp),
                    color = bloom.pane,
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 12.dp, vertical = 10.dp),
                ) {
                    Column(
                        modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
                        verticalArrangement = Arrangement.spacedBy(5.dp),
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(
                                text = quota.label,
                                style = MaterialTheme.typography.labelMedium,
                                color = bloom.dim,
                                modifier = Modifier.weight(1f),
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            quota.fiveHour?.let {
                                Text(
                                    text = "5h ${(it.utilization * 100).toInt()}%",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = bloom.accent,
                                    fontWeight = FontWeight.SemiBold,
                                )
                            }
                        }
                        quota.fiveHour?.let {
                            QuotaProgressBar(utilization = it.utilization.toFloat())
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun DrawerStartOption(
    shape: RoundedCornerShape,
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    title: String,
    subtitle: String,
    onClick: () -> Unit,
) {
    val bloom = LocalBloomColors.current
    val interaction = remember { MutableInteractionSource() }
    Surface(
        onClick = onClick,
        interactionSource = interaction,
        shape = shape,
        color = bloom.pane,
        modifier = Modifier.fillMaxWidth().bloomPressScale(interaction, 0.96f),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 14.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Box(
                modifier = Modifier.size(38.dp).clip(CircleShape).background(bloom.sel),
                contentAlignment = Alignment.Center,
            ) {
                Icon(icon, contentDescription = null, tint = bloom.selink, modifier = Modifier.size(19.dp))
            }
            Column(Modifier.weight(1f)) {
                Text(title, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold, color = bloom.ink)
                Text(subtitle, style = MaterialTheme.typography.labelSmall, color = bloom.dim)
            }
        }
    }
}

@Composable
private fun DrawerSectionLabel(title: String, count: Int) {
    val bloom = LocalBloomColors.current
    Text(
        text = "$title · $count",
        style = MaterialTheme.typography.labelMedium,
        fontWeight = FontWeight.SemiBold,
        color = bloom.accent,
        modifier = Modifier.padding(start = 10.dp, top = 8.dp, bottom = 2.dp),
    )
}

/**
 * Exact Bloom `22dp` conversation pill row (`minHeight = 52dp`), active in `--sel`/`--selink`,
 * live `BloomActivityGlyph` when busy, unread badge & `awaitsUser` dot.
 */
@Composable
private fun BloomConversationPill(
    ws: WorkspaceInfo,
    selected: Boolean,
    onClick: () -> Unit,
) {
    val bloom = LocalBloomColors.current
    val interaction = remember { MutableInteractionSource() }
    val activeAgent = remember(ws.agents) {
        ws.agents.firstOrNull { it.state == RunState.WORKING || it.state == RunState.WAITING }
    }
    Surface(
        onClick = onClick,
        interactionSource = interaction,
        shape = RoundedCornerShape(22.dp),
        color = if (selected) bloom.sel else Color.Transparent,
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 50.dp)
            .bloomPressScale(interaction, 0.97f),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                Text(
                    text = ws.name,
                    style = MaterialTheme.typography.bodyMedium,
                    fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
                    color = if (selected) bloom.selink else bloom.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                val sub = buildList {
                    ws.git?.branch?.let { add("⎇ $it") }
                    ws.defaultAgent?.model?.substringAfterLast('/')?.takeIf { it.isNotBlank() }?.let(::add)
                }.joinToString(" · ")
                if (sub.isNotEmpty()) {
                    Text(
                        text = sub,
                        fontSize = 11.sp,
                        color = if (selected) bloom.selink.copy(alpha = 0.72f) else bloom.dim,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
            if (activeAgent != null) {
                BloomActivityGlyph(
                    phase = classifyActivityPhase(activeAgent),
                    size = 19.dp,
                    tint = if (selected) bloom.selink else bloom.accent,
                )
            } else if (ws.awaitsUser) {
                Box(
                    modifier = Modifier.size(9.dp).clip(CircleShape).background(bloom.warning),
                )
            }
            if (ws.unread > 0) {
                Surface(shape = CircleShape, color = bloom.accent) {
                    Text(
                        text = if (ws.unread > 99) "99+" else "${ws.unread}",
                        fontSize = 10.5.sp,
                        fontWeight = FontWeight.Bold,
                        color = bloom.on,
                        modifier = Modifier.padding(horizontal = 7.dp, vertical = 2.dp),
                    )
                }
            }
        }
    }
}

/**
 * Exact Bloom `.drawer-group` expandable project container (`drawer.css`):
 * - Collapsed: `28dp` container (`accent 6% over bg`)
 * - Expanded: `34dp` outer container (`accent 12% over bg`, `5dp` inset) wrapping spliced child rows
 *   (`20dp` top corners, `4dp` middle, `29dp` bottom corners, `3dp` gap!, `accent 4% over pane`, active `--sel`)!
 */
@Composable
private fun BloomProjectGroupCard(
    project: ProjectInfo,
    members: List<WorkspaceInfo>,
    activeWorkspaceId: String?,
    expanded: Boolean,
    onToggle: () -> Unit,
    onSelectWorkspace: (String) -> Unit,
    onOpenBoard: () -> Unit,
    onNewTask: () -> Unit,
) {
    val bloom = LocalBloomColors.current
    val outerRadius by animateDpAsState(
        targetValue = if (expanded && members.isNotEmpty()) 34.dp else 28.dp,
        animationSpec = tween(260, easing = BloomEase),
        label = "proj_outer_r",
    )
    val chevronRot by animateFloatAsState(
        targetValue = if (expanded) 90f else 0f,
        animationSpec = tween(260, easing = BloomEase),
        label = "proj_chev",
    )
    val busyAgent = remember(members) {
        members.firstNotNullOfOrNull { ws ->
            ws.agents.firstOrNull { it.state == RunState.WORKING || it.state == RunState.WAITING }
        }
    }
    val containerColor = bloom.mix(bloom.accent, bloom.bg, if (expanded) 0.12f else 0.06f)

    Surface(
        shape = RoundedCornerShape(outerRadius),
        color = containerColor,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(modifier = Modifier.padding(5.dp)) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(24.dp))
                    .clickable(onClick = onToggle)
                    .padding(start = 10.dp, end = 4.dp, top = 8.dp, bottom = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Icon(
                    Icons.Rounded.ChevronRight,
                    contentDescription = null,
                    tint = bloom.dim,
                    modifier = Modifier.size(18.dp).rotate(chevronRot),
                )
                Column(Modifier.weight(1f)) {
                    Text(
                        text = project.name,
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.SemiBold,
                        color = bloom.ink,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Text(
                        text = "${members.size} 个会话",
                        fontSize = 11.sp,
                        color = bloom.dim,
                    )
                }
                if (busyAgent != null && !expanded) {
                    BloomActivityGlyph(phase = classifyActivityPhase(busyAgent), size = 18.dp, tint = bloom.accent)
                }
                IconButton(onClick = onOpenBoard, modifier = Modifier.size(32.dp)) {
                    Icon(Icons.Rounded.Dashboard, contentDescription = "项目看板", tint = bloom.dim, modifier = Modifier.size(17.dp))
                }
                IconButton(onClick = onNewTask, modifier = Modifier.size(32.dp)) {
                    Icon(Icons.Rounded.Add, contentDescription = "新建项目会话", tint = bloom.accent, modifier = Modifier.size(19.dp))
                }
            }

            AnimatedVisibility(
                visible = expanded && members.isNotEmpty(),
                enter = expandVertically(tween(260, easing = BloomEase)) + fadeIn(tween(180)),
                exit = shrinkVertically(tween(180)) + fadeOut(tween(120)),
            ) {
                Column(
                    modifier = Modifier.padding(top = 3.dp),
                    verticalArrangement = Arrangement.spacedBy(3.dp),
                ) {
                    members.forEachIndexed { idx, ws ->
                        val selected = ws.id == activeWorkspaceId
                        val rowShape = when {
                            members.size == 1 -> RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp, bottomStart = 29.dp, bottomEnd = 29.dp)
                            idx == 0 -> RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp, bottomStart = 4.dp, bottomEnd = 4.dp)
                            idx == members.lastIndex -> RoundedCornerShape(topStart = 4.dp, topEnd = 4.dp, bottomStart = 29.dp, bottomEnd = 29.dp)
                            else -> RoundedCornerShape(4.dp)
                        }
                        val activeAgent = ws.agents.firstOrNull { it.state == RunState.WORKING || it.state == RunState.WAITING }
                        val rowInteraction = remember { MutableInteractionSource() }
                        Surface(
                            onClick = { onSelectWorkspace(ws.id) },
                            interactionSource = rowInteraction,
                            shape = rowShape,
                            color = if (selected) bloom.sel else bloom.mix(bloom.accent, bloom.pane, 0.04f),
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = 46.dp)
                                .bloomPressScale(rowInteraction, 0.97f),
                        ) {
                            Row(
                                modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Text(
                                    text = if (ws.projectLink?.role == "lead") "★ ${ws.name}" else ws.name,
                                    style = MaterialTheme.typography.bodyMedium,
                                    fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                                    color = if (selected) bloom.selink else bloom.ink,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f),
                                )
                                if (activeAgent != null) {
                                    BloomActivityGlyph(
                                        phase = classifyActivityPhase(activeAgent),
                                        size = 18.dp,
                                        tint = if (selected) bloom.selink else bloom.accent,
                                    )
                                } else if (ws.awaitsUser) {
                                    Box(Modifier.size(8.dp).clip(CircleShape).background(bloom.warning))
                                }
                                if (ws.unread > 0) {
                                    Surface(shape = CircleShape, color = bloom.accent) {
                                        Text(
                                            text = "${ws.unread}",
                                            fontSize = 10.sp,
                                            fontWeight = FontWeight.Bold,
                                            color = bloom.on,
                                            modifier = Modifier.padding(horizontal = 6.dp, vertical = 1.dp),
                                        )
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
