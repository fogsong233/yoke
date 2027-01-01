package fogsong.yoke.ui.screens.settings

import fogsong.yoke.control.AiControlScope
import fogsong.yoke.control.ShizukuStatus
import fogsong.yoke.core.CenterPhase
import fogsong.yoke.core.PairingDraft
import fogsong.yoke.core.SettingsSnapshot
import fogsong.yoke.core.accountLabel
import fogsong.yoke.core.changeEffort
import fogsong.yoke.core.diagnosticLines
import fogsong.yoke.core.hostActivity
import fogsong.yoke.core.modelLabel
import fogsong.yoke.core.safeDiagnostic
import fogsong.yoke.core.sharingLabel
import fogsong.yoke.core.switchTo
import fogsong.yoke.runtime.CodexSelection
import fogsong.yoke.runtime.DeviceAuthOutput
import fogsong.yoke.runtime.LoginMode
import fogsong.yoke.ui.CenterFormFields
import fogsong.yoke.ui.SecretField
import fogsong.yoke.ui.SelectionBottomSheet
import fogsong.yoke.ui.SheetOption

import fogsong.yoke.core.UiText
import fogsong.yoke.core.languageTag
import fogsong.yoke.core.switchLanguage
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
import fogsong.yoke.ui.theme.BloomShape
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
import androidx.compose.material.icons.rounded.SwapHoriz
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
import androidx.compose.material3.RadioButton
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
import fogsong.yoke.data.auth.AppearancePrefs
import fogsong.yoke.data.auth.BloomTone
import fogsong.yoke.logic.CenterClient
import fogsong.yoke.data.download.DownloadFileHelper
import fogsong.yoke.data.download.DownloadStore
import fogsong.yoke.data.model.IssuedNodeCredentials
import fogsong.yoke.app.NativeAppContainer
import fogsong.yoke.data.model.RegisteredNode
import fogsong.yoke.data.model.RemoteSettingsSnapshot
import fogsong.yoke.data.auth.ThemeMode
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.graphicsLayer
import fogsong.yoke.ui.components.BloomModelMeter
import fogsong.yoke.ui.components.BloomMoonIcon
import fogsong.yoke.ui.components.BloomPalettePinwheelIcon
import fogsong.yoke.ui.components.BloomPhase
import fogsong.yoke.ui.components.BloomScallopedBadgeShape
import fogsong.yoke.ui.components.BloomSprite
import fogsong.yoke.ui.components.BloomSunIcon
import fogsong.yoke.ui.components.MarkdownView
import fogsong.yoke.ui.components.CircularRevealPulse
import fogsong.yoke.ui.screens.downloads.DownloadsScreen
import fogsong.yoke.ui.screens.settings.RemoteSettingsEditor
import fogsong.yoke.ui.theme.BloomEase
import fogsong.yoke.ui.theme.BloomExpressiveTheme
import fogsong.yoke.ui.theme.LocalBloomColors
import fogsong.yoke.ui.theme.LocalSemanticColors
import fogsong.yoke.ui.theme.SettingsDivider
import fogsong.yoke.ui.theme.SettingsGroupCard
import fogsong.yoke.ui.theme.SettingsIconBadge
import fogsong.yoke.ui.theme.SettingsNavRow
import fogsong.yoke.ui.screens.permissions.AgentPermissionsRow
import fogsong.yoke.ui.theme.SettingsSectionHeader
import fogsong.yoke.ui.theme.SettingsSliderRow
import fogsong.yoke.ui.theme.SettingsSwitchRow
import fogsong.yoke.ui.theme.StatusPill
import java.util.UUID
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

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
    onAiControlScope: (AiControlScope) -> Unit,
    onToggleTrustControl: (Boolean) -> Unit,
    onToggleAllowSelfControl: (Boolean) -> Unit = {},
    onToggleShizukuKeepAlive: (Boolean) -> Unit = {},
    onShizukuAction: () -> Unit = {},
    onToggleShareAudio: (Boolean) -> Unit,
    onAccessibility: () -> Unit,
    onOverlay: () -> Unit,
    onAllFilesAccess: () -> Unit,
    onNotifications: () -> Unit,
    onFullScreenNotifications: (() -> Unit)?,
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
                onCopyCode = { onCopyText(UiText.codex_device_code, it) },
                onSaveModel = onSaveModel,
            )
            SettingsPage.DEVICES -> DevicesSettingsPage(centerClient, onCopyText, onBack)
            SettingsPage.P2P -> P2PSettingsPage(centerClient, onBack)
            SettingsPage.PERMISSIONS -> PermissionsSettingsPage(
                centerClient = centerClient,
                state = nodeState,
                prefs = prefs,
                onUpdatePrefs = onUpdatePrefs,
                developerHint = developerHint,
                onBack = onBack,
                onStopProjection = onStopProjection,
                onAiControlScope = onAiControlScope,
                onToggleTrustControl = onToggleTrustControl,
                onToggleAllowSelfControl = onToggleAllowSelfControl,
                onToggleShizukuKeepAlive = onToggleShizukuKeepAlive,
                onShizukuAction = onShizukuAction,
                onToggleShareAudio = onToggleShareAudio,
                onAccessibility = onAccessibility,
                onOverlay = onOverlay,
                onAllFilesAccess = onAllFilesAccess,
                onNotifications = onNotifications,
                onFullScreenNotifications = onFullScreenNotifications,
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
                title = { Text(UiText.settings, fontWeight = FontWeight.Medium) },
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Rounded.ArrowBack, contentDescription = UiText.back)
                    }
                },
                actions = {
                    IconButton(onClick = onRefresh) {
                        Icon(Icons.Rounded.Refresh, contentDescription = UiText.refresh_status)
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
            SettingsSectionHeader(UiText.personalization)
            SettingsGroupCard {
                SettingsNavRow(
                    icon = Icons.Rounded.Palette,
                    title = UiText.appearance,
                    summary = "${prefs.tone.label} · ${prefs.themeMode.label} · ${prefs.readingSizeSp.toInt()}sp",
                    onClick = { onNavigate(SettingsPage.APPEARANCE) },
                )
            }

            SettingsSectionHeader(UiText.connections_and_accounts)
            SettingsGroupCard {
                val nodeSummary = nodeState?.let {
                    "${it.center.phase.label} · ${it.codex.accountLabel}"
                } ?: UiText.connecting_to_local_node
                SettingsNavRow(
                    icon = Icons.Rounded.AccountCircle,
                    title = UiText.local_node_and_codex,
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
                val onlineHosts = centerState.hosts.count { it.connected }
                SettingsNavRow(
                    icon = Icons.Rounded.Hub,
                    title = UiText.center_and_workspaces,
                    summary = if (onlineHosts > 0) {
                        UiText.configurable_nodes_online(onlineHosts) +
                            (centerState.centerOrigin?.let { " · $it" } ?: "")
                    } else {
                        centerState.centerOrigin ?: UiText.default_model_archiving_and_sign_in_sessions
                    },
                    onClick = { onNavigate(SettingsPage.CENTER_GENERAL) },
                )
                SettingsDivider()
                SettingsNavRow(
                    icon = Icons.Rounded.Devices,
                    title = UiText.device_management,
                    summary = if (centerState.hosts.isNotEmpty()) UiText.devices_online_register_or_revoke(onlineHosts, centerState.hosts.size) else UiText.manage_device_tokens_and_p2p_status,
                    onClick = { onNavigate(SettingsPage.DEVICES) },
                )
                SettingsDivider()
                val p2pReadyHosts = centerState.hosts.count { it.connected && it.peerPool }
                SettingsNavRow(
                    icon = Icons.Rounded.SwapHoriz,
                    title = UiText.p2p_status,
                    summary = when {
                        !centerState.connected -> UiText.offline
                        onlineHosts > 0 -> UiText.p2p_devices_summary(p2pReadyHosts, onlineHosts)
                        else -> UiText.p2p_transfer_hint
                    },
                    onClick = { onNavigate(SettingsPage.P2P) },
                )
            }

            SettingsSectionHeader(UiText.system_and_storage)
            SettingsGroupCard {
                val permSummary = nodeState?.permissions?.let { p ->
                    when {
                        p.projection -> UiText.sharing_screen
                        p.accessibility && p.overlay -> UiText.accessibility_and_floating_controls_are_ready
                        else -> UiText.set_up_screen_sharing_and_permissions
                    }
                } ?: UiText.accessibility_emergency_stop_and_file_access
                SettingsNavRow(
                    icon = Icons.Rounded.Security,
                    title = UiText.permissions,
                    summary = permSummary,
                    onClick = { onNavigate(SettingsPage.PERMISSIONS) },
                )
                SettingsDivider()
                val dlSize = remember(downloads) { DownloadFileHelper.formatBytes(downloadStore.totalCompletedBytes()) }
                SettingsNavRow(
                    icon = Icons.Rounded.Download,
                    title = UiText.downloads,
                    summary = UiText.entries(downloads.size) + if (dlSize.isNotBlank()) " · $dlSize" else "",
                    onClick = { onNavigate(SettingsPage.DOWNLOADS) },
                )
            }

            SettingsSectionHeader(UiText.advanced)
            SettingsGroupCard {
                SettingsNavRow(
                    icon = Icons.Rounded.Tune,
                    title = UiText.diagnostics_and_advanced_settings,
                    summary = UiText.redacted_logs_cache_api_key_and_background,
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
        SettingsSubScaffold(UiText.appearance, onBack) {
            val activity = androidx.compose.ui.platform.LocalContext.current.hostActivity()
            if (activity != null) {
                val tag = activity.languageTag()
                SettingsSectionHeader(UiText.language)
                SettingsGroupCard {
                    Row(Modifier.fillMaxWidth().padding(12.dp), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                        listOf("" to UiText.system, "en" to "English", "zh-Hans" to "简体中文").forEach { (language, title) ->
                            val selected = tag.substringBefore('-') == language.substringBefore('-')
                            Surface(
                                onClick = { if (!selected) activity.switchLanguage(language) },
                                shape = BloomShape(18.dp),
                                color = if (selected) bloom.sel else bloom.soft,
                                modifier = Modifier.weight(1f),
                            ) {
                                Box(Modifier.padding(vertical = 12.dp), contentAlignment = Alignment.Center) {
                                    Text(title, color = if (selected) bloom.selink else bloom.ink, fontSize = 13.sp)
                                }
                            }
                        }
                    }
                }
            }
            SettingsSectionHeader(UiText.theme)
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
                            shape = BloomShape(18.dp),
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

            SettingsSectionHeader(UiText.bloom_palette)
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
                        title = UiText.material_you_dynamic_colors,
                        summary = UiText.use_wallpaper_colors_on_android_12_and,
                        checked = prefs.dynamicColor,
                        onCheckedChange = { checked -> onUpdate { it.copy(dynamicColor = checked) } },
                    )
                }
            }

            SettingsSectionHeader(UiText.reading_and_interaction)
            SettingsGroupCard {
                SettingsSwitchRow(
                    icon = Icons.Rounded.Tune, title = UiText.web_font,
                    summary = if (prefs.webFont) "Google Sans Flex · Bloom" else UiText.system_font,
                    checked = prefs.webFont, onCheckedChange = { enabled -> onUpdate { it.copy(webFont = enabled) } },
                )
                SettingsDivider()
                SettingsSliderRow(
                    icon = Icons.Rounded.Tune,
                    title = UiText.reading_size,
                    valueLabel = "${prefs.readingSizeSp.toInt()}sp",
                    value = prefs.readingSizeSp,
                    valueRange = 13f..18f,
                    steps = 4,
                    onValueChange = { v -> onUpdate { it.copy(readingSizeSp = v) } },
                )
                SettingsDivider()
                SettingsSwitchRow(
                    icon = Icons.Rounded.Layers,
                    title = UiText.compact_spacing,
                    summary = UiText.show_more_messages_on_screen,
                    checked = prefs.compactMode,
                    onCheckedChange = { c -> onUpdate { it.copy(compactMode = c) } },
                )
                SettingsDivider()
                SettingsSwitchRow(
                    icon = Icons.Rounded.Download,
                    title = UiText.follow_streaming_output,
                    summary = UiText.follow_new_replies_when_at_the_bottom,
                    checked = prefs.autoScroll,
                    onCheckedChange = { c -> onUpdate { it.copy(autoScroll = c) } },
                )
            }

            SettingsSectionHeader(UiText.live_bloom_preview)
            Surface(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp),
                shape = BloomShape(28.dp),
                color = bloom.pane,
            ) {
                Column(
                    modifier = Modifier.padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Box(modifier = Modifier.fillMaxWidth(), contentAlignment = Alignment.CenterEnd) {
                        Surface(
                            shape = BloomShape(topStart = 25.dp, topEnd = 25.dp, bottomStart = 25.dp, bottomEnd = 7.dp),
                            color = bloom.sel,
                        ) {
                            Text(
                                text = UiText.bring_the_bloom_style_to_android,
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
                        markdown = UiText.web_demo,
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

    SettingsSubScaffold(UiText.center_and_workspaces, onBack) {
        SettingsSectionHeader(UiText.current_connection)
        SettingsGroupCard {
            val origin = centerState.centerOrigin ?: nodeState?.config?.address?.origin ?: UiText.not_configured
            SettingsNavRow(
                icon = Icons.Rounded.Hub,
                title = UiText.center_address,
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

        SettingsSectionHeader(UiText.session_and_global_actions)
        SettingsGroupCard {
            SettingsNavRow(
                icon = Icons.Rounded.Refresh,
                title = UiText.refresh_model_catalog,
                summary = UiText.discover_available_models_on_online_nodes,
                onClick = {
                    if (centerClient.refreshModels()) statusMsg = UiText.refresh_requested_on_online_nodes
                },
            )
            SettingsDivider()
            SettingsNavRow(
                icon = Icons.AutoMirrored.Rounded.Logout,
                title = UiText.sign_out_of_center,
                summary = UiText.clear_the_session_cookie_on_this_device,
                iconBg = MaterialTheme.colorScheme.errorContainer,
                iconTint = MaterialTheme.colorScheme.onErrorContainer,
                onClick = {
                    scope.launch {
                        centerClient.logout()
                        statusMsg = UiText.signed_out_of_center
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
    SettingsSubScaffold(UiText.local_node_and_codex, onBack, trailing = {
        IconButton(onClick = onRefresh, enabled = state != null) {
            Icon(Icons.Rounded.Refresh, contentDescription = UiText.refresh)
        }
    }) {
        if (state == null) {
            LinearProgressIndicator(Modifier.fillMaxWidth())
            return@SettingsSubScaffold
        }
        val focus = LocalFocusManager.current
        SettingsSectionHeader(UiText.center_pairing)
        Surface(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
            shape = BloomShape(24.dp),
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
                ) { Text(UiText.save_and_reconnect) }
            }
        }

        SettingsSectionHeader(UiText.codex_account_and_default_model)
        val codex = state.codex
        val catalog = codex.catalog
        val selection = state.selection
        val model = catalog.selectedModel(selection)
        var picker by rememberSaveable { mutableStateOf<String?>(null) }

        Surface(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
            shape = BloomShape(24.dp),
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
                                FilledTonalButton(onClick = { onCopyCode(login.code) }) { Text(UiText.copy_device_code) }
                                Button(onClick = { onOpenBrowser(login.url ?: DeviceAuthOutput.VERIFICATION_URL) }) { Text(UiText.open_activation_page) }
                            }
                        } else {
                            LinearProgressIndicator(Modifier.fillMaxWidth())
                            login.url?.let { Button(onClick = { onOpenBrowser(it) }) { Text(UiText.open_browser_to_authorize) } }
                        }
                        TextButton(onClick = onCancelLogin) { Text(UiText.cancel_sign_in) }
                    }
                    catalog.account != null -> {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(catalog.account.email ?: UiText.signed_in, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
                            TextButton(onClick = { onStartLogin(LoginMode.LOGOUT, null) }, enabled = !state.busy) { Text(UiText.sign_out) }
                        }
                    }
                    else -> {
                        Button(onClick = { onStartLogin(LoginMode.CHATGPT, null) }, enabled = !state.busy, modifier = Modifier.fillMaxWidth()) {
                            Text(UiText.sign_in_with_chatgpt_subscription)
                            Spacer(Modifier.width(6.dp))
                            Icon(Icons.AutoMirrored.Rounded.OpenInNew, contentDescription = null, modifier = Modifier.size(16.dp))
                        }
                        FilledTonalButton(onClick = { onStartLogin(LoginMode.DEVICE, null) }, enabled = !state.busy, modifier = Modifier.fillMaxWidth()) {
                            Text(UiText.sign_in_with_device_code)
                        }
                    }
                }
                HorizontalDivider()
                SettingsNavRow(
                    icon = Icons.Rounded.Memory,
                    title = UiText.default_model,
                    summary = catalog.modelLabel(selection),
                    enabled = catalog.models.isNotEmpty(),
                    onClick = { picker = "model" },
                )
                SettingsNavRow(
                    icon = Icons.Rounded.Psychology,
                    title = UiText.reasoning_effort_label,
                    summary = selection.effort?.let(UiText::state) ?: model?.defaultEffort?.let { UiText.auto(UiText.state(it)) } ?: UiText.use_model_default,
                    enabled = !model?.efforts.isNullOrEmpty(),
                    onClick = { picker = "effort" },
                )
            }
        }

        when (picker) {
            "model" -> SelectionBottomSheet(
                title = UiText.default_model,
                options = listOf(SheetOption<String?>(null, UiText.use_codex_default, catalog.defaultModel()?.label)) +
                    catalog.models.map { SheetOption(it.name, it.label, it.name.takeIf { n -> n != it.label }) },
                selected = selection.model,
                onSelect = { onSaveModel(catalog.switchTo(it, selection)) },
                onDismiss = { picker = null },
            )
            "effort" -> SelectionBottomSheet(
                title = UiText.reasoning_effort_label,
                options = listOf(SheetOption<String?>(null, UiText.use_model_default, model?.defaultEffort)) +
                    model?.efforts.orEmpty().map { SheetOption(it, UiText.state(it)) },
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

    SettingsSubScaffold(UiText.device_management, onBack, trailing = {
        IconButton(onClick = ::reload) { Icon(Icons.Rounded.Refresh, contentDescription = UiText.refresh) }
    }) {
        SettingsSectionHeader(UiText.online_nodes(centerState.hosts.size))
        SettingsGroupCard {
            if (centerState.hosts.isEmpty()) {
                Text(UiText.no_devices_connected_to_this_center, modifier = Modifier.padding(16.dp), color = MaterialTheme.colorScheme.onSurfaceVariant)
            } else {
                centerState.hosts.forEachIndexed { i, h ->
                    if (i > 0) SettingsDivider()
                    SettingsNavRow(
                        icon = Icons.Rounded.Computer,
                        title = h.label,
                        summary = buildString {
                            append(h.id)
                            h.metrics?.let { append(" · CPU ${it.cpuUsage.toInt()}%") }
                            if (h.connected) {
                                append(" · ")
                                append(if (h.peerPool) UiText.p2p_ready else UiText.p2p_relay_only)
                            }
                        },
                        trailingBadge = {
                            StatusPill(
                                if (h.connected) UiText.online_label else UiText.offline,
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
            SettingsSectionHeader(UiText.register_a_device_token)
            Surface(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
                shape = BloomShape(24.dp),
                color = MaterialTheme.colorScheme.surfaceContainerLow,
            ) {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    OutlinedTextField(
                        value = newId,
                        onValueChange = { newId = it },
                        label = { Text(UiText.device_id_letters_digits_or) },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    OutlinedTextField(
                        value = newLabel,
                        onValueChange = { newLabel = it },
                        label = { Text(UiText.display_name_optional) },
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
                        Text(UiText.generate_credentials)
                    }
                    issued?.let { creds ->
                        Surface(shape = BloomShape(14.dp), color = MaterialTheme.colorScheme.surfaceContainerHigh) {
                            Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                Text(UiText.credentials_issued_shown_only_once, style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary)
                                Text(UiText.id(creds.id), fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall)
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    FilledTonalButton(onClick = { onCopy(UiText.device_id, creds.id) }) { Text(UiText.copy_id) }
                                    FilledTonalButton(onClick = { onCopy(UiText.node_token, creds.token) }) { Text(UiText.copy_token) }
                                }
                            }
                        }
                    }
                }
            }

            nodes?.takeIf { it.isNotEmpty() }?.let { list ->
                SettingsSectionHeader(UiText.registered_credentials(list.size))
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
                                    Icon(Icons.Rounded.Delete, contentDescription = UiText.revoke, tint = MaterialTheme.colorScheme.error)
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
            title = { Text(UiText.revoke_label(target)) },
            text = { Text(UiText.the_token_will_stop_working_immediately_register) },
            confirmButton = {
                TextButton(onClick = {
                    confirmRevoke = null
                    scope.launch {
                        centerClient.revokeNode(target).onSuccess { reload() }.onFailure { error = it.message }
                    }
                }) { Text(UiText.confirm_revocation, color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = { TextButton(onClick = { confirmRevoke = null }) { Text(UiText.cancel) } },
        )
    }
}

@Composable
private fun P2PSettingsPage(
    centerClient: CenterClient,
    onBack: () -> Unit,
) {
    val semantic = LocalSemanticColors.current
    val centerState by centerClient.state.collectAsState()
    val workspaces = remember(centerState.workspaces) {
        centerState.workspaces.filter { !it.isArchived }
    }
    var selectedWorkspaceId by remember { mutableStateOf<String?>(null) }
    var showWorkspacePicker by remember { mutableStateOf(false) }

    val activeWorkspace = remember(workspaces, selectedWorkspaceId) {
        workspaces.firstOrNull { it.id == selectedWorkspaceId } ?: workspaces.firstOrNull()
    }
    val workspaceHost = activeWorkspace?.let { centerState.hostById(it.hostId) }
    val workspaceOnline = centerState.connected && workspaceHost?.connected == true

    SettingsSubScaffold(UiText.p2p_status, onBack) {
        SettingsSectionHeader(UiText.p2p_center_connection)
        SettingsGroupCard {
            SettingsNavRow(
                icon = Icons.Rounded.Hub,
                title = if (centerState.managedCenter) UiText.p2p_managed_center else UiText.p2p_self_hosted_center,
                summary = (centerState.centerOrigin ?: UiText.not_configured) + " · " + UiText.p2p_webrtc_ready,
                trailingBadge = {
                    StatusPill(
                        if (centerState.connected) UiText.online_label else UiText.offline,
                        if (centerState.connected) semantic.successContainer else MaterialTheme.colorScheme.surfaceContainerHighest,
                        if (centerState.connected) semantic.success else MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                },
                enabled = false,
                onClick = {},
            )
        }

        SettingsSectionHeader(UiText.p2p_active_workspace)
        SettingsGroupCard {
            if (activeWorkspace == null) {
                Text(
                    UiText.p2p_no_workspaces,
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(16.dp),
                )
            } else {
                val hostLabel = workspaceHost?.label ?: activeWorkspace.hostId
                SettingsNavRow(
                    icon = Icons.Rounded.Layers,
                    title = activeWorkspace.name,
                    summary = hostLabel,
                    enabled = workspaces.size > 1,
                    onClick = { showWorkspacePicker = true },
                )
                SettingsDivider()
                val wsP2pSummary = buildString {
                    append(
                        when {
                            !workspaceOnline -> UiText.p2p_node_offline
                            workspaceHost?.peerPool == true -> UiText.p2p_ready
                            else -> UiText.p2p_relay_only
                        },
                    )
                    if (workspaceOnline && workspaceHost?.peerMedia == true) {
                        append(" · ")
                        append(UiText.p2p_media_ready)
                    }
                }
                SettingsNavRow(
                    icon = Icons.Rounded.SwapHoriz,
                    title = hostLabel,
                    summary = wsP2pSummary,
                    trailingBadge = {
                        StatusPill(
                            if (workspaceOnline) UiText.p2p_node_online else UiText.p2p_node_offline,
                            if (workspaceOnline) semantic.successContainer else MaterialTheme.colorScheme.surfaceContainerHighest,
                            if (workspaceOnline) semantic.success else MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    },
                    enabled = false,
                    onClick = {},
                )
            }
        }
        Text(
            UiText.p2p_transfer_hint,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(horizontal = 20.dp, vertical = 8.dp),
        )

        SettingsSectionHeader(UiText.p2p_devices_section)
        SettingsGroupCard {
            if (centerState.hosts.isEmpty()) {
                Text(
                    UiText.no_devices_connected_to_this_center,
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(16.dp),
                )
            } else {
                centerState.hosts.forEachIndexed { idx, h ->
                    if (idx > 0) SettingsDivider()
                    val statusSummary = buildString {
                        append(h.id)
                        if (h.connected) {
                            append(" · ")
                            append(if (h.peerPool) UiText.p2p_ready else UiText.p2p_relay_only)
                            if (h.peerMedia) {
                                append(" · ")
                                append(UiText.p2p_media_ready)
                            }
                        } else {
                            append(" · ")
                            append(UiText.offline)
                        }
                    }
                    SettingsNavRow(
                        icon = Icons.Rounded.Computer,
                        title = h.label,
                        summary = statusSummary,
                        trailingBadge = {
                            val badgeReady = h.connected && h.peerPool
                            StatusPill(
                                when {
                                    !h.connected -> UiText.offline
                                    h.peerPool -> UiText.p2p_ready
                                    else -> UiText.p2p_relay_only
                                },
                                if (badgeReady) semantic.successContainer else MaterialTheme.colorScheme.surfaceContainerHighest,
                                if (badgeReady) semantic.success else MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        },
                        enabled = false,
                        onClick = {},
                    )
                }
            }
        }
    }

    if (showWorkspacePicker && activeWorkspace != null) {
        SelectionBottomSheet(
            title = UiText.p2p_active_workspace,
            options = workspaces.map { ws ->
                val hostLabel = centerState.hostById(ws.hostId)?.label ?: ws.hostId
                SheetOption(ws.id, ws.name, hostLabel)
            },
            selected = activeWorkspace.id,
            onSelect = { selectedWorkspaceId = it },
            onDismiss = { showWorkspacePicker = false },
        )
    }
}

@Composable
private fun PermissionsSettingsPage(
    centerClient: CenterClient,
    state: SettingsSnapshot?,
    prefs: AppearancePrefs,
    onUpdatePrefs: ((AppearancePrefs) -> AppearancePrefs) -> Unit,
    developerHint: String?,
    onBack: () -> Unit,
    onStopProjection: () -> Unit,
    onAiControlScope: (AiControlScope) -> Unit,
    onToggleTrustControl: (Boolean) -> Unit,
    onToggleAllowSelfControl: (Boolean) -> Unit,
    onToggleShizukuKeepAlive: (Boolean) -> Unit,
    onShizukuAction: () -> Unit,
    onToggleShareAudio: (Boolean) -> Unit,
    onAccessibility: () -> Unit,
    onOverlay: () -> Unit,
    onAllFilesAccess: () -> Unit,
    onNotifications: () -> Unit,
    onFullScreenNotifications: (() -> Unit)?,
    onBattery: () -> Unit,
    onDeveloperOptions: () -> Unit,
) {
    val permissions = state?.permissions
    val audioSupported = Build.VERSION.SDK_INT >= 29
    var chooseAiScope by remember { mutableStateOf(false) }
    SettingsSubScaffold(UiText.permissions, onBack) {
        AgentPermissionsRow(centerClient)
        SettingsSectionHeader(UiText.live_control)
        SettingsGroupCard {
            SettingsSwitchRow(
                icon = Icons.Rounded.Computer,
                title = UiText.auto_takeover_remote,
                summary = UiText.auto_takeover_remote_summary,
                checked = prefs.autoTakeoverRemote,
                onCheckedChange = { enabled -> onUpdatePrefs { it.copy(autoTakeoverRemote = enabled) } },
            )
            if (permissions != null) {
                SettingsDivider()
                SettingsNavRow(
                    icon = Icons.Rounded.Cast,
                    title = UiText.screen_sharing,
                    summary = permissions.sharingLabel,
                    trailingBadge = if (permissions.projection) {
                        {
                            Button(
                                onClick = onStopProjection,
                                colors = ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.error),
                                contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
                            ) { Text(UiText.stop) }
                        }
                    } else null,
                    enabled = false,
                    onClick = {},
                )
                SettingsDivider()
                SettingsNavRow(
                    icon = Icons.Rounded.AutoAwesome,
                    title = UiText.ai_control_scope,
                    summary = UiText.aiScope(state.aiControlScope),
                    onClick = { chooseAiScope = true },
                )
                SettingsDivider()
                SettingsSwitchRow(
                    icon = Icons.Rounded.VerifiedUser,
                    title = UiText.allow_direct_remote_control_from_the_paired,
                    summary = if (state.trustCenterControl)
                        UiText.signed_in_web_users_can_control_this
                    else
                        UiText.off_by_default_enable_to_skip_the,
                    checked = state.trustCenterControl,
                    onCheckedChange = onToggleTrustControl,
                )
                SettingsDivider()
                SettingsSwitchRow(
                    icon = Icons.Rounded.Mic,
                    title = UiText.share_system_audio,
                    summary = when {
                        !audioSupported -> UiText.requires_android_10_or_later_sending_video
                        state.shareSystemAudio && permissions.audioCapture -> UiText.sending_playback_audio_over_webrtc_the_microphone
                        state.shareSystemAudio -> UiText.audio_permission_denied_sharing_video_only_label
                        else -> UiText.off_by_default_only_playback_audio_is
                    },
                    checked = audioSupported && state.shareSystemAudio,
                    enabled = audioSupported,
                    onCheckedChange = onToggleShareAudio,
                )
                SettingsDivider()
                SettingsSwitchRow(
                    icon = Icons.Rounded.Security,
                    title = UiText.allow_agent_control_self,
                    summary = if (state.allowAgentControlSelf)
                        UiText.allow_agent_control_self_on
                    else
                        UiText.allow_agent_control_self_off,
                    checked = state.allowAgentControlSelf,
                    onCheckedChange = onToggleAllowSelfControl,
                )
                SettingsDivider()
                SettingsNavRow(
                    icon = Icons.Rounded.AccessibilityNew,
                    title = UiText.accessibility_service,
                    summary = when {
                        permissions.accessibility -> UiText.enabled
                        permissions.accessibilityConfigured -> UiText.accessibility_pending
                        else -> UiText.disabled
                    },
                    onClick = onAccessibility,
                )
                SettingsDivider()
                SettingsNavRow(
                    icon = Icons.Rounded.Tune,
                    title = UiText.shizuku_service,
                    summary = when {
                        permissions.writeSecureSettings && permissions.shizukuStatus == ShizukuStatus.AUTHORIZED ->
                            UiText.shizuku_authorized_secure
                        permissions.shizukuStatus == ShizukuStatus.AUTHORIZED ->
                            UiText.shizuku_authorized
                        permissions.shizukuStatus == ShizukuStatus.PERMISSION_REQUIRED ->
                            UiText.shizuku_permission_required
                        permissions.shizukuStatus == ShizukuStatus.NOT_RUNNING ->
                            UiText.shizuku_not_running
                        else -> UiText.shizuku_not_installed
                    },
                    trailingBadge = when (permissions.shizukuStatus) {
                        ShizukuStatus.PERMISSION_REQUIRED -> {
                            {
                                FilledTonalButton(
                                    onClick = onShizukuAction,
                                    contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
                                ) { Text(UiText.shizuku_authorize_action) }
                            }
                        }
                        ShizukuStatus.AUTHORIZED -> {
                            {
                                FilledTonalButton(
                                    onClick = onShizukuAction,
                                    contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
                                ) { Text(UiText.shizuku_restore_action) }
                            }
                        }
                        else -> null
                    },
                    onClick = onShizukuAction,
                )
                SettingsDivider()
                SettingsSwitchRow(
                    icon = Icons.Rounded.Refresh,
                    title = UiText.shizuku_keep_alive,
                    summary = UiText.shizuku_keep_alive_summary,
                    checked = state.shizukuKeepAlive,
                    onCheckedChange = onToggleShizukuKeepAlive,
                )
                SettingsDivider()
                SettingsNavRow(
                    icon = Icons.Rounded.Layers,
                    title = UiText.floating_emergency_stop,
                    summary = if (permissions.overlay) UiText.enabled else UiText.disabled,
                    onClick = onOverlay,
                )
            }
        }
        if (permissions == null) {
            LinearProgressIndicator(Modifier.fillMaxWidth().padding(top = 12.dp))
            return@SettingsSubScaffold
        }
        SettingsSectionHeader(UiText.files_notifications_and_background)
        SettingsGroupCard {
            SettingsNavRow(
                icon = Icons.Rounded.FolderOpen,
                title = UiText.all_files_access,
                summary = if (permissions.allFilesAccess) UiText.enabled else UiText.disabled,
                onClick = onAllFilesAccess,
            )
            SettingsDivider()
            SettingsNavRow(
                icon = Icons.Rounded.Notifications,
                title = UiText.notification_permission,
                summary = if (permissions.notifications) UiText.enabled else UiText.disabled,
                onClick = onNotifications,
            )
            if (onFullScreenNotifications != null) {
                SettingsDivider()
                SettingsNavRow(
                    icon = Icons.Rounded.Notifications,
                    title = UiText.remote_full_screen_alerts,
                    onClick = onFullScreenNotifications,
                )
            }
            SettingsDivider()
            SettingsNavRow(
                icon = Icons.Rounded.BatteryChargingFull,
                title = UiText.battery_optimization_exemption,
                summary = if (permissions.batteryExempt) UiText.exempt else UiText.not_exempt,
                onClick = onBattery,
            )
            if (developerHint != null) {
                SettingsDivider()
                SettingsNavRow(
                    icon = Icons.Rounded.DeveloperMode,
                    title = UiText.disable_child_process_restrictions,
                    summary = when (permissions.childProcessUnrestricted) {
                        true -> UiText.restrictions_disabled
                        false -> UiText.restricted
                        null -> UiText.check_in_developer_options
                    },
                    onClick = onDeveloperOptions,
                )
            }
        }
    }
    if (chooseAiScope && state != null) {
        val colors = LocalBloomColors.current
        var scope by remember(state.aiControlScope) { mutableStateOf(state.aiControlScope) }
        AlertDialog(
            onDismissRequest = { chooseAiScope = false },
            shape = BloomShape(30.dp), containerColor = colors.pane,
            title = { Text(UiText.ai_control_scope, color = colors.strong) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    for (choice in AiControlScope.entries) {
                        val selected = choice == scope
                        Surface(onClick = { scope = choice }, shape = BloomShape(20.dp),
                            color = if (selected) colors.accent else colors.soft,
                            contentColor = if (selected) colors.on else colors.ink) {
                            Row(Modifier.fillMaxWidth().padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
                                Text(UiText.aiScope(choice), Modifier.weight(1f))
                                if (selected) Text("✓")
                            }
                        }
                    }
                    Text(if (scope == AiControlScope.ALWAYS_ALLOW) UiText.ai_control_automatic else UiText.ai_control_confirm_each_time,
                        color = colors.dim, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(8.dp))
                }
            },
            confirmButton = {
                TextButton(onClick = {
                    chooseAiScope = false
                    onAiControlScope(scope)
                }) { Text(UiText.save_changes) }
            },
            dismissButton = { TextButton(onClick = { chooseAiScope = false }) { Text(UiText.cancel) } },
        )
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
    SettingsSubScaffold(UiText.diagnostics_and_advanced_settings, onBack) {
        SettingsSectionHeader(UiText.storage_and_maintenance)
        SettingsGroupCard {
            SettingsNavRow(
                icon = Icons.Rounded.CleaningServices,
                title = UiText.clear_image_cache,
                summary = UiText.remove_cached_thumbnails_and_original_images,
                onClick = onClearImageCache,
            )
            SettingsDivider()
            SettingsNavRow(
                icon = Icons.Rounded.BatteryChargingFull,
                title = UiText.battery_optimization,
                summary = UiText.reduce_background_service_interruptions,
                onClick = onBattery,
            )
            if (developerHint != null) {
                SettingsDivider()
                SettingsNavRow(
                    icon = Icons.Rounded.DeveloperMode,
                    title = UiText.developer_options,
                    summary = developerHint,
                    onClick = onDeveloperOptions,
                )
            }
        }

        if (state != null) {
            val lines = remember(state) { state.diagnosticLines() }
            SettingsSectionHeader(UiText.redacted_diagnostics)
            Surface(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
                shape = BloomShape(24.dp),
                color = MaterialTheme.colorScheme.surfaceContainerLow,
            ) {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(if (lines.isEmpty()) UiText.no_logs_yet else UiText.entries_label(lines.size), Modifier.weight(1f), style = MaterialTheme.typography.labelLarge)
                        if (lines.isNotEmpty()) {
                            TextButton(onClick = { onCopyDiagnostics(lines) }) {
                                Icon(Icons.Rounded.ContentCopy, contentDescription = null, modifier = Modifier.size(16.dp))
                                Spacer(Modifier.width(4.dp))
                                Text(UiText.copy)
                            }
                        }
                    }
                    if (lines.isNotEmpty()) {
                        Surface(shape = BloomShape(12.dp), color = MaterialTheme.colorScheme.surfaceContainer) {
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

            SettingsSectionHeader(UiText.openai_api_key_sign_in)
            Surface(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
                shape = BloomShape(24.dp),
                color = MaterialTheme.colorScheme.surfaceContainerLow,
            ) {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    var apiKey by remember { mutableStateOf("") }
                    SecretField(UiText.openai_api_key, apiKey) { apiKey = it }
                    FilledTonalButton(
                        onClick = {
                            onStartLogin(LoginMode.API_KEY, apiKey.trim())
                            apiKey = ""
                        },
                        enabled = apiKey.isNotBlank() && !state.busy && state.codex.login == null,
                        modifier = Modifier.fillMaxWidth(),
                    ) { Text(UiText.sign_in_with_api_key) }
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
                        Icon(Icons.AutoMirrored.Rounded.ArrowBack, contentDescription = UiText.back)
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
