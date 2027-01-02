package fogsong.yoke

import fogsong.yoke.control.LeaseHolder
import fogsong.yoke.control.ScreenPrompt
import fogsong.yoke.control.ScreenPromptCard
import fogsong.yoke.core.CenterAddress
import fogsong.yoke.core.NodeIpc
import fogsong.yoke.core.RECOMMENDED_CENTER
import fogsong.yoke.core.UiText
import fogsong.yoke.core.json
import fogsong.yoke.ui.CenterFormFields
import fogsong.yoke.ui.PAIRING_HINT
import fogsong.yoke.ui.SectionCard
import fogsong.yoke.ui.configureImmersiveEdgeToEdge

import android.content.ComponentName
import android.content.Intent
import android.content.ServiceConnection
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.Message
import android.os.Messenger
import android.os.ParcelFileDescriptor
import android.os.RemoteException
import android.os.SystemClock
import android.view.WindowManager
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import fogsong.yoke.ui.components.YokeLogo
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Hub
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material3.Button
import fogsong.yoke.ui.screens.drawer.BloomDrawerState
import fogsong.yoke.ui.screens.drawer.DrawerMode
import fogsong.yoke.ui.screens.drawer.rememberRotaryDrawerController
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import fogsong.yoke.ui.screens.main.DualStageWorkspaceLayout
import fogsong.yoke.ui.screens.stage.DualStageFace
import fogsong.yoke.ui.screens.stage.SharedPrefsStageSideStore
import fogsong.yoke.ui.screens.stage.StagePane
import fogsong.yoke.ui.screens.stage.StageSide
import fogsong.yoke.ui.screens.stage.StageStateController
import fogsong.yoke.ui.screens.stage.StageStore
import fogsong.yoke.ui.screens.permissions.PermissionPrompt
import fogsong.yoke.ui.screens.stage.StageTab
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModelProvider
import fogsong.yoke.app.NativeAppContainer
import fogsong.yoke.app.singleViewModelFactory
import fogsong.yoke.data.model.resolveViewTitle
import fogsong.yoke.logic.FileTargetResolver
import fogsong.yoke.logic.ResolvedFileTarget
import fogsong.yoke.logic.markdown.FileRefMatcher
import fogsong.yoke.logic.markdown.ParsedFileRef
import fogsong.yoke.ui.screens.main.MainViewModel
import fogsong.yoke.ui.screens.main.CreationTarget
import fogsong.yoke.ui.screens.chat.ChatScreen
import fogsong.yoke.ui.screens.chat.HighlightTarget
import fogsong.yoke.ui.screens.drawer.DrawerSessionCache
import fogsong.yoke.ui.screens.drawer.WorkspaceDrawerSheet
import fogsong.yoke.ui.components.BloomLookSheet
import fogsong.yoke.ui.components.CenterLoginScreen
import fogsong.yoke.ui.components.NewChatDialog
import fogsong.yoke.ui.components.NewProjectDialog
import fogsong.yoke.ui.theme.BloomExpressiveTheme
import java.util.UUID
import kotlinx.coroutines.launch
import org.json.JSONObject

internal class MainActivity : ComponentActivity() {
    private data class ConsentPrompt(val pageId: String, val details: ScreenPrompt)

    private val main = Handler(Looper.getMainLooper())
    private val reconnect = Runnable(::bindNode)
    private val app by lazy { NativeAppContainer.get(this) }
    private val viewModel by lazy {
        ViewModelProvider(
            this,
            singleViewModelFactory { MainViewModel(app.appearanceStore, app.centerClient, app.downloadStore) },
        )[MainViewModel::class.java]
    }
    private val appearanceStore get() = app.appearanceStore
    private val centerClient get() = app.centerClient
    private val downloadStore get() = app.downloadStore
    private val imageLoader get() = app.imageLoader

    private var connection: NodeConnection? = null
    private var closing = false
    private var currentToast: Toast? = null
    private var resumed = false
    private var nodeReady by mutableStateOf(false)
    private var hostId by mutableStateOf<String?>(null)
    private var deviceName by mutableStateOf("Android")
    private var centerAddress by mutableStateOf<CenterAddress?>(null)
    private var consentPrompt by mutableStateOf<ConsentPrompt?>(null)
    private var activePageId: String? = null
    private var pageLifetime: ParcelFileDescriptor? = null
    private val expireConsent = Runnable { dismissConsent(allowed = false) }

