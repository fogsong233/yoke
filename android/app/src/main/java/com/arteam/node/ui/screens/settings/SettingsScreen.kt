package com.arteam.node.ui.screens.settings

import android.Manifest
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ComponentName
import android.content.Intent
import android.content.ServiceConnection
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.Message
import android.os.Messenger
import android.os.PersistableBundle
import android.os.RemoteException
import android.view.WindowManager
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.Logout
import androidx.compose.material.icons.automirrored.rounded.OpenInNew
import androidx.compose.material.icons.rounded.AccessibilityNew
import androidx.compose.material.icons.rounded.AccountCircle
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.AutoAwesome
import androidx.compose.material.icons.rounded.BatteryChargingFull
import androidx.compose.material.icons.rounded.Cast
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.CleaningServices
import androidx.compose.material.icons.rounded.Computer
import androidx.compose.material.icons.rounded.ContentCopy
import androidx.compose.material.icons.rounded.Delete
import androidx.compose.material.icons.rounded.DeveloperMode
import androidx.compose.material.icons.rounded.Devices
import androidx.compose.material.icons.rounded.Download
import androidx.compose.material.icons.rounded.FolderOpen
import androidx.compose.material.icons.rounded.Hub
import androidx.compose.material.icons.rounded.Layers
import androidx.compose.material.icons.rounded.Memory
import androidx.compose.material.icons.rounded.Mic
import androidx.compose.material.icons.rounded.Notifications
import androidx.compose.material.icons.rounded.Palette
import androidx.compose.material.icons.rounded.Psychology
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Security
import androidx.compose.material.icons.rounded.Tune
import androidx.compose.material.icons.rounded.VerifiedUser
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LargeTopAppBar
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.ViewModelProvider
import com.arteam.node.data.auth.AppearancePrefs
import com.arteam.node.data.auth.BloomTone
import com.arteam.node.logic.CenterClient
import com.arteam.node.data.download.DownloadFileHelper
import com.arteam.node.data.download.DownloadStore
import com.arteam.node.data.model.IssuedNodeCredentials
import com.arteam.node.app.NativeAppContainer
import com.arteam.node.data.model.RegisteredNode
import com.arteam.node.data.model.RemoteSettingsSnapshot
import com.arteam.node.data.auth.ThemeMode
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.graphicsLayer
import com.arteam.node.ui.components.BloomModelMeter
import com.arteam.node.ui.components.BloomMoonIcon
import com.arteam.node.ui.components.BloomPalettePinwheelIcon
import com.arteam.node.ui.components.BloomPhase
import com.arteam.node.ui.components.BloomScallopedBadgeShape
import com.arteam.node.ui.components.BloomSprite
import com.arteam.node.ui.components.BloomSunIcon
import com.arteam.node.ui.components.MarkdownView
import com.arteam.node.ui.components.CircularRevealPulse
import com.arteam.node.ui.screens.downloads.DownloadsScreen
import com.arteam.node.ui.screens.settings.RemoteSettingsEditor
import com.arteam.node.ui.theme.BloomEase
import com.arteam.node.ui.theme.BloomExpressiveTheme
import com.arteam.node.ui.theme.LocalBloomColors
import com.arteam.node.ui.theme.LocalSemanticColors
import com.arteam.node.ui.theme.SettingsDivider
import com.arteam.node.ui.theme.SettingsGroupCard
import com.arteam.node.ui.theme.SettingsIconBadge
import com.arteam.node.ui.theme.SettingsNavRow
import com.arteam.node.ui.theme.SettingsSectionHeader
import com.arteam.node.ui.theme.SettingsSliderRow
import com.arteam.node.ui.theme.SettingsSwitchRow
import com.arteam.node.ui.theme.StatusPill
import java.util.UUID
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import com.arteam.node.*

