package fogsong.yoke.ui.screens.surface

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.DesktopWindows
import androidx.compose.material.icons.rounded.Fullscreen
import androidx.compose.material.icons.rounded.GridView
import androidx.compose.material.icons.rounded.Keyboard
import androidx.compose.material.icons.rounded.Mouse
import androidx.compose.material.icons.rounded.PanToolAlt
import androidx.compose.material.icons.rounded.PersonOutline
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.ScreenRotation
import androidx.compose.material.icons.rounded.Tune
import androidx.compose.material.icons.rounded.Visibility
import androidx.compose.material.icons.rounded.ZoomOutMap
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import fogsong.yoke.core.UiText
import fogsong.yoke.data.model.CenterUiState
import fogsong.yoke.data.model.RemoteSurfaceInfo
import fogsong.yoke.data.model.SurfaceGrant
import fogsong.yoke.data.model.surfaceGrants
import fogsong.yoke.logic.CenterClient
import fogsong.yoke.surface.PhoneApproval
import fogsong.yoke.surface.SurfaceQuality

internal val LANDSCAPE_RIGHT_RAIL_WIDTH = 56.dp

private val HudGlass = Color(0xBD151820)
private val DrawerSurface = Color(0xF01A1D24)
private val TileBg = Color(0xFF252933)
private val AccentBlue = Color(0xFF2563EB)
private val ControlGreen = Color(0xFF22C55E)
private val AiAmber = Color(0xFFF59E0B)

/**
 * Landscape immersive right-side fixed dock rail matching the reference video (`00:00–01:17`):
 * - Desktop: `操作`, `键盘`, `显示桌面` (Win+D), `所有窗口` (Win+Tab)
 * - Browser/Phone: `操作`, `键盘`, `返回`, `退出`
 * Control state is shown subtly via a live status dot on `操作` and toggled inside the `操作` drawer
 * (no jarring bright Take-Control button on screen). Auto-hides while soft keyboard/IME is open.
 */
@Composable
internal fun RemoteRightRail(
    surface: RemoteSurfaceInfo,
    hasControl: Boolean,
    keyboardOpen: Boolean,
    drawerOpen: Boolean,
    onToggleDrawer: () -> Unit,
    onToggleKeyboard: () -> Unit,
    onShowDesktop: () -> Unit,
    onShowAllWindows: () -> Unit,
    onNavBack: () -> Unit,
    onExitFullscreen: (() -> Unit)?,
    modifier: Modifier = Modifier,
) {
    val aiActive = surface.controlMode == "ai"
    val statusColor = when {
        hasControl -> ControlGreen
        aiActive -> AiAmber
        else -> Color.White.copy(alpha = 0.35f)
    }
    Column(
        modifier = modifier
            .windowInsetsPadding(WindowInsets.displayCutout.only(WindowInsetsSides.End))
            .width(LANDSCAPE_RIGHT_RAIL_WIDTH)
            .fillMaxHeight()
            .background(Color.Black)
            .padding(vertical = 8.dp),
        verticalArrangement = Arrangement.SpaceEvenly,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        RailActionItem(
            icon = Icons.Rounded.Tune,
            label = UiText.remote_actions,
            active = drawerOpen,
            badgeColor = statusColor,
            onClick = onToggleDrawer,
        )
        RailActionItem(
            icon = Icons.Rounded.Keyboard,
            label = UiText.remote_keyboard,
            active = keyboardOpen,
            enabled = hasControl,
            onClick = onToggleKeyboard,
        )
        if (surface.kind == "desktop") {
            RailActionItem(
                icon = Icons.Rounded.DesktopWindows,
                label = UiText.remote_show_desktop,
                active = false,
                enabled = hasControl,
                onClick = onShowDesktop,
            )
            RailActionItem(
                icon = Icons.Rounded.GridView,
                label = UiText.remote_all_windows,
                active = false,
                enabled = hasControl,
                onClick = onShowAllWindows,
            )
        } else {
            RailActionItem(
                icon = Icons.AutoMirrored.Rounded.ArrowBack,
                label = UiText.back,
                active = false,
                enabled = hasControl,
                onClick = onNavBack,
            )
            if (onExitFullscreen != null) {
                RailActionItem(
                    icon = Icons.Rounded.Close,
                    label = UiText.remote_exit_control,
                    active = false,
                    onClick = onExitFullscreen,
                )
            }
        }
    }
}