    private inner class NodeConnection : ServiceConnection {
        val reply = Messenger(Handler(main.looper) { if (connection === this) receive(it) else true })
        var service: Messenger? = null

        override fun onServiceConnected(name: ComponentName, binder: IBinder) {
            if (connection !== this) return
            service = Messenger(binder)
            send(NodeIpc.DESCRIBE)
        }

        override fun onServiceDisconnected(name: ComponentName) = dropBinding(this)
        override fun onBindingDied(name: ComponentName) = dropBinding(this)
        override fun onNullBinding(name: ComponentName) = dropBinding(this)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        configureImmersiveEdgeToEdge(this)
        window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                when {
                    consentPrompt != null -> dismissConsent(allowed = false)
                    viewModel.popRoute() -> Unit
                    else -> {
                        isEnabled = false
                        onBackPressedDispatcher.onBackPressed()
                        isEnabled = true
                    }
                }
            }
        })

        setContent {
            val prefs by viewModel.appearance.collectAsState()
            val centerState by viewModel.centerState.collectAsState()
            val downloads by viewModel.downloads.collectAsState()
            val uiState by viewModel.uiState.collectAsState()
            val activeWorkspaceId = uiState.activeWorkspaceId
            val route = uiState.route
            val drawerState = remember { BloomDrawerState() }
            val snackbarHost = remember { SnackbarHostState() }
            val scope = rememberCoroutineScope()

            var draftText by remember(activeWorkspaceId) {
                mutableStateOf(viewModel.draftFor(activeWorkspaceId))
            }

            // Pick initial workspace automatically when init arrives
            LaunchedEffect(centerState.initialized, centerState.workspaces, centerState.connected, centerState.lastError) {
                viewModel.onCenterInitialized(centerState)
            }

            // Load messages for active workspace when opened or reconnected
            val currentWs = centerState.workspaceById(activeWorkspaceId)
            LaunchedEffect(activeWorkspaceId, centerState.connected, centerState.initialized, currentWs?.messagesLoaded) {
                val id = activeWorkspaceId ?: return@LaunchedEffect
                if (centerState.connected && centerState.initialized && currentWs != null && !currentWs.messagesLoaded) {
                    centerClient.loadMessages(id)
                    centerClient.markSeen(id)
                }
            }
            LaunchedEffect(centerState.initCount, activeWorkspaceId) {
                val id = activeWorkspaceId ?: return@LaunchedEffect
                if (centerState.initCount > 1 && centerState.connected && currentWs != null && currentWs.unread > 0) {
                    centerClient.markSeen(id)
                }
            }

            // Surface errors in snackbar
            LaunchedEffect(centerState.lastError) {
                centerState.lastError?.let { err ->
                    snackbarHost.showSnackbar(err)
                    centerClient.clearError()
                }
            }

            // Keep credentials, pairing and consent screens out of screen capture
            LaunchedEffect(nodeReady, centerAddress, consentPrompt, centerState.authRequired) {
                val secure = (nodeReady && centerAddress == null) || consentPrompt != null || centerState.authRequired
                if (secure) window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
                else window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
            }

            BloomExpressiveTheme(prefs = prefs) {
                Box(modifier = Modifier.fillMaxSize()) {
                    when {
                        !nodeReady -> {
                            Surface(modifier = Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                                Box(Modifier.fillMaxSize().systemBarsPadding(), contentAlignment = Alignment.Center) {
                                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                                        YokeLogo(Modifier.width(70.dp).height(56.dp))
                                        Spacer(Modifier.height(14.dp))
                                        Text(UiText.starting_yoke, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                    }
                                }
                            }
                        }
                        centerAddress == null -> {
                            NativeSetupScreen(
                                hostId = hostId,
                                initialName = deviceName,
                                onSaveCenter = { payload ->
                                    if (!send(NodeIpc.SETTINGS_SAVE_CENTER) { putString("text", payload.toString()) }) {
                                        toast(UiText.starting_local_node_try_again_shortly)
                                    }
                                },
                                onOpenSettings = { openSettings() },
                            )
                        }
                        centerState.authRequired -> {
                            val origin = centerAddress!!.origin
                            val passwords = remember(origin) { fogsong.yoke.data.auth.PanelPasswords(applicationContext, origin) }
                            CenterLoginScreen(
                                passwords = passwords,
                                checking = centerState.authChecking,
                                error = centerState.authError,
                                onLogin = { pass, user, save ->
                                    scope.launch {
                                        centerClient.login(pass, user, origin, passwords.takeIf { save }) {
                                            toast(UiText.panel_password_failed)
                                        }
                                    }
                                },
                                onOpenSettings = { openSettings() },
                            )
                        }
                        else -> {
                            val pdfStudyStore = remember(applicationContext) {
                                fogsong.yoke.data.cache.PdfStudyStore.get(applicationContext)
                            }
                            LaunchedEffect(currentWs?.id, currentWs?.messages) {
                                val ws = currentWs ?: return@LaunchedEffect
                                pdfStudyStore.bindPendingMarkers(ws.id, ws.messages)
                            }
                            var showLookSheet by remember { mutableStateOf(false) }
                            var highlight by remember { mutableStateOf<HighlightTarget?>(null) }
                            LaunchedEffect(activeWorkspaceId) {
                                if (highlight?.messageFor(activeWorkspaceId) == null) highlight = null
                            }
                            var drawerGesturesBlocked by remember { mutableStateOf(false) }
                            val rotaryController = rememberRotaryDrawerController()
                            val drawerSessionCache = remember { DrawerSessionCache() }
                            val stageStore = remember(centerAddress?.origin) {
                                StageStore(applicationContext, requireNotNull(centerAddress).origin)
                            }
                            val stageController = remember(stageStore) {
                                StageStateController(SharedPrefsStageSideStore.create(applicationContext), stageStore.load())
                            }
                            val stageSnapshot by stageController.snapshot.collectAsState()
                            LaunchedEffect(stageController) {
                                stageController.snapshot.collect { stageStore.save(it) }
                            }
                            val activeStageState = remember(stageSnapshot, activeWorkspaceId) {
                                stageController.stateFor(activeWorkspaceId)
                            }
                            val activePluginState = currentWs?.let { centerState.pluginStates[it.id] }
                            val activePluginTitle = currentWs?.let {
                                activePluginState.resolveViewTitle(it.view?.viewId, it.name)
                            }
                            val isStandaloneWs = currentWs?.view?.mode == "standalone"

                            // Automatically register plugin views on the conversation's Stage.
                            LaunchedEffect(currentWs?.id, currentWs?.view, activePluginTitle) {
                                if (currentWs != null && currentWs.view != null) {
                                    stageController.syncPluginView(currentWs, activePluginTitle ?: currentWs.name)
                                }
                            }

                            fun openStageTabAndCloseDrawer(tab: StageTab, isTablet: Boolean) {
                                stageController.openTab(activeWorkspaceId, tab, focusStageOnMobile = true)
                                if (!isTablet) {
                                    scope.launch { drawerState.close() }
                                }
                            }

                            fun openResolvedFile(ref: ParsedFileRef, sourceWorkspaceId: String?) {
                                if (!FileRefMatcher.canOpenFile(ref.path)) return
                                when (val target = FileTargetResolver.resolve(ref, sourceWorkspaceId, centerState)) {
                                    is ResolvedFileTarget.Open -> {
                                        stageController.openTab(
                                            activeWorkspaceId,
                                            StageTab.File(
                                                rootId = target.rootId,
                                                rootName = target.rootName,
                                                path = target.path,
                                                isProject = target.isProject,
                                                line = target.line,
                                                endLine = target.endLine,
                                            ),
                                            focusStageOnMobile = true,
                                        )
                                    }
                                    is ResolvedFileTarget.Unavailable -> {
                                        toast(target.reason)
                                    }
                                }
                            }

                            fun openResolvedFile(rawRef: String, sourceWorkspaceId: String?) =
                                openResolvedFile(FileRefMatcher.parseTarget(rawRef), sourceWorkspaceId)

                            DualStageWorkspaceLayout(
                                hasStage = activeStageState.hasTabs,
                                standalone = isStandaloneWs,
                                stageSide = activeStageState.stageSide,
                                stageMaximized = activeStageState.maximized,
                                mobileFace = activeStageState.mobileFace,
                                onMobileFaceChange = { face ->
                                    stageController.setMobileFace(activeWorkspaceId, face)
                                },
                                drawerState = drawerState,
                                rotaryController = rotaryController,
                                gesturesEnabled = !drawerGesturesBlocked &&
                                    !showLookSheet && !uiState.showNewChat && !uiState.showNewProject,
                                drawerContent = { closeDrawer, isTablet ->
                                    WorkspaceDrawerSheet(
                                        state = centerState,
                                        activeWorkspaceId = activeWorkspaceId,
                                        downloads = downloads,
                                        rotaryController = rotaryController,
                                        sessionCache = drawerSessionCache,
                                        centerClient = centerClient,
                                        downloadStore = downloadStore,
                                        activeStageFilePath = (activeStageState.activeTab as? StageTab.File)
                                            ?.takeIf { !it.isProject && !it.deviceBrowser && it.rootId == activeWorkspaceId }
                                            ?.path,
                                        activeStageDiffPath = (activeStageState.activeTab as? StageTab.Diff)
                                            ?.takeIf { it.workspaceId == activeWorkspaceId }
                                            ?.file?.path,
                                        onSelectWorkspace = { id ->
                                            viewModel.selectWorkspace(id)
                                            if (!isTablet) scope.launch { drawerState.close() }
                                        },
                                        onJumpToMessage = { wsId, msgId ->
                                            viewModel.selectWorkspace(wsId)
                                            highlight = HighlightTarget(wsId, msgId)
                                            stageController.setMobileFace(wsId, DualStageFace.CHAT)
                                            if (!isTablet) scope.launch { drawerState.close() }
                                        },
                                        onNewChat = { projectId ->
                                            viewModel.openNewChat(projectId)
                                            if (!isTablet) scope.launch { drawerState.close() }
                                        },
                                        onNewFolder = { start ->
                                            viewModel.openFolder(start)
                                            if (!isTablet) scope.launch { drawerState.close() }
                                        },
                                        onNewProject = {
                                            viewModel.openNewProject()
                                            if (!isTablet) scope.launch { drawerState.close() }
                                        },
                                        onSearchServer = centerClient::searchServer,
                                        onOpenAppearance = {
                                            showLookSheet = true
                                        },
                                        onCloseDrawer = closeDrawer,
                                        onOpenSurfaces = {
                                            rotaryController.selectMode(DrawerMode.DEVICES)
                                        },
                                        onOpenSettings = {
                                            if (!isTablet) scope.launch { drawerState.close() }
                                            openSettings()
                                        },
                                        onOpenBoard = { pid ->
                                            val projName = centerState.projectById(pid)?.name ?: UiText.project_board
                                            openStageTabAndCloseDrawer(StageTab.Board(pid, projName), isTablet)
                                        },
                                        onOpenStageFile = { wsId, wsName, path ->
                                            openStageTabAndCloseDrawer(StageTab.File(wsId, wsName, path), isTablet)
                                        },
                                        onOpenStageDiff = { wsId, file, against ->
                                            openStageTabAndCloseDrawer(StageTab.Diff(wsId, file, against), isTablet)
                                        },
                                        onOpenStageScreen = { surface ->
                                            openStageTabAndCloseDrawer(StageTab.Screen.fromSurface(surface), isTablet)
                                        },
                                        onOpenStageDeviceRoot = { root ->
                                            openStageTabAndCloseDrawer(
                                                StageTab.File(
                                                    rootId = root.id,
                                                    rootName = root.name,
                                                    path = root.path,
                                                    isProject = root.project,
                                                    deviceBrowser = root.device,
                                                    title = root.name,
                                                ),
                                                isTablet,
                                            )
                                        },
                                        onPurgeArchived = { centerClient.purgeArchived(it) },
                                        onRenameProject = centerClient::renameProject,
                                        onBindProjectFolder = { pid, path ->
                                            if (centerClient.bindProjectFolder(pid, path)) {
                                                toast(UiText.bind_folder_requested)
                                            }
                                        },
                                        onEditProjectFolder = { pid, host, path, add ->
                                            centerClient.editProjectFolder(pid, host, path, add)
                                        },
                                        onListDirs = { prefix, hId -> centerClient.listDirs(prefix, hId) },
                                        onArchiveProject = centerClient::archiveProject,
                                        onDeleteProject = centerClient::deleteProject,
                                        onArchiveWorkspace = centerClient::archiveWorkspace,
                                        onRestoreWorkspace = centerClient::unarchiveWorkspace,
                                        onDeleteWorkspace = centerClient::deleteWorkspace,
                                        onSetReporting = centerClient::setReporting,
                                        onSetDefaultAccount = { acc -> centerClient.setDefaultAccount(acc, currentWs?.hostId) },
                                    )
                                },
                                chatContent = { openDrawer, _ ->
                                    ChatScreen(
                                        state = centerState,
                                        workspace = currentWs,
                                        prefs = prefs,
                                        imageLoader = imageLoader,
                                        draftText = draftText,
                                        onDraftSubmitted = {
                                            activeWorkspaceId?.let { pdfStudyStore.commitPendingAsks(it, draftText) }
                                            draftText = ""
                                        },
                                        recipientFor = viewModel::recipientFor,
                                        saveRecipient = viewModel::saveRecipient,
                                        highlightTarget = highlight,
                                        onClearHighlight = { highlight = null },
                                        onDraftChange = { next ->
                                            if (next.isBlank()) activeWorkspaceId?.let(pdfStudyStore::clearPendingAsks)
                                            draftText = next
                                            viewModel.saveDraft(activeWorkspaceId, next)
                                        },
                                        onOpenDrawer = openDrawer,
                                        onOpenBoard = { pid ->
                                            val projName = centerState.projectById(pid)?.name ?: UiText.project_board
                                            stageController.openTab(activeWorkspaceId, StageTab.Board(pid, projName), focusStageOnMobile = true)
                                        },
                                        onOpenFiles = { wsId, path, _ ->
                                            if (path != null) {
                                                openResolvedFile(path, wsId)
                                            } else {
                                                rotaryController.selectMode(DrawerMode.FILES)
                                                openDrawer()
                                            }
                                        },
                                        onOpenPluginView = { wsId ->
                                            val ws = centerState.workspaceById(wsId)
                                            val title = ws?.let {
                                                centerState.pluginStates[wsId].resolveViewTitle(it.view?.viewId, it.name)
                                            } ?: UiText.plugin_view
                                            stageController.openTab(
                                                activeWorkspaceId,
                                                StageTab.PluginView(wsId, title, ws?.view?.viewId),
                                                focusStageOnMobile = true,
                                            )
                                        },
                                        onOpenStage = {
                                            if (activeStageState.hasTabs) {
                                                stageController.setMobileFace(activeWorkspaceId, DualStageFace.STAGE)
                                            } else if (currentWs?.view != null) {
                                                stageController.openTab(
                                                    activeWorkspaceId,
                                                    StageTab.PluginView(
                                                        currentWs.id,
                                                        activePluginTitle ?: currentWs.name,
                                                        currentWs.view.viewId,
                                                    ),
                                                    focusStageOnMobile = true,
                                                )
                                            }
                                        },
                                        stageTabCount = activeStageState.tabs.size,
                                        managePluginViewInStage = true,
                                        onOpenWorkspace = { wsId -> viewModel.selectWorkspace(wsId) },
                                        onNewChat = { viewModel.openNewChat(null) },
                                        onNewProject = viewModel::openNewProject,
                                        onLoadOlder = { wsId, before -> centerClient.loadMessages(wsId, before) },
                                        onRefreshMessages = { wsId ->
                                            if (!centerState.connected) centerClient.retryConnect()
                                            centerClient.loadMessages(wsId)
                                        },
                                        onLoadMessageDetails = centerClient::loadMessageDetails,
                                        onLoadSubagentEvents = centerClient::loadSubagentEvents,
                                        onCancelSubagent = centerClient::cancelSubagent,
                                        outbox = app.outbox,
                                        outboxSession = remember(centerState.centerOrigin, centerState.initCount) {
                                            centerState.centerOrigin?.let(app.cookieJar::outboxSession)
                                        },
                                        onPluginRequest = centerClient::sendJson,
                                        pluginReplies = centerClient.pluginReplies,
                                        onForwardMessage = centerClient::forwardMessage,
                                        onAddAgent = centerClient::addAgent,
                                        onRemoveAgent = centerClient::removeAgent,
                                        onClearContext = centerClient::clearContext,
                                        onCancelWakeup = centerClient::cancelWakeup,
                                        onGrantSearch = centerClient::grantTaskSearch,
                                        onCancelSearch = centerClient::cancelTaskSearch,
                                        onRetrySearch = centerClient::retryTaskSearch,
                                        onOpenShared = { ws, file ->
                                            val wsName = centerState.workspaceById(ws)?.name ?: ws
                                            stageController.openTab(
                                                activeWorkspaceId,
                                                StageTab.File(ws, wsName, file.file.path, shared = file),
                                                focusStageOnMobile = true,
                                            )
                                        },
                                        onExtractImages = centerClient::extractImages,
                                        onAgentCommand = { ws, agent, command ->
                                            centerClient.sendMessage(ws, command, agent)
                                        },
                                        onRefreshModels = centerClient::refreshModels,
                                        onInterrupt = centerClient::interrupt,
                                        onAbort = centerClient::abort,
                                        onCancelQueued = centerClient::cancelQueued,
                                        onToggleArchive = { ws ->
                                            if (ws.isArchived) centerClient.unarchiveWorkspace(ws.id)
                                            else centerClient.archiveWorkspace(ws.id)
                                        },
                                        onPromoteTask = { wsId, name, path ->
                                            centerClient.promoteTask(wsId, name, path)
                                        },
                                        onListDirs = { prefix, hId -> centerClient.listDirs(prefix, hId) },
                                        onDrawerGesturesBlocked = { drawerGesturesBlocked = it },
                                        onDownloadUrl = { url, name ->
                                            runCatching {
                                                downloadStore.enqueue(url, name, sourceLabel = currentWs?.name.orEmpty())
                                                toast(UiText.added_to_downloads)
                                            }.onFailure { toast(it.message ?: UiText.cannot_download_this_link) }
                                        },
                                        resolveImageUrl = { wsId, fileRef ->
                                            val target = FileTargetResolver.resolve(fileRef, wsId, centerState)
                                            (target as? ResolvedFileTarget.Open)?.let {
                                                centerClient.rawFileUrl(it.rootId, it.path, it.isProject)
                                            }
                                        },
                                    )
                                },
                                stageContent = { openDrawer, isTablet, headerSwipeModifier ->
                                    StagePane(
                                        workspace = currentWs,
                                        stageState = activeStageState,
                                        centerState = centerState,
                                        client = centerClient,
                                        imageLoader = imageLoader,
                                        isTablet = isTablet,
                                        standalone = isStandaloneWs,
                                        showDrawerMenuButton = isStandaloneWs ||
                                            (!isTablet && activeStageState.stageSide == StageSide.LEFT) ||
                                            (isTablet && (activeStageState.maximized || activeStageState.stageSide == StageSide.LEFT)),
                                        onOpenDrawer = openDrawer,
                                        onSelectTab = { tabKey -> stageController.activateTab(activeWorkspaceId, tabKey) },
                                        onCloseTab = { tabKey -> stageController.closeTab(activeWorkspaceId, tabKey) },
                                        onCloseOthers = { tabKey -> stageController.closeOthers(activeWorkspaceId, tabKey) },
                                        onCloseToLeft = { tabKey -> stageController.closeToLeft(activeWorkspaceId, tabKey) },
                                        onCloseToRight = { tabKey -> stageController.closeToRight(activeWorkspaceId, tabKey) },
                                        onCloseAll = { stageController.closeAll(activeWorkspaceId) },
                                        onTogglePin = { tabKey -> stageController.togglePin(activeWorkspaceId, tabKey) },
                                        onSwapSides = { stageController.toggleSide(activeWorkspaceId) },
                                        onToggleMaximize = { stageController.toggleMaximized(activeWorkspaceId) },
                                        onSwitchToChat = { stageController.setMobileFace(activeWorkspaceId, DualStageFace.CHAT) },
                                        onOpenWorkspace = { wsId -> viewModel.selectWorkspace(wsId) },
                                        onOpenFileTab = { fileTab ->
                                            stageController.openTab(activeWorkspaceId, fileTab, focusStageOnMobile = true)
                                        },
                                        onOpenFileRef = { ref, sourceWsId ->
                                            openResolvedFile(ref, sourceWsId)
                                        },
                                        onQuoteToChat = { snippet ->
                                            val next = listOf(draftText.trimEnd(), snippet)
                                                .filter { it.isNotEmpty() }
                                                .joinToString("\n\n")
                                            draftText = next
                                            viewModel.saveDraft(activeWorkspaceId, next)
                                            stageController.setMobileFace(activeWorkspaceId, DualStageFace.CHAT)
                                        },
                                        onAskPdf = { docKey, path, page, yRatio, quote, question, sendNow ->
                                            val ws = currentWs
                                            if (ws != null) {
                                                val snippet = fogsong.yoke.data.cache.PdfStudyProtocol.formatAskSnippet(path, page, quote)
                                                pdfStudyStore.queuePendingAsk(
                                                    ws.id,
                                                    fogsong.yoke.data.cache.PdfPendingAsk(
                                                        id = java.util.UUID.randomUUID().toString(),
                                                        docKey = docKey,
                                                        page = page,
                                                        yRatio = yRatio,
                                                        quote = quote,
                                                        snippet = snippet,
                                                        createdAt = System.currentTimeMillis(),
                                                    ),
                                                )
                                                val composed = listOf(
                                                    if (sendNow) "" else draftText.trimEnd(),
                                                    snippet.trimEnd(),
                                                    question.trim(),
                                                ).filter { it.isNotEmpty() }.joinToString("\n\n")
                                                if (sendNow) {
                                                    scope.launch {
                                                        val ok = centerClient.sendDraft(ws.id, composed, null, null) { emptyList() }
                                                        if (ok) {
                                                            pdfStudyStore.commitPendingAsks(ws.id, composed)
                                                            stageController.setMobileFace(ws.id, DualStageFace.CHAT)
                                                        }
                                                    }
                                                } else {
                                                    draftText = composed
                                                    viewModel.saveDraft(ws.id, composed)
                                                    stageController.setMobileFace(ws.id, DualStageFace.CHAT)
                                                }
                                            }
                                        },
                                        onJumpToMessage = { wsId, msgId ->
                                            viewModel.selectWorkspace(wsId)
                                            highlight = HighlightTarget(wsId, msgId)
                                            stageController.setMobileFace(wsId, DualStageFace.CHAT)
                                        },
                                        onSendPluginChat = { text, explicit ->
                                            val ws = currentWs ?: return@StagePane false
                                            if (explicit) {
                                                centerClient.sendDraft(ws.id, text, null, null) { emptyList() }
                                            } else {
                                                val next = listOf(draftText.trimEnd(), text)
                                                    .filter { it.isNotEmpty() }
                                                    .joinToString("\n\n")
                                                draftText = next
                                                viewModel.saveDraft(ws.id, next)
                                                stageController.setMobileFace(ws.id, DualStageFace.CHAT)
                                                true
                                            }
                                        },
                                        onDownload = { url, name, label, size ->
                                            runCatching { downloadStore.enqueue(url, name, sourceLabel = label, size = size) }
                                                .onFailure { toast(it.message ?: UiText.cannot_download_this_file) }
                                        },
                                        pluginReplies = centerClient.pluginReplies,
                                        autoTakeoverRemote = prefs.autoTakeoverRemote,
                                        onToggleAutoTakeoverRemote = { enabled ->
                                            appearanceStore.update { it.copy(autoTakeoverRemote = enabled) }
                                        },
                                        headerGestureModifier = headerSwipeModifier,
                                    )
                                },
                                snackbarOverlay = {
                                    Box(Modifier.fillMaxSize()) {
                                        SnackbarHost(
                                            hostState = snackbarHost,
                                            modifier = Modifier.align(Alignment.BottomCenter).padding(bottom = 72.dp),
                                        )
                                    }
                                },
                            )
                            if (showLookSheet) {
                                BloomLookSheet(
                                    prefs = prefs,
                                    onUpdatePrefs = { transform -> appearanceStore.update(transform) },
                                    onOpenFullAppearanceSettings = {
                                        scope.launch { drawerState.close() }
                                        openSettings("appearance")
                                    },
                                    onDismiss = { showLookSheet = false },
                                )
                            }
                        }
                    }

                    // Local Computer Use consent overlay
                    consentPrompt?.let { prompt ->
                        Surface(
                            modifier = Modifier.fillMaxSize(),
                            color = MaterialTheme.colorScheme.scrim.copy(alpha = 0.62f),
                        ) {
                            ScreenPromptCard(prompt.details, waiting = false, decide = { allowed ->
                                if (consentPrompt === prompt) dismissConsent(allowed)
                            })
                        }
                    }
                }

                if (uiState.showNewChat) {
                    NewChatDialog(
                        state = centerState,
                        defaultProjectId = uiState.newChatProjectId,
                        onListDirs = { prefix, hId -> centerClient.listDirs(prefix, hId) },
                        onCreateInFolder = { name, path, hId ->
                            viewModel.expectCreation(
                                CreationTarget(name, hId, false),
                                centerClient.createWorkspace(name, path, hId, null, null),
                            )
                        },
                        onRefresh = centerClient::refreshModels,
                        onCreate = { name, hId, model, pId, effort ->
                            viewModel.expectCreation(CreationTarget(name, hId, true, pId),
                                centerClient.createTask(name, hId, model, pId, effort))
                        },
                        onDismiss = viewModel::dismissNewChat,
                    )
                }
                if (uiState.showNewProject) {
                    NewProjectDialog(
                        state = centerState,
                        folder = uiState.folderStart,
                        onListDirs = { prefix, hId -> centerClient.listDirs(prefix, hId) },
                        onCreate = { name, path, hId, projectName, projectId ->
                            if (uiState.folderStart == null) centerClient.createProject(name, path, hId)
                            else viewModel.expectCreation(
                                CreationTarget(name, hId, false, projectId),
                                centerClient.createWorkspace(name, path, hId, projectName, projectId),
                            )
                        },
                        onDismiss = viewModel::dismissNewProject,
                    )
                }
                if (consentPrompt == null) PermissionPrompt(lifecycle, centerClient, app.permissionPrompts)
            }
        }

        startNode(NodeIpc.START)
        bindNode()
    }

    override fun onStart() {
        super.onStart()
        appearanceStore.reload()
        app.onActivityStarted()
        activePageId?.let { id ->
            send(NodeIpc.VISIBILITY) { putString("page", id); putBoolean("visible", true) }
        }
    }

    private var displayLanguage = java.util.Locale.getDefault().language

    override fun onResume() {
        super.onResume()
        if (displayLanguage != java.util.Locale.getDefault().language) {
            displayLanguage = java.util.Locale.getDefault().language
            recreate()
            return
        }
        resumed = true
        send(NodeIpc.DESCRIBE)
    }

    override fun onPause() {
        resumed = false
        dismissConsent(allowed = false)
        super.onPause()
    }

    override fun onStop() {
        app.onActivityStopped()
        activePageId?.let { id ->
            send(NodeIpc.VISIBILITY) { putString("page", id); putBoolean("visible", false) }
        }
        super.onStop()
    }

    override fun onDestroy() {
        closing = true
        currentToast?.cancel()
        main.removeCallbacks(reconnect)
        main.removeCallbacks(expireConsent)
        dismissConsent(allowed = false)
        closeNativePage()
        connection?.let(::dropBinding)
        super.onDestroy()
    }

    private fun receive(msg: Message): Boolean {
        val data = msg.data
        when (msg.what) {
            NodeIpc.READY -> {
                val host = data.getString("hostId") ?: return true
                val address = data.getString("center")?.let(CenterAddress::parse)
                hostId = host
                deviceName = data.getString("name") ?: "Android"
                centerAddress = address
                nodeReady = true
                centerClient.configure(address)
                if (address != null && activePageId == null) {
                    openNativePage(host, address.origin)
                }
            }
            NodeIpc.ASK_CONSENT -> askConsent(data)
            NodeIpc.CANCEL_CONSENT -> {
                val current = consentPrompt ?: return true
                if (current.pageId == data.getString("page") && current.details.token == data.getString("consent")) {
                    dismissConsent(allowed = false)
                }
            }
            NodeIpc.REQUEST_PROJECTION -> {
                val token = data.getString("token") ?: return true
                if (resumed) runCatching { startActivity(projectionReview(this, token)) }
            }
            NodeIpc.REMOTE_CONTROL_REVIEW -> {
                val token = data.getString("token") ?: return true
                if (resumed) runCatching { startActivity(controlReview(this, token)) }
            }
            NodeIpc.AI_CONTROL_REVIEW -> {
                val token = data.getString("token") ?: return true
                if (resumed) runCatching { startActivity(controlReview(this, token)) }
            }
            NodeIpc.DISCONNECT -> closeNativePage()
            NodeIpc.NATIVE_STATUS -> toast(data.getString("text").orEmpty())
            else -> return false
        }
        return true
    }

    private fun openNativePage(host: String, origin: String) {
        val (reader, writer) = runCatching { ParcelFileDescriptor.createPipe() }.getOrNull() ?: return
        val id = UUID.randomUUID().toString()
        activePageId = id
        pageLifetime = writer
        val sent = try {
            send(NodeIpc.CONNECT) {
                putString("page", id)
                putBoolean("visible", true)
                putParcelable(NodeIpc.LIFETIME, reader)
                putString("hostId", host)
                putString("origin", origin)
            }
        } finally {
            runCatching { reader.close() }
        }
        if (!sent) closeNativePage()
    }

    private fun closeNativePage() {
        val id = activePageId ?: return
        activePageId = null
        runCatching { pageLifetime?.close() }
        pageLifetime = null
        send(NodeIpc.DISCONNECT) { putString("page", id) }
    }

    private fun askConsent(data: Bundle) {
        val pageId = data.getString("page") ?: return
        val id = data.getString("consent") ?: return
        val deadline = data.getLong("deadline")
        val remaining = deadline - SystemClock.elapsedRealtime()
        val holder = LeaseHolder.entries.find { it.wire == data.getString("holder") }
        if (!resumed || consentPrompt != null || holder == null || remaining <= 0) {
            send(NodeIpc.CONFIRM) {
                putString("page", pageId)
                putString("consent", id)
                putBoolean("allowed", false)
            }
            return
        }
        consentPrompt = ConsentPrompt(
            pageId,
            ScreenPrompt(id, centerAddress?.origin.orEmpty(), deadline, holder, data.getString("workspace"), data.getLong("ttl")),
        )
        main.removeCallbacks(expireConsent)
        main.postDelayed(expireConsent, remaining)
    }

    private fun dismissConsent(allowed: Boolean) {
        val prompt = consentPrompt ?: return
        consentPrompt = null
        main.removeCallbacks(expireConsent)
        send(NodeIpc.CONFIRM) {
            putString("page", prompt.pageId)
            putString("consent", prompt.details.token)
            putBoolean("allowed", allowed && resumed && SystemClock.elapsedRealtime() < prompt.details.deadline)
        }
    }

    private fun openSettings(page: String? = null) {
        dismissConsent(allowed = false)
        runCatching {
            startActivity(Intent(this, SettingsActivity::class.java).apply {
                page?.let { putExtra("page", it) }
            })
        }
    }

    private fun startNode(action: String) {
        val intent = Intent(this, AndroidNodeService::class.java).setAction(action)
        runCatching { startForegroundService(intent) }.onFailure { toast(UiText.could_not_start_the_local_node) }
    }

    private fun bindNode() {
        if (closing || connection != null) return
        val next = NodeConnection()
        connection = next
        if (!bindService(Intent(this, AndroidNodeService::class.java), next, BIND_AUTO_CREATE)) dropBinding(next)
    }

    private fun dropBinding(binding: NodeConnection) {
        if (connection !== binding) return
        connection = null
        binding.service = null
        closeNativePage()
        unbindService(binding)
        if (!closing) main.postDelayed(reconnect, 250)
    }

    private fun send(what: Int, data: Bundle.() -> Unit = {}): Boolean {
        val binding = connection ?: return false
        val target = binding.service ?: return false
        return try {
            target.send(Message.obtain(null, what).apply {
                replyTo = binding.reply
                this.data = Bundle().apply(data)
            })
            true
        } catch (_: RemoteException) {
            dropBinding(binding)
            false
        }
    }

    private fun toast(text: String) {
        if (text.isBlank()) return
        currentToast?.cancel()
        currentToast = Toast.makeText(this, text, Toast.LENGTH_SHORT).also { it.show() }
    }
}