@Composable
internal fun SettingsRootScreen(
    page: SettingsPage,
    onNavigate: (SettingsPage) -> Unit,
    onBack: () -> Unit,
    prefs: AppearancePrefs,
    onUpdatePrefs: ((AppearancePrefs) -> AppearancePrefs) -> Unit,
    nodeState: SettingsSnapshot?,
    pairing: PairingDraft,
    centerClient: CenterClient,
    downloadStore: DownloadStore,
    developerHint: String?,
    onRefreshAll: () -> Unit,
    onStartLogin: (LoginMode, String?) -> Unit,
    onCancelLogin: () -> Unit,
    onOpenBrowser: (String) -> Unit,
    onCopyText: (String, String) -> Unit,
    onCopyDiagnostics: (List<String>) -> Unit,
    onSaveModel: (CodexSelection) -> Unit,
    onSaveCenter: (JSONObject) -> Unit,
    onStopProjection: () -> Unit,
    onToggleTrustControl: (Boolean) -> Unit,
    onToggleShareAudio: (Boolean) -> Unit,
    onAccessibility: () -> Unit,
    onOverlay: () -> Unit,
    onAllFilesAccess: () -> Unit,
    onNotifications: () -> Unit,
    onBattery: () -> Unit,
    onDeveloperOptions: () -> Unit,
    onClearImageCache: () -> Unit,
) {
    AnimatedContent(
        targetState = page,
        transitionSpec = {
            val forward = targetState != SettingsPage.ROOT
            (fadeIn(tween(180)) + slideInHorizontally(tween(220)) { if (forward) it / 6 else -it / 6 }) togetherWith
                (fadeOut(tween(140)) + slideOutHorizontally(tween(180)) { if (forward) -it / 6 else it / 6 })
        },
        label = "settings_nav",
    ) { target ->
        when (target) {
            SettingsPage.ROOT -> RootSettingsPage(
                prefs = prefs,
                nodeState = nodeState,
                centerClient = centerClient,
                downloadStore = downloadStore,
                onBack = onBack,
                onNavigate = onNavigate,
                onRefresh = onRefreshAll,
            )
            SettingsPage.APPEARANCE -> AppearanceSettingsPage(prefs, onUpdatePrefs, onBack)
            SettingsPage.CENTER_GENERAL -> CenterGeneralSettingsPage(centerClient, nodeState, onBack)
            SettingsPage.LOCAL_NODE -> LocalNodeSettingsPage(
                state = nodeState,
                pairing = pairing,
                onBack = onBack,
                onRefresh = onRefreshAll,
                onSaveCenter = onSaveCenter,
                onStartLogin = onStartLogin,
                onCancelLogin = onCancelLogin,
                onOpenBrowser = onOpenBrowser,
                onCopyCode = { onCopyText("Codex 设备码", it) },
                onSaveModel = onSaveModel,
            )
            SettingsPage.DEVICES -> DevicesSettingsPage(centerClient, onCopyText, onBack)
            SettingsPage.PERMISSIONS -> PermissionsSettingsPage(
                state = nodeState,
                developerHint = developerHint,
                onBack = onBack,
                onStopProjection = onStopProjection,
                onToggleTrustControl = onToggleTrustControl,
                onToggleShareAudio = onToggleShareAudio,
                onAccessibility = onAccessibility,
                onOverlay = onOverlay,
                onAllFilesAccess = onAllFilesAccess,
                onNotifications = onNotifications,
                onBattery = onBattery,
                onDeveloperOptions = onDeveloperOptions,
            )
            SettingsPage.DOWNLOADS -> DownloadsScreen(store = downloadStore, onBack = onBack)
            SettingsPage.ADVANCED -> AdvancedSettingsPage(
                state = nodeState,
                developerHint = developerHint,
                onBack = onBack,
                onCopyDiagnostics = onCopyDiagnostics,
                onStartLogin = onStartLogin,
                onClearImageCache = onClearImageCache,
                onBattery = onBattery,
                onDeveloperOptions = onDeveloperOptions,
            )
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun RootSettingsPage(
    prefs: AppearancePrefs,
    nodeState: SettingsSnapshot?,
    centerClient: CenterClient,
    downloadStore: DownloadStore,
    onBack: () -> Unit,
    onNavigate: (SettingsPage) -> Unit,
    onRefresh: () -> Unit,
) {
    val semantic = LocalSemanticColors.current
    val centerState by centerClient.state.collectAsState()
    val downloads by downloadStore.entries.collectAsState()
    val scrollBehavior = TopAppBarDefaults.exitUntilCollapsedScrollBehavior()

    Scaffold(
        modifier = Modifier.nestedScroll(scrollBehavior.nestedScrollConnection),
        containerColor = MaterialTheme.colorScheme.background,
        contentWindowInsets = WindowInsets.safeDrawing,
        topBar = {
            LargeTopAppBar(
                title = { Text("设置", fontWeight = FontWeight.Medium) },
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Rounded.ArrowBack, contentDescription = "返回")
                    }
                },
                actions = {
                    IconButton(onClick = onRefresh) {
                        Icon(Icons.Rounded.Refresh, contentDescription = "刷新状态")
                    }
                },
                scrollBehavior = scrollBehavior,
                colors = TopAppBarDefaults.largeTopAppBarColors(
                    containerColor = MaterialTheme.colorScheme.background,
                    scrolledContainerColor = MaterialTheme.colorScheme.surfaceContainer,
                ),
            )
        },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .consumeWindowInsets(padding)
                .navigationBarsPadding()
                .verticalScroll(rememberScrollState())
                .padding(bottom = 24.dp),
        ) {
            SettingsSectionHeader("个性化")
            SettingsGroupCard {
                SettingsNavRow(
                    icon = Icons.Rounded.Palette,
                    title = "外观与显示",
                    summary = "${prefs.tone.label} · ${prefs.themeMode.label} · ${prefs.readingSizeSp.toInt()}sp",
                    onClick = { onNavigate(SettingsPage.APPEARANCE) },
                )
            }

            SettingsSectionHeader("连接与账号")
            SettingsGroupCard {
                val nodeSummary = nodeState?.let {
                    "${it.center.phase.label} · ${it.codex.accountLabel}"
                } ?: "正在连接本机节点…"
                SettingsNavRow(
                    icon = Icons.Rounded.AccountCircle,
                    title = "本机节点与 Codex",
                    summary = nodeSummary,
                    trailingBadge = {
                        nodeState?.let {
                            val (bg, fg) = when (it.center.phase) {
                                CenterPhase.ONLINE -> semantic.successContainer to semantic.success
                                CenterPhase.ERROR -> MaterialTheme.colorScheme.errorContainer to MaterialTheme.colorScheme.onErrorContainer
                                else -> MaterialTheme.colorScheme.surfaceContainerHighest to MaterialTheme.colorScheme.onSurfaceVariant
                            }
                            StatusPill(it.center.phase.label, bg, fg)
                        }
                    },
                    onClick = { onNavigate(SettingsPage.LOCAL_NODE) },
                )
                SettingsDivider()
                SettingsNavRow(
                    icon = Icons.Rounded.Hub,
                    title = "Center 与工作区",
                    summary = centerState.centerOrigin ?: "默认模型、归档与登录会话",
                    onClick = { onNavigate(SettingsPage.CENTER_GENERAL) },
                )
                SettingsDivider()
                val onlineHosts = centerState.hosts.count { it.connected }
                SettingsNavRow(
                    icon = Icons.Rounded.Devices,
                    title = "设备管理与注册",
                    summary = if (centerState.hosts.isNotEmpty()) "$onlineHosts/${centerState.hosts.size} 台设备在线 · 注册与吊销" else "管理设备令牌与 P2P 状态",
                    onClick = { onNavigate(SettingsPage.DEVICES) },
                )
            }

            SettingsSectionHeader("系统与存储")
            SettingsGroupCard {
                val permSummary = nodeState?.permissions?.let { p ->
                    when {
                        p.projection -> "屏幕共享中"
                        p.accessibility && p.overlay -> "无障碍与悬浮条已就绪"
                        else -> "点击配置屏幕共享与系统权限"
                    }
                } ?: "无障碍、悬浮急停条、文件访问"
                SettingsNavRow(
                    icon = Icons.Rounded.Security,
                    title = "屏幕共享与权限",
                    summary = permSummary,
                    onClick = { onNavigate(SettingsPage.PERMISSIONS) },
                )
                SettingsDivider()
                val dlSize = remember(downloads) { DownloadFileHelper.formatBytes(downloadStore.totalCompletedBytes()) }
                SettingsNavRow(
                    icon = Icons.Rounded.Download,
                    title = "下载管理",
                    summary = "${downloads.size} 项记录" + if (dlSize.isNotBlank()) " · $dlSize" else "",
                    onClick = { onNavigate(SettingsPage.DOWNLOADS) },
                )
            }

            SettingsSectionHeader("高级")
            SettingsGroupCard {
                SettingsNavRow(
                    icon = Icons.Rounded.Tune,
                    title = "诊断与高级",
                    summary = "脱敏日志、缓存清理、API Key 与后台保活",
                    onClick = { onNavigate(SettingsPage.ADVANCED) },
                )
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun AppearanceSettingsPage(
    prefs: AppearancePrefs,
    onUpdate: ((AppearancePrefs) -> AppearancePrefs) -> Unit,
    onBack: () -> Unit,
) {
    val bloom = LocalBloomColors.current
    var revealOrigin by remember { mutableStateOf<Offset?>(null) }
    val revealKey = "${prefs.tone.index}:${prefs.themeMode.wire}:${prefs.dynamicColor}"
    CircularRevealPulse(
        triggerKey = revealKey,
        origin = revealOrigin,
        rippleColor = bloom.accent,
        modifier = Modifier.fillMaxSize(),
    ) {
        SettingsSubScaffold("外观与显示", onBack) {
            SettingsSectionHeader("主题模式")
            SettingsGroupCard {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 14.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    ThemeMode.entries.forEach { mode ->
                        val selected = prefs.themeMode == mode
                        var centerOffset by remember { mutableStateOf<Offset?>(null) }
                        Surface(
                            onClick = {
                                revealOrigin = centerOffset
                                onUpdate { it.copy(themeMode = mode) }
                            },
                            shape = RoundedCornerShape(18.dp),
                            color = if (selected) bloom.sel else bloom.soft,
                            modifier = Modifier
                                .weight(1f)
                                .onGloballyPositioned { coords ->
                                    val pos = coords.positionInRoot()
                                    centerOffset = Offset(pos.x + coords.size.width / 2f, pos.y + coords.size.height / 2f)
                                },
                        ) {
                            Column(
                                modifier = Modifier.padding(vertical = 12.dp),
                                horizontalAlignment = Alignment.CenterHorizontally,
                                verticalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                when (mode) {
                                    ThemeMode.LIGHT -> BloomSunIcon(size = 20.dp)
                                    ThemeMode.DARK -> BloomMoonIcon(size = 20.dp, tint = if (selected) bloom.selink else bloom.accent)
                                    ThemeMode.SYSTEM -> BloomPalettePinwheelIcon(size = 20.dp)
                                }
                                Text(
                                    text = mode.label,
                                    style = MaterialTheme.typography.labelMedium,
                                    fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
                                    color = if (selected) bloom.selink else bloom.dim,
                                )
                            }
                        }
                    }
                }
            }

            SettingsSectionHeader("Bloom 色板")
            SettingsGroupCard {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 14.dp, bottom = 14.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceEvenly,
                ) {
                    BloomTone.entries.forEach { tone ->
                        val selected = prefs.tone == tone && !prefs.dynamicColor
                        var centerOffset by remember { mutableStateOf<Offset?>(null) }
                        val badgeScale by animateFloatAsState(
                            targetValue = if (selected) 1.08f else 0.94f,
                            animationSpec = tween(320, easing = BloomEase),
                            label = "tone_scale",
                        )
                        val badgeRot by animateFloatAsState(
                            targetValue = if (selected) 15f else 0f,
                            animationSpec = tween(360, easing = BloomEase),
                            label = "tone_rot",
                        )
                        Column(
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(6.dp),
                            modifier = Modifier
                                .onGloballyPositioned { coords ->
                                    val pos = coords.positionInRoot()
                                    centerOffset = Offset(pos.x + coords.size.width / 2f, pos.y + coords.size.height / 2f)
                                }
                                .clickable {
                                    revealOrigin = centerOffset
                                    onUpdate { it.copy(tone = tone, dynamicColor = false) }
                                },
                        ) {
                            Box(
                                modifier = Modifier
                                    .size(46.dp)
                                    .graphicsLayer {
                                        scaleX = badgeScale
                                        scaleY = badgeScale
                                    },
                                contentAlignment = Alignment.Center,
                            ) {
                                Box(
                                    modifier = Modifier
                                        .size(if (selected) 44.dp else 38.dp)
                                        .rotate(badgeRot)
                                        .clip(if (selected) BloomScallopedBadgeShape else CircleShape)
                                        .background(Color(tone.swatchHex)),
                                )
                                if (selected) {
                                    Icon(Icons.Rounded.Check, contentDescription = null, tint = Color.White, modifier = Modifier.size(18.dp))
                                }
                            }
                            Text(
                                tone.label,
                                style = MaterialTheme.typography.labelMedium,
                                color = if (selected) bloom.strong else bloom.dim,
                                fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                            )
                        }
                    }
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    SettingsDivider()
                    SettingsSwitchRow(
                        icon = Icons.Rounded.AutoAwesome,
                        title = "Material You 动态取色",
                        summary = "从系统壁纸提取配色（Android 12+）",
                        checked = prefs.dynamicColor,
                        onCheckedChange = { checked -> onUpdate { it.copy(dynamicColor = checked) } },
                    )
                }
            }

            SettingsSectionHeader("阅读与交互")
            SettingsGroupCard {
                SettingsSwitchRow(
                    icon = Icons.Rounded.Tune, title = "网页字体",
                    summary = if (prefs.webFont) "Google Sans Flex · Bloom" else "系统字体",
                    checked = prefs.webFont, onCheckedChange = { enabled -> onUpdate { it.copy(webFont = enabled) } },
                )
                SettingsDivider()
                SettingsSliderRow(
                    icon = Icons.Rounded.Tune,
                    title = "阅读字号",
                    valueLabel = "${prefs.readingSizeSp.toInt()}sp",
                    value = prefs.readingSizeSp,
                    valueRange = 13f..18f,
                    steps = 4,
                    onValueChange = { v -> onUpdate { it.copy(readingSizeSp = v) } },
                )
                SettingsDivider()
                SettingsSwitchRow(
                    icon = Icons.Rounded.Layers,
                    title = "紧凑消息间距",
                    summary = "在同屏展示更多对话内容",
                    checked = prefs.compactMode,
                    onCheckedChange = { c -> onUpdate { it.copy(compactMode = c) } },
                )
                SettingsDivider()
                SettingsSwitchRow(
                    icon = Icons.Rounded.Download,
                    title = "流式输出自动滚底",
                    summary = "处于底部时跟随最新回复滚动",
                    checked = prefs.autoScroll,
                    onCheckedChange = { c -> onUpdate { it.copy(autoScroll = c) } },
                )
            }

            SettingsSectionHeader("Bloom 实时预览")
            Surface(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp),
                shape = RoundedCornerShape(28.dp),
                color = bloom.pane,
            ) {
                Column(
                    modifier = Modifier.padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Box(modifier = Modifier.fillMaxWidth(), contentAlignment = Alignment.CenterEnd) {
                        Surface(
                            shape = RoundedCornerShape(topStart = 25.dp, topEnd = 25.dp, bottomStart = 25.dp, bottomEnd = 7.dp),
                            color = bloom.sel,
                        ) {
                            Text(
                                text = "帮我把这套 Bloom 风格做到原生端！",
                                style = MaterialTheme.typography.bodyMedium,
                                color = bloom.selink,
                                modifier = Modifier.padding(horizontal = 15.dp, vertical = 9.dp),
                            )
                        }
                    }
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        BloomSprite(agentName = "Kisara", phase = BloomPhase.THINKING, size = 34.dp)
                        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Text("Kisara", fontSize = 14.5.sp, fontWeight = FontWeight.Bold, color = bloom.ink)
                            BloomModelMeter(model = "gemini-4-neon", contextUsed = 48_000L, contextWindow = 128_000L)
                        }
                    }
                    MarkdownView(
                        markdown = "**Bloom 原生渲染**：支持 `inline code`、**中文加粗** 与数学公式 \$E = mc^2\$。",
                        selectable = false,
                    )
                }
            }
        }
    }
}