@Composable
private fun RailActionItem(
    icon: ImageVector,
    label: String,
    active: Boolean,
    enabled: Boolean = true,
    badgeColor: Color? = null,
    onClick: () -> Unit,
) {
    val tint = when {
        !enabled -> Color.White.copy(alpha = 0.28f)
        active -> Color.White
        else -> Color.White.copy(alpha = 0.78f)
    }
    Column(
        modifier = Modifier
            .width(48.dp)
            .clip(RoundedCornerShape(10.dp))
            .background(if (active) AccentBlue.copy(alpha = 0.34f) else Color.Transparent)
            .then(if (active) Modifier.border(1.dp, AccentBlue.copy(alpha = 0.8f), RoundedCornerShape(10.dp)) else Modifier)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .semantics {
                contentDescription = label
                selected = active
            }
            .padding(vertical = 8.dp, horizontal = 2.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(3.dp),
    ) {
        Box {
            Icon(icon, null, Modifier.size(20.dp), tint = tint)
            if (badgeColor != null) {
                Box(
                    Modifier
                        .align(Alignment.TopEnd)
                        .size(6.dp)
                        .clip(CircleShape)
                        .background(badgeColor),
                )
            }
        }
        Text(
            text = label,
            color = tint,
            fontSize = 9.5.sp,
            lineHeight = 11.sp,
            textAlign = TextAlign.Center,
            fontWeight = if (active) FontWeight.SemiBold else FontWeight.Normal,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

/**
 * Portrait / embedded Stage minimal floating top-right HUD pill bar.
 * Blends seamlessly into the dark canvas with zero jarring bright buttons.
 */
@Composable
internal fun BoxScope.RemoteCompactBar(
    surface: RemoteSurfaceInfo,
    hasControl: Boolean,
    canTakeControl: Boolean,
    fullscreen: Boolean,
    keyboardOpen: Boolean,
    drawerOpen: Boolean,
    onToggleControl: () -> Unit,
    onEnterLandscapeFullscreen: () -> Unit,
    onExitFullscreen: (() -> Unit)?,
    onToggleKeyboard: () -> Unit,
    onToggleDrawer: () -> Unit,
) {
    val aiActive = surface.controlMode == "ai"
    val dotColor = when {
        hasControl -> ControlGreen
        aiActive -> AiAmber
        else -> Color.White.copy(alpha = 0.4f)
    }
    val shape = RoundedCornerShape(20.dp)
    Row(
        modifier = Modifier
            .align(Alignment.TopEnd)
            .safeDrawingPadding()
            .padding(top = 8.dp, end = 10.dp)
            .clip(shape)
            .background(HudGlass)
            .border(1.dp, Color.White.copy(alpha = 0.14f), shape)
            .padding(horizontal = 6.dp, vertical = 4.dp),
        horizontalArrangement = Arrangement.spacedBy(2.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        // Integrated subtle control status chip (never a jarring giant white button)
        val controlLabel = when {
            hasControl -> UiText.remote_controlling
            aiActive -> UiText.ai_in_control
            else -> UiText.take_control
        }
        Row(
            modifier = Modifier
                .clip(RoundedCornerShape(14.dp))
                .background(if (hasControl) AccentBlue.copy(alpha = 0.28f) else Color.White.copy(alpha = 0.07f))
                .clickable(enabled = hasControl || canTakeControl || aiActive, role = Role.Button, onClick = onToggleControl)
                .padding(horizontal = 8.dp, vertical = 5.dp),
            horizontalArrangement = Arrangement.spacedBy(5.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(Modifier.size(7.dp).clip(CircleShape).background(dotColor))
            Text(
                text = controlLabel,
                color = Color.White.copy(alpha = if (hasControl || canTakeControl || aiActive) 0.92f else 0.45f),
                fontSize = 11.5.sp,
                fontWeight = FontWeight.Medium,
                maxLines = 1,
            )
        }

        if (hasControl) {
            CompactHudIcon(Icons.Rounded.Keyboard, UiText.remote_keyboard, keyboardOpen, onToggleKeyboard)
        }
        if (fullscreen && onExitFullscreen != null) {
            CompactHudIcon(Icons.Rounded.Close, UiText.remote_exit_fullscreen, false, onExitFullscreen)
        } else {
            CompactHudIcon(Icons.Rounded.Fullscreen, UiText.remote_landscape, false, onEnterLandscapeFullscreen)
        }
        CompactHudIcon(Icons.Rounded.Tune, UiText.remote_actions, drawerOpen, onToggleDrawer)
    }
}

@Composable
private fun CompactHudIcon(
    icon: ImageVector,
    description: String,
    active: Boolean,
    onClick: () -> Unit,
) {
    Box(
        modifier = Modifier
            .size(30.dp)
            .clip(CircleShape)
            .background(if (active) AccentBlue.copy(alpha = 0.45f) else Color.Transparent)
            .clickable(role = Role.Button, onClick = onClick)
            .semantics {
                contentDescription = description
                selected = active
            },
        contentAlignment = Alignment.Center,
    ) {
        Icon(icon, null, Modifier.size(17.dp), tint = Color.White.copy(alpha = 0.9f))
    }
}

/**
 * Right-side slide-over `操作` drawer (dark translucent card, matching the reference video at 01:14).
 */
@Composable
internal fun BoxScope.RemoteActionsDrawer(
    surface: RemoteSurfaceInfo,
    client: CenterClient,
    state: CenterUiState,
    hasControl: Boolean,
    canTakeControl: Boolean,
    route: String,
    feedback: String?,
    fullscreen: Boolean,
    orientation: RemoteOrientation?,
    onRotate: () -> Unit = { orientation?.toggle() },
    quality: SurfaceQuality,
    onQualityChange: (SurfaceQuality) -> Unit,
    inputMode: RemoteInputMode,
    onInputModeChange: (RemoteInputMode) -> Unit,
    virtualMouseEnabled: Boolean,
    onToggleVirtualMouse: (Boolean) -> Unit,
    autoTakeover: Boolean,
    onToggleAutoTakeover: ((Boolean) -> Unit)?,
    rightMarginPx: Float,
    onResetZoom: () -> Unit,
    onToggleControl: () -> Unit,
    onToggleFullscreen: () -> Unit,
    onShowDesktop: () -> Unit,
    onShowAllWindows: () -> Unit,
    onRefresh: () -> Unit,
    onDismiss: () -> Unit,
) {
    val ready = surface.available && state.connected && (surface.projection == null || surface.projection == "active")
    val waiting = surface.approval?.kind == PhoneApproval.Kind.CONTROL
    val workspace = if (ready && !waiting && surface.agentControl &&
        (hasControl || surface.controlMode == "idle")
    ) client.delegationWorkspace()?.takeIf { it.agents.isNotEmpty() } else null
    val canDelegate = workspace != null && workspace.agents.any { agent ->
        state.surfaceGrants(surface.hostId, workspace, agent).any { it.enabled }
    }

    // Translucent dismiss scrim behind drawer
    Box(
        Modifier
            .fillMaxSize()
            .background(Color.Black.copy(alpha = 0.32f))
            .semantics {
                contentDescription = UiText.close_label
                role = Role.Button
            }
            .clickable(role = Role.Button, onClick = onDismiss),
    )

    val density = androidx.compose.ui.platform.LocalDensity.current
    val shape = RoundedCornerShape(16.dp)
    Column(
        modifier = Modifier
            .align(Alignment.CenterEnd)
            .safeDrawingPadding()
            .padding(end = with(density) { rightMarginPx.toDp() } + 8.dp, top = 10.dp, bottom = 10.dp, start = 16.dp)
            .widthIn(min = 248.dp, max = 310.dp)
            .clip(shape)
            .background(DrawerSurface)
            .border(1.dp, Color.White.copy(alpha = 0.14f), shape)
            .verticalScroll(rememberScrollState())
            .padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        // Header with title, live route/stats, and close icon
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Column(Modifier.weight(1f)) {
                Text(
                    surface.title.ifBlank { surface.id },
                    color = Color.White,
                    fontSize = 13.5.sp,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    route,
                    color = Color.White.copy(alpha = 0.62f),
                    fontSize = 11.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            Box(
                Modifier
                    .size(28.dp)
                    .clip(CircleShape)
                    .background(TileBg)
                    .semantics {
                        contentDescription = UiText.close_label
                        role = Role.Button
                    }
                    .clickable(role = Role.Button, onClick = onDismiss),
                contentAlignment = Alignment.Center,
            ) {
                Icon(Icons.Rounded.Close, null, Modifier.size(16.dp), tint = Color.White)
            }
        }

        if (feedback != null) {
            Text(
                feedback,
                color = Color(0xFFFDE68A),
                fontSize = 11.5.sp,
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(8.dp))
                    .background(Color(0x28F59E0B))
                    .padding(horizontal = 8.dp, vertical = 6.dp),
            )
        }

        // Quick Action Tile Row
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            DrawerTile(
                icon = if (fullscreen) Icons.Rounded.Close else Icons.Rounded.Fullscreen,
                label = if (fullscreen) UiText.remote_exit_control else UiText.fullscreen_preview,
                active = fullscreen,
                modifier = Modifier.weight(1f),
                onClick = { onDismiss(); onToggleFullscreen() },
            )
            orientation?.let { orient ->
                DrawerTile(
                    icon = Icons.Rounded.ScreenRotation,
                    label = if (orient.landscape) UiText.remote_restore_orientation else UiText.remote_landscape,
                    active = orient.landscape,
                    modifier = Modifier.weight(1f),
                    onClick = onRotate,
                )
            }
            DrawerTile(
                icon = if (hasControl) Icons.Rounded.PanToolAlt else Icons.Rounded.Visibility,
                label = if (hasControl || surface.controlMode == "ai") UiText.release else UiText.take_control,
                active = hasControl,
                enabled = hasControl || canTakeControl || (ready && surface.controlMode == "ai"),
                modifier = Modifier.weight(1f),
                onClick = onToggleControl,
            )
            DrawerTile(
                icon = Icons.Rounded.ZoomOutMap,
                label = UiText.reset_zoom,
                active = false,
                modifier = Modifier.weight(1f),
                onClick = { onResetZoom(); onDismiss() },
            )
        }

        // Desktop window quick triggers
        if (surface.kind == "desktop" && hasControl) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                DrawerPillButton(Icons.Rounded.DesktopWindows, UiText.remote_show_desktop, Modifier.weight(1f)) {
                    onShowDesktop()
                    onDismiss()
                }
                DrawerPillButton(Icons.Rounded.GridView, UiText.remote_all_windows, Modifier.weight(1f)) {
                    onShowAllWindows()
                    onDismiss()
                }
            }
        }

        if (!ready) {
            DrawerPillButton(Icons.Rounded.Refresh, UiText.refresh, Modifier.fillMaxWidth()) {
                onRefresh()
                onDismiss()
            }
        }

        // Quality selector (when surface supports ROI viewport quality)
        if (surface.viewport) {
            HorizontalDivider(thickness = 1.dp, color = Color.White.copy(alpha = 0.08f))
            Text(UiText.remote_quality, color = Color.White.copy(alpha = 0.65f), fontSize = 11.5.sp)
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(5.dp),
            ) {
                SurfaceQuality.entries.forEach { item ->
                    val selected = item == quality
                    Box(
                        modifier = Modifier
                            .weight(1f)
                            .clip(RoundedCornerShape(8.dp))
                            .background(if (selected) AccentBlue else TileBg)
                            .semantics {
                                this.selected = selected
                                role = Role.Tab
                            }
                            .clickable(role = Role.Tab) { onQualityChange(item) }
                            .padding(vertical = 7.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(
                            item.title,
                            color = Color.White,
                            fontSize = 11.5.sp,
                            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                            maxLines = 1,
                        )
                    }
                }
            }
        }

        // Input mode segmented control (`屏幕触控` | `鼠标指针`) + Switches (Virtual Mouse + Auto-takeover)
        HorizontalDivider(thickness = 1.dp, color = Color.White.copy(alpha = 0.08f))
        if (surface.kind == "desktop" || surface.kind == "browser") {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(9.dp))
                    .background(TileBg)
                    .padding(3.dp),
                horizontalArrangement = Arrangement.spacedBy(3.dp),
            ) {
                listOf(
                    RemoteInputMode.DIRECT_TOUCH to UiText.remote_touch_mode,
                    RemoteInputMode.POINTER to UiText.remote_pointer_mode,
                ).forEach { (mode, label) ->
                    val selected = mode == inputMode
                    Box(
                        modifier = Modifier
                            .weight(1f)
                            .clip(RoundedCornerShape(7.dp))
                            .background(if (selected) AccentBlue else Color.Transparent)
                            .semantics {
                                this.selected = selected
                                role = Role.Tab
                            }
                            .clickable(role = Role.Tab) { onInputModeChange(mode) }
                            .padding(vertical = 7.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(
                            label,
                            color = Color.White.copy(alpha = if (selected) 1f else 0.72f),
                            fontSize = 11.5.sp,
                            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                            maxLines = 1,
                        )
                    }
                }
            }
            DrawerSwitchRow(
                icon = Icons.Rounded.Mouse,
                label = UiText.remote_virtual_mouse,
                checked = virtualMouseEnabled,
                onCheckedChange = onToggleVirtualMouse,
            )
        }
        if (onToggleAutoTakeover != null) {
            DrawerSwitchRow(
                icon = Icons.Rounded.PanToolAlt,
                label = UiText.auto_takeover_remote,
                checked = autoTakeover,
                onCheckedChange = onToggleAutoTakeover,
            )
        }

        // Agent delegation (when available)
        if (workspace != null && canDelegate) {
            HorizontalDivider(thickness = 1.dp, color = Color.White.copy(alpha = 0.08f))
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Icon(Icons.Rounded.PersonOutline, null, Modifier.size(16.dp), tint = Color.White.copy(alpha = 0.7f))
                Text(UiText.remote_delegate, color = Color.White.copy(alpha = 0.65f), fontSize = 11.sp)
            }
            KeyRow {
                workspace.agents.forEach { agent ->
                    state.surfaceGrants(surface.hostId, workspace, agent).filter { it.enabled }.forEach { option ->
                        val mode = when (option.grant) {
                            SurfaceGrant.READ_ONLY -> UiText.remote_read_only
                            SurfaceGrant.CONTROL -> UiText.remote_control
                        }
                        CommandKey("${agent.name} · $mode") {
                            client.delegateSurface(surface, workspace.id, agent.id, option.grant)
                            onDismiss()
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun DrawerTile(
    icon: ImageVector,
    label: String,
    active: Boolean,
    enabled: Boolean = true,
    modifier: Modifier = Modifier,
    onClick: () -> Unit,
) {
    Column(
        modifier = modifier
            .height(60.dp)
            .clip(RoundedCornerShape(10.dp))
            .background(if (active) AccentBlue else TileBg)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(horizontal = 4.dp, vertical = 5.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Icon(
            icon,
            null,
            Modifier.size(18.dp),
            tint = Color.White.copy(alpha = if (enabled) 0.95f else 0.35f),
        )
        Spacer(Modifier.height(3.dp))
        Text(
            label,
            color = Color.White.copy(alpha = if (enabled) 0.92f else 0.35f),
            fontSize = 10.sp,
            lineHeight = 11.5.sp,
            textAlign = TextAlign.Center,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
private fun DrawerPillButton(
    icon: ImageVector,
    label: String,
    modifier: Modifier = Modifier,
    onClick: () -> Unit,
) {
    Row(
        modifier = modifier
            .clip(RoundedCornerShape(9.dp))
            .background(TileBg)
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = 10.dp, vertical = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.CenterHorizontally),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(icon, null, Modifier.size(15.dp), tint = Color.White.copy(alpha = 0.88f))
        Text(label, color = Color.White.copy(alpha = 0.92f), fontSize = 11.5.sp, maxLines = 1)
    }
}

@Composable
private fun DrawerSwitchRow(
    icon: ImageVector,
    label: String,
    checked: Boolean,
    onCheckedChange: (Boolean) -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(8.dp))
            .toggleable(value = checked, role = Role.Switch, onValueChange = onCheckedChange)
            .padding(vertical = 2.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Icon(icon, null, Modifier.size(17.dp), tint = Color.White.copy(alpha = 0.78f))
        Text(
            label,
            color = Color.White.copy(alpha = 0.92f),
            fontSize = 12.sp,
            modifier = Modifier.weight(1f),
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
        )
        Switch(
            checked = checked,
            onCheckedChange = null,
            colors = SwitchDefaults.colors(
                checkedThumbColor = Color.White,
                checkedTrackColor = AccentBlue,
                uncheckedThumbColor = Color.White.copy(alpha = 0.8f),
                uncheckedTrackColor = TileBg,
            ),
        )
    }
}