@Composable
private fun NativeSetupScreen(
    hostId: String?,
    initialName: String,
    onSaveCenter: (JSONObject) -> Unit,
    onOpenSettings: () -> Unit,
) {
    var url by remember(hostId) { mutableStateOf(RECOMMENDED_CENTER) }
    var deviceName by remember(hostId) { mutableStateOf(initialName) }
    var deviceId by remember(hostId) { mutableStateOf(hostId.orEmpty()) }
    var token by remember(hostId) { mutableStateOf("") }

    Surface(modifier = Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .systemBarsPadding()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp, vertical = 24.dp),
            contentAlignment = Alignment.TopCenter,
        ) {
            Column(modifier = Modifier.widthIn(max = 560.dp).fillMaxWidth()) {
                YokeLogo(Modifier.width(60.dp).height(48.dp))
                Spacer(Modifier.height(10.dp))
                Text("Yoke", style = MaterialTheme.typography.headlineLarge, fontWeight = FontWeight.Bold)
                Spacer(Modifier.height(6.dp))
                Text(
                    UiText.after_saving_the_app_will_open_directly,
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Spacer(Modifier.height(20.dp))
                SectionCard(title = UiText.connect_to_your_center, subtitle = PAIRING_HINT, icon = Icons.Rounded.Hub) {
                    CenterFormFields(
                        url = url, onUrlChange = { url = it },
                        deviceName = deviceName, onDeviceNameChange = { deviceName = it },
                        deviceId = deviceId, onDeviceIdChange = { deviceId = it },
                        token = token, onTokenChange = { token = it },
                    )
                    Spacer(Modifier.height(16.dp))
                    Button(
                        onClick = {
                            onSaveCenter(json("url" to url, "name" to deviceName, "id" to deviceId, "token" to token))
                        },
                        enabled = hostId != null,
                        modifier = Modifier.fillMaxWidth().height(48.dp),
                    ) { Text(UiText.save_and_open_workspace) }
                    Spacer(Modifier.height(8.dp))
                    OutlinedButton(
                        onClick = onOpenSettings,
                        modifier = Modifier.fillMaxWidth().height(48.dp),
                    ) {
                        Icon(Icons.Rounded.Settings, contentDescription = null, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.size(8.dp))
                        Text(UiText.open_settings)
                    }
                }
            }
        }
    }
}