@Composable
private fun CenterGeneralSettingsPage(
    centerClient: CenterClient,
    nodeState: SettingsSnapshot?,
    onBack: () -> Unit,
) {
    val centerState by centerClient.state.collectAsState()
    val scope = rememberCoroutineScope()
    var statusMsg by remember { mutableStateOf<String?>(null) }

    SettingsSubScaffold("Center 与工作区", onBack) {
        SettingsSectionHeader("当前连接")
        SettingsGroupCard {
            val origin = centerState.centerOrigin ?: nodeState?.config?.address?.origin ?: "未配置"
            SettingsNavRow(
                icon = Icons.Rounded.Hub,
                title = "Center 地址",
                summary = origin,
                enabled = false,
                onClick = {},
            )
        }

        RemoteSettingsEditor(
            centerClient = centerClient,
            centerState = centerState,
            initialHostId = null,
        )

        statusMsg?.let {
            Text(it, color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(horizontal = 20.dp, vertical = 6.dp))
        }

        SettingsSectionHeader("会话与全局操作")
        SettingsGroupCard {
            SettingsNavRow(
                icon = Icons.Rounded.Refresh,
                title = "刷新全局模型目录",
                summary = "让在线节点重新发现最新可用模型",
                onClick = {
                    if (centerClient.refreshModels()) statusMsg = "已向在线节点发送刷新请求"
                },
            )
            SettingsDivider()
            SettingsNavRow(
                icon = Icons.AutoMirrored.Rounded.Logout,
                title = "退出 Center 登录",
                summary = "清除本机保存的会话 Cookie，不影响节点配对",
                iconBg = MaterialTheme.colorScheme.errorContainer,
                iconTint = MaterialTheme.colorScheme.onErrorContainer,
                onClick = {
                    scope.launch {
                        centerClient.logout()
                        statusMsg = "已退出 Center 登录"
                    }
                },
            )
        }
    }
}

@Composable
private fun LocalNodeSettingsPage(
    state: SettingsSnapshot?,
    pairing: PairingDraft,
    onBack: () -> Unit,
    onRefresh: () -> Unit,
    onSaveCenter: (JSONObject) -> Unit,
    onStartLogin: (LoginMode, String?) -> Unit,
    onCancelLogin: () -> Unit,
    onOpenBrowser: (String) -> Unit,
    onCopyCode: (String) -> Unit,
    onSaveModel: (CodexSelection) -> Unit,
) {
    SettingsSubScaffold("本机节点与 Codex", onBack, trailing = {
        IconButton(onClick = onRefresh, enabled = state != null) {
            Icon(Icons.Rounded.Refresh, contentDescription = "刷新")
        }
    }) {
        if (state == null) {
            LinearProgressIndicator(Modifier.fillMaxWidth())
            return@SettingsSubScaffold
        }
        val focus = LocalFocusManager.current
        SettingsSectionHeader("Center 配对")
        Surface(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
            shape = RoundedCornerShape(24.dp),
            color = MaterialTheme.colorScheme.surfaceContainerLow,
        ) {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(state.config.name + " · " + state.center.phase.label, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
                state.center.detail?.takeIf { state.center.phase == CenterPhase.ERROR }?.let {
                    Text(state.safeDiagnostic(it), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                }
                CenterFormFields(
                    url = pairing.url, onUrlChange = { pairing.url = it },
                    deviceId = pairing.id, onDeviceIdChange = { pairing.id = it },
                    deviceName = pairing.name, onDeviceNameChange = { pairing.name = it },
                    token = pairing.token, onTokenChange = { pairing.token = it },
                )
                Button(
                    onClick = { focus.clearFocus(); onSaveCenter(pairing.wire()) },
                    modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
                ) { Text("保存并重连") }
            }
        }

        SettingsSectionHeader("Codex 账号与默认模型")
        val codex = state.codex
        val catalog = codex.catalog
        val selection = state.selection
        val model = catalog.selectedModel(selection)
        var picker by rememberSaveable { mutableStateOf<String?>(null) }

        Surface(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
            shape = RoundedCornerShape(24.dp),
            color = MaterialTheme.colorScheme.surfaceContainerLow,
        ) {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(codex.accountLabel, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
                codex.error?.let {
                    Text(state.safeDiagnostic(it), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                }
                when {
                    codex.login != null -> {
                        val login = codex.login
                        if (login.code != null) {
                            SelectionContainer {
                                Text(login.code, color = MaterialTheme.colorScheme.primary, fontSize = 26.sp, fontFamily = FontFamily.Monospace, fontWeight = FontWeight.Bold)
                            }
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                FilledTonalButton(onClick = { onCopyCode(login.code) }) { Text("复制设备码") }
                                Button(onClick = { onOpenBrowser(login.url ?: DeviceAuthOutput.VERIFICATION_URL) }) { Text("打开激活页") }
                            }
                        } else {
                            LinearProgressIndicator(Modifier.fillMaxWidth())
                            login.url?.let { Button(onClick = { onOpenBrowser(it) }) { Text("打开浏览器完成授权") } }
                        }
                        TextButton(onClick = onCancelLogin) { Text("取消登录") }
                    }
                    catalog.account != null -> {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(catalog.account.email ?: "已登录", Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
                            TextButton(onClick = { onStartLogin(LoginMode.LOGOUT, null) }, enabled = !state.busy) { Text("退出登录") }
                        }
                    }
                    else -> {
                        Button(onClick = { onStartLogin(LoginMode.CHATGPT, null) }, enabled = !state.busy, modifier = Modifier.fillMaxWidth()) {
                            Text("ChatGPT 订阅登录")
                            Spacer(Modifier.width(6.dp))
                            Icon(Icons.AutoMirrored.Rounded.OpenInNew, contentDescription = null, modifier = Modifier.size(16.dp))
                        }
                        FilledTonalButton(onClick = { onStartLogin(LoginMode.DEVICE, null) }, enabled = !state.busy, modifier = Modifier.fillMaxWidth()) {
                            Text("设备码登录")
                        }
                    }
                }
                HorizontalDivider()
                SettingsNavRow(
                    icon = Icons.Rounded.Memory,
                    title = "默认模型",
                    summary = catalog.modelLabel(selection),
                    enabled = catalog.models.isNotEmpty(),
                    onClick = { picker = "model" },
                )
                SettingsNavRow(
                    icon = Icons.Rounded.Psychology,
                    title = "推理档位",
                    summary = selection.effort ?: model?.defaultEffort?.let { "自动 · $it" } ?: "跟随模型默认",
                    enabled = !model?.efforts.isNullOrEmpty(),
                    onClick = { picker = "effort" },
                )
            }
        }

        when (picker) {
            "model" -> SelectionBottomSheet(
                title = "默认模型",
                options = listOf(SheetOption<String?>(null, "跟随 Codex 默认", catalog.defaultModel()?.label)) +
                    catalog.models.map { SheetOption(it.name, it.label, it.name.takeIf { n -> n != it.label }) },
                selected = selection.model,
                onSelect = { onSaveModel(catalog.switchTo(it, selection)) },
                onDismiss = { picker = null },
            )
            "effort" -> SelectionBottomSheet(
                title = "推理档位",
                options = listOf(SheetOption<String?>(null, "跟随模型默认", model?.defaultEffort)) +
                    model?.efforts.orEmpty().map { SheetOption(it, it) },
                selected = selection.effort,
                onSelect = { onSaveModel(catalog.changeEffort(selection, it)) },
                onDismiss = { picker = null },
            )
        }
    }
}

@Composable
private fun DevicesSettingsPage(
    centerClient: CenterClient,
    onCopy: (String, String) -> Unit,
    onBack: () -> Unit,
) {
    val semantic = LocalSemanticColors.current
    val scope = rememberCoroutineScope()
    val centerState by centerClient.state.collectAsState()
    var nodes by remember { mutableStateOf<List<RegisteredNode>?>(null) }
    var unsupported by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var newId by remember { mutableStateOf("") }
    var newLabel by remember { mutableStateOf("") }
    var issued by remember { mutableStateOf<IssuedNodeCredentials?>(null) }
    var confirmRevoke by remember { mutableStateOf<String?>(null) }

    fun reload() {
        scope.launch {
            centerClient.listRegisteredNodes()
                .onSuccess { list ->
                    if (list == null) unsupported = true else {
                        nodes = list
                        error = null
                    }
                }
                .onFailure { error = it.message }
        }
    }

    LaunchedEffect(Unit) { reload() }

    SettingsSubScaffold("设备管理与注册", onBack, trailing = {
        IconButton(onClick = ::reload) { Icon(Icons.Rounded.Refresh, contentDescription = "刷新") }
    }) {
        SettingsSectionHeader("在线节点 (${centerState.hosts.size})")
        SettingsGroupCard {
            if (centerState.hosts.isEmpty()) {
                Text("暂无设备连接到当前 Center。", modifier = Modifier.padding(16.dp), color = MaterialTheme.colorScheme.onSurfaceVariant)
            } else {
                centerState.hosts.forEachIndexed { i, h ->
                    if (i > 0) SettingsDivider()
                    SettingsNavRow(
                        icon = Icons.Rounded.Computer,
                        title = h.label,
                        summary = h.id + (h.metrics?.let { " · CPU ${it.cpuUsage.toInt()}%" } ?: ""),
                        trailingBadge = {
                            StatusPill(
                                if (h.connected) "在线" else "离线",
                                if (h.connected) semantic.successContainer else MaterialTheme.colorScheme.surfaceContainerHighest,
                                if (h.connected) semantic.success else MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        },
                        enabled = false,
                        onClick = {},
                    )
                }
            }
        }

        if (!unsupported) {
            SettingsSectionHeader("注册新设备令牌")
            Surface(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
                shape = RoundedCornerShape(24.dp),
                color = MaterialTheme.colorScheme.surfaceContainerLow,
            ) {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    OutlinedTextField(
                        value = newId,
                        onValueChange = { newId = it },
                        label = { Text("设备 ID（字母/数字/_/-）") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    OutlinedTextField(
                        value = newLabel,
                        onValueChange = { newLabel = it },
                        label = { Text("显示名称（可选）") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    error?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall) }
                    Button(
                        enabled = newId.trim().matches(Regex("[A-Za-z0-9_-]{1,64}")),
                        onClick = {
                            scope.launch {
                                centerClient.registerNode(newId.trim(), newLabel.trim().ifEmpty { null })
                                    .onSuccess {
                                        issued = it
                                        newId = ""
                                        newLabel = ""
                                        reload()
                                    }
                                    .onFailure { error = it.message }
                            }
                        },
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Icon(Icons.Rounded.Add, contentDescription = null, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(6.dp))
                        Text("生成设备凭证")
                    }
                    issued?.let { creds ->
                        Surface(shape = RoundedCornerShape(14.dp), color = MaterialTheme.colorScheme.surfaceContainerHigh) {
                            Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                Text("已签发凭证（仅展示一次）", style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary)
                                Text("ID: ${creds.id}", fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall)
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    FilledTonalButton(onClick = { onCopy("设备 ID", creds.id) }) { Text("复制 ID") }
                                    FilledTonalButton(onClick = { onCopy("节点 Token", creds.token) }) { Text("复制 Token") }
                                }
                            }
                        }
                    }
                }
            }

            nodes?.takeIf { it.isNotEmpty() }?.let { list ->
                SettingsSectionHeader("已注册凭证 (${list.size})")
                SettingsGroupCard {
                    list.forEachIndexed { idx, node ->
                        if (idx > 0) SettingsDivider()
                        Row(
                            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            SettingsIconBadge(Icons.Rounded.Devices)
                            Spacer(Modifier.width(12.dp))
                            Column(Modifier.weight(1f)) {
                                Text(node.label ?: node.id, style = MaterialTheme.typography.bodyLarge)
                                Text("${node.id} · ${node.source}", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                            if (node.source == "dynamic") {
                                IconButton(onClick = { confirmRevoke = node.id }) {
                                    Icon(Icons.Rounded.Delete, contentDescription = "吊销", tint = MaterialTheme.colorScheme.error)
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    confirmRevoke?.let { target ->
        AlertDialog(
            onDismissRequest = { confirmRevoke = null },
            title = { Text("吊销设备「$target」？") },
            text = { Text("吊销后该设备 Token 将立即失效，需重新注册才可连接。") },
            confirmButton = {
                TextButton(onClick = {
                    confirmRevoke = null
                    scope.launch {
                        centerClient.revokeNode(target).onSuccess { reload() }.onFailure { error = it.message }
                    }
                }) { Text("确认吊销", color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = { TextButton(onClick = { confirmRevoke = null }) { Text("取消") } },
        )
    }
}

@Composable
private fun PermissionsSettingsPage(
    state: SettingsSnapshot?,
    developerHint: String?,
    onBack: () -> Unit,
    onStopProjection: () -> Unit,
    onToggleTrustControl: (Boolean) -> Unit,
    onToggleShareAudio: (Boolean) -> Unit,
    onAccessibility: () -> Unit,
    onOverlay: () -> Unit,
    onAllFilesAccess: () -> Unit,
    onNotifications: () -> Unit,
    onBattery: () -> Unit,
    onDeveloperOptions: () -> Unit,
) {
    val permissions = state?.permissions
    val audioSupported = Build.VERSION.SDK_INT >= 29
    SettingsSubScaffold("屏幕共享与权限", onBack) {
        if (permissions == null) {
            LinearProgressIndicator(Modifier.fillMaxWidth())
            return@SettingsSubScaffold
        }
        SettingsSectionHeader("实时控制")
        SettingsGroupCard {
            SettingsNavRow(
                icon = Icons.Rounded.Cast,
                title = "屏幕共享",
                summary = permissions.sharingLabel,
                trailingBadge = if (permissions.projection) {
                    {
                        Button(
                            onClick = onStopProjection,
                            colors = ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.error),
                            contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
                        ) { Text("停止") }
                    }
                } else null,
                enabled = false,
                onClick = {},
            )
            SettingsDivider()
            SettingsSwitchRow(
                icon = Icons.Rounded.VerifiedUser,
                title = "允许当前已配对 Center 直接远程接管",
                summary = if (state.trustCenterControl)
                    "已开启：已登录网页可直接操控手机，无需弹窗（仍保留锁屏撤权、AI 独立确认与急停）"
                else
                    "默认关闭；开启后可免除远程接管 30 秒确认弹窗，便于流畅远程操控",
                checked = state.trustCenterControl,
                onCheckedChange = onToggleTrustControl,
            )
            SettingsDivider()
            SettingsSwitchRow(
                icon = Icons.Rounded.Mic,
                title = "共享系统音频",
                summary = when {
                    !audioSupported -> "需要 Android 10 或更高版本，当前仅推视频轨"
                    state.shareSystemAudio && permissions.audioCapture -> "已开启，通过 WebRTC 发送设备播放音频（不打开麦克风）"
                    state.shareSystemAudio -> "未授予音频权限，已自动降级为纯视频"
                    else -> "默认关闭；开启后仅共享设备播放音频，不打开麦克风"
                },
                checked = audioSupported && state.shareSystemAudio,
                enabled = audioSupported,
                onCheckedChange = onToggleShareAudio,
            )
            SettingsDivider()
            SettingsNavRow(
                icon = Icons.Rounded.AccessibilityNew,
                title = "无障碍服务",
                summary = if (permissions.accessibility) "已开启" else "未开启",
                onClick = onAccessibility,
            )
            SettingsDivider()
            SettingsNavRow(
                icon = Icons.Rounded.Layers,
                title = "悬浮急停条",
                summary = if (permissions.overlay) "已开启" else "未开启",
                onClick = onOverlay,
            )
        }
        SettingsSectionHeader("文件、通知与后台")
        SettingsGroupCard {
            SettingsNavRow(
                icon = Icons.Rounded.FolderOpen,
                title = "所有文件访问权限",
                summary = if (permissions.allFilesAccess) "已开启" else "未开启",
                onClick = onAllFilesAccess,
            )
            SettingsDivider()
            SettingsNavRow(
                icon = Icons.Rounded.Notifications,
                title = "通知权限",
                summary = if (permissions.notifications) "已开启" else "未开启",
                onClick = onNotifications,
            )
            SettingsDivider()
            SettingsNavRow(
                icon = Icons.Rounded.BatteryChargingFull,
                title = "电池优化白名单",
                summary = if (permissions.batteryExempt) "已加入白名单" else "未加入",
                onClick = onBattery,
            )
            if (developerHint != null) {
                SettingsDivider()
                SettingsNavRow(
                    icon = Icons.Rounded.DeveloperMode,
                    title = "停用子进程限制",
                    summary = when (permissions.childProcessUnrestricted) {
                        true -> "已停用限制"
                        false -> "仍受限制"
                        null -> "前往开发者选项确认"
                    },
                    onClick = onDeveloperOptions,
                )
            }
        }
    }
}

@Composable
private fun AdvancedSettingsPage(
    state: SettingsSnapshot?,
    developerHint: String?,
    onBack: () -> Unit,
    onCopyDiagnostics: (List<String>) -> Unit,
    onStartLogin: (LoginMode, String?) -> Unit,
    onClearImageCache: () -> Unit,
    onBattery: () -> Unit,
    onDeveloperOptions: () -> Unit,
) {
    SettingsSubScaffold("诊断与高级", onBack) {
        SettingsSectionHeader("存储与维护")
        SettingsGroupCard {
            SettingsNavRow(
                icon = Icons.Rounded.CleaningServices,
                title = "清理图片缓存",
                summary = "移除本地缓存的聊天缩略图与原图",
                onClick = onClearImageCache,
            )
            SettingsDivider()
            SettingsNavRow(
                icon = Icons.Rounded.BatteryChargingFull,
                title = "电池优化设置",
                summary = "降低后台被系统回收的概率",
                onClick = onBattery,
            )
            if (developerHint != null) {
                SettingsDivider()
                SettingsNavRow(
                    icon = Icons.Rounded.DeveloperMode,
                    title = "开发者选项",
                    summary = developerHint,
                    onClick = onDeveloperOptions,
                )
            }
        }

        if (state != null) {
            val lines = remember(state) { state.diagnosticLines() }
            SettingsSectionHeader("诊断日志 · 已脱敏")
            Surface(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
                shape = RoundedCornerShape(24.dp),
                color = MaterialTheme.colorScheme.surfaceContainerLow,
            ) {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(if (lines.isEmpty()) "暂无日志" else "${lines.size} 条记录", Modifier.weight(1f), style = MaterialTheme.typography.labelLarge)
                        if (lines.isNotEmpty()) {
                            TextButton(onClick = { onCopyDiagnostics(lines) }) {
                                Icon(Icons.Rounded.ContentCopy, contentDescription = null, modifier = Modifier.size(16.dp))
                                Spacer(Modifier.width(4.dp))
                                Text("复制")
                            }
                        }
                    }
                    if (lines.isNotEmpty()) {
                        Surface(shape = RoundedCornerShape(12.dp), color = MaterialTheme.colorScheme.surfaceContainer) {
                            Text(
                                lines.joinToString("\n"),
                                modifier = Modifier.fillMaxWidth().heightIn(max = 220.dp)
                                    .verticalScroll(rememberScrollState()).horizontalScroll(rememberScrollState()).padding(12.dp),
                                fontFamily = FontFamily.Monospace,
                                style = MaterialTheme.typography.bodySmall,
                            )
                        }
                    }
                }
            }

            SettingsSectionHeader("OpenAI API Key 登录")
            Surface(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
                shape = RoundedCornerShape(24.dp),
                color = MaterialTheme.colorScheme.surfaceContainerLow,
            ) {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    var apiKey by remember { mutableStateOf("") }
                    SecretField("OpenAI API Key", apiKey) { apiKey = it }
                    FilledTonalButton(
                        onClick = {
                            onStartLogin(LoginMode.API_KEY, apiKey.trim())
                            apiKey = ""
                        },
                        enabled = apiKey.isNotBlank() && !state.busy && state.codex.login == null,
                        modifier = Modifier.fillMaxWidth(),
                    ) { Text("使用 API Key 登录") }
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun SettingsSubScaffold(
    title: String,
    onBack: () -> Unit,
    trailing: (@Composable () -> Unit)? = null,
    content: @Composable () -> Unit,
) {
    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        contentWindowInsets = WindowInsets.safeDrawing,
        topBar = {
            TopAppBar(
                title = { Text(title, fontWeight = FontWeight.SemiBold) },
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Rounded.ArrowBack, contentDescription = "返回")
                    }
                },
                actions = { trailing?.invoke() },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = MaterialTheme.colorScheme.background),
            )
        },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .consumeWindowInsets(padding)
                .navigationBarsPadding()
                .imePadding()
                .verticalScroll(rememberScrollState())
                .padding(bottom = 28.dp),
        ) {
            content()
        }
    }
}
