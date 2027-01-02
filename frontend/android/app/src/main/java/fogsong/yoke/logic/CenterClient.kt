package fogsong.yoke.logic

import fogsong.yoke.surface.InputWindow

import fogsong.yoke.core.UiText
import fogsong.yoke.data.model.SharedFile
import fogsong.yoke.data.model.FileDiff
import fogsong.yoke.data.model.TaskSearch
import fogsong.yoke.data.model.SearchTarget
import fogsong.yoke.data.remote.CenterApiClient

import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.Looper
import fogsong.yoke.core.CenterAddress
import fogsong.yoke.core.string
import java.io.IOException
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withContext
import okhttp3.FormBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONArray
import org.json.JSONObject
import fogsong.yoke.data.model.AgentInfo
import fogsong.yoke.data.model.AgentPreset
import fogsong.yoke.data.model.AccessDecision
import fogsong.yoke.data.model.AccessRule
import fogsong.yoke.data.model.AgentPermissions
import fogsong.yoke.data.model.SurfaceGrant
import fogsong.yoke.data.model.surfaceGrants
import fogsong.yoke.data.auth.CenterCookieJar
import fogsong.yoke.data.auth.PanelPasswords
import fogsong.yoke.data.model.PluginWorkspaceState
import fogsong.yoke.data.model.applyPluginPatch
import fogsong.yoke.data.cache.WorkspaceContentCache
import fogsong.yoke.data.model.CenterUiState
import fogsong.yoke.data.model.ChatMessage
import fogsong.yoke.data.model.CommandInfo
import fogsong.yoke.data.model.ContextUsage
import fogsong.yoke.data.model.FileViewResult
import fogsong.yoke.data.model.GitChangedFile
import fogsong.yoke.data.model.GitChangesResult
import fogsong.yoke.data.model.GitInfo
import fogsong.yoke.data.model.HostInfo
import fogsong.yoke.data.model.IssueModuleInfo
import fogsong.yoke.data.model.IssuedNodeCredentials
import fogsong.yoke.data.model.MessageImage
import fogsong.yoke.data.model.MessageStatus
import fogsong.yoke.data.model.ModelOption
import fogsong.yoke.data.model.PrInfo
import fogsong.yoke.data.model.ProjectInfo
import fogsong.yoke.data.model.RegisteredNode
import fogsong.yoke.data.model.RemoteSettingsSnapshot
import fogsong.yoke.data.model.RemoteSurfaceInfo
import fogsong.yoke.surface.SurfacePeerViewer
import fogsong.yoke.surface.SurfaceFrameRegion
import fogsong.yoke.surface.SurfaceViewport
import fogsong.yoke.surface.SurfaceLanOffer
import fogsong.yoke.kernel.DeviceKernel
import fogsong.yoke.data.model.RunState
import fogsong.yoke.data.model.SearchHit
import fogsong.yoke.data.model.StreamEvent
import fogsong.yoke.data.model.SurfaceOverlayItem
import fogsong.yoke.data.model.SystemStatus
import fogsong.yoke.data.model.ThinkingStats
import fogsong.yoke.data.model.WorkspaceInfo
import fogsong.yoke.data.model.WorktreeEntry
import fogsong.yoke.data.model.optLongOrNull
import fogsong.yoke.data.model.optStringOrNull
import fogsong.yoke.data.model.toObjects
import fogsong.yoke.data.model.toStrings

internal sealed interface LoginResult {
    data object Success : LoginResult
    data class Failure(val message: String) : LoginResult
}

internal class CenterClient(
    val cookieJar: CenterCookieJar,
    private val main: Handler = Handler(Looper.getMainLooper()),
    private val managedHint: Boolean = true,
    private val onLoggedOut: (() -> Unit)? = null,
) {
    val httpClient: OkHttpClient = OkHttpClient.Builder()
        .cookieJar(cookieJar)
        .followRedirects(false)
        .followSslRedirects(false)
        .connectTimeout(12, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .writeTimeout(30, TimeUnit.SECONDS)
        .pingInterval(0, TimeUnit.SECONDS)
        .build()

    private val mutableState = MutableStateFlow(CenterUiState())
    val state: StateFlow<CenterUiState> = mutableState.asStateFlow()

    private val mutableWorktrees = MutableStateFlow<Map<String, List<WorktreeEntry>>>(emptyMap())
    val worktrees: StateFlow<Map<String, List<WorktreeEntry>>> = mutableWorktrees.asStateFlow()

    private val pluginRepliesFlow = MutableSharedFlow<JSONObject>(extraBufferCapacity = 64)
    val pluginReplies: SharedFlow<JSONObject> = pluginRepliesFlow.asSharedFlow()

    fun refreshPluginState(workspaceId: String): Boolean =
        sendJson(JSONObject().put("type", "plugin_state").put("workspaceId", workspaceId))

    @Volatile
    private var address: CenterAddress? = null
    private var socket: WebSocket? = null
    private var foreground = true
    private var closed = false
    private var sendAckSupported = false
    private var visibilitySupported = false
    private var reconnectDelayMs = 2_000L
    private var surfaceRequestCounter = 0
    private val pendingEvents = ArrayList<StreamMerger.PendingStreamEvent>()
    private var flushScheduled = false
    private val pendingDetailRefetches = LinkedHashSet<String>()
    private var readySocket: WebSocket? = null
    private class PendingSend(val workspace: String, val echo: ((ChatMessage) -> Boolean)? = null) {
        val accepted = CompletableDeferred<Boolean>()
    }
    private val pendingSends = ConcurrentHashMap<String, PendingSend>()
    private val confirmedEchoes = linkedSetOf<Pair<String, String>>()

    private fun needsSendAck(wsId: String) =
        sendAckSupported || state.value.workspaceById(wsId)?.portable == true

    private fun cancelSends() {
        readySocket = null
        pendingSnapshot = null
        val pending = pendingSends.values.toList()
        pendingSends.clear()
        pending.forEach { it.accepted.complete(false) }
    }
    @Volatile
    private var activeWorkspaceId: String? = null
    private var probeInFlight = false
    private val reconnectTask = Runnable { connectLocked() }
    private val probeTask = Runnable {
        if (!probeInFlight) return@Runnable
        val dead = socket ?: return@Runnable
        // Keep the identity intact until the common close handler accepts it.
        onSocketClosed(dead, 1006)
        dead.close(1001, "probe timeout")
    }
    private val flushTask = Runnable {
        flushScheduled = false
        flushPendingEvents()
    }
    private val heartbeatTask = object : Runnable {
        override fun run() {
            if (!closed && foreground && socket != null) probe()
            if (!closed && foreground) main.postDelayed(this, HEARTBEAT_MS)
        }
    }

    val currentOrigin: String? get() = address?.origin

    fun setActiveWorkspace(workspaceId: String?) {
        if (state.value.taskSearch?.let { it.workspaceId != workspaceId } == true) cancelTaskSearch()
        if (activeWorkspaceId == workspaceId) return
        activeWorkspaceId = workspaceId
        // First visits are loaded by MainActivity. Revalidate a cached chat without clearing its history.
        if (workspaceId != null && state.value.connected && state.value.initialized &&
            state.value.workspaceById(workspaceId)?.messagesLoaded == true) {
            loadMessages(workspaceId)
        }
    }

    fun configure(next: CenterAddress?) {
        val apply = {
            if (!closed) {
                if (address?.origin == next?.origin) {
                    address = next
                    if (next != null && socket == null && !mutableState.value.authRequired && foreground) {
                        connectLocked()
                    }
                } else {
                    disconnectSocket()
                    contentCache.clear()
                    if (address != null) activeWorkspaceId = null
                    address = next
                    mutableState.value = CenterUiState(centerOrigin = next?.origin, managedCenter = managedHint)
                    if (next != null && foreground) {
                        connectLocked()
                    }
                }
            }
        }
        if (Looper.myLooper() == main.looper) apply() else main.post(apply)
    }

    fun setForeground(isForeground: Boolean) {
        main.post {
            if (foreground == isForeground) return@post
            foreground = isForeground
            if (visibilitySupported && mutableState.value.connected) {
                socket?.send(JSONObject().put("type", "browser_visibility").put("visible", isForeground).toString())
            }
            main.removeCallbacks(heartbeatTask)
            if (isForeground) {
                if (address != null && !mutableState.value.authRequired) {
                    if (socket == null) connectLocked() else probe()
                }
                main.postDelayed(heartbeatTask, HEARTBEAT_MS)
            } else {
                main.removeCallbacks(reconnectTask)
                main.removeCallbacks(probeTask)
                probeInFlight = false
            }
        }
    }

    fun retryConnect() {
        main.post {
            if (closed || address == null) return@post
            reconnectDelayMs = 2_000L
            mutableState.update { it.copy(authError = null, lastError = null) }
            disconnectSocket()
            connectLocked()
        }
    }

    private fun rotateAfterLookupTimeout() {
        val old = socket ?: return cancelLookups(UiText.timeout)
        // Run on the same looper as all WS callbacks. Invalidate the old socket
        // before closing it so even messages already posted cannot match a retry.
        onSocketClosed(old, 1001, lookupTimeout = true)
    }

    private fun disconnectSocket() {
        clearInputs()
        resetSurfacePeer()
        cancelLookups(UiText.disconnected)
        main.removeCallbacks(reconnectTask)
        main.removeCallbacks(probeTask)
        main.removeCallbacks(flushTask)
        flushScheduled = false
        pendingEvents.clear()
        cancelSends()
        probeInFlight = false
        val old = socket
        socket = null
        old?.close(1000, "client reset")
        mutableState.update { it.copy(connected = false, taskSearch = null, refreshingModels = emptySet(),
            permissions = null, permissionsSupported = false, permissionsError = null) }
    }

    private fun connectLocked() {
        val target = address ?: return
        if (closed || !foreground || socket != null) return
        val wsUrl = target.origin.replaceFirst("http", "ws") + "/"
        val request = Request.Builder()
            .url(wsUrl)
            .header("Origin", target.origin)
            .build()
        val opening = httpClient.newWebSocket(
            request,
            object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    main.post {
                        if (socket !== webSocket) return@post
                        reconnectDelayMs = 2_000L
                        probeInFlight = false
                        main.removeCallbacks(probeTask)
                        mutableState.update { it.copy(connected = true, authRequired = false, authError = null) }
                    }
                }

                override fun onMessage(webSocket: WebSocket, text: String) {
                    main.post {
                        if (socket !== webSocket) return@post
                        probeInFlight = false
                        main.removeCallbacks(probeTask)
                        val msg = runCatching { JSONObject(text) }.getOrNull() ?: return@post
                        handleMessage(msg)
                    }
                }

                override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                    webSocket.close(code, reason)
                }

                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                    main.post { onSocketClosed(webSocket, code) }
                }

                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                    val code = response?.code ?: 0
                    main.post {
                        if (socket !== webSocket) return@post
                        if (code == 401 || code == 403) {
                            cancelSends()
                            cancelLookups(UiText.disconnected)
                            socket = null
                            probeInFlight = false
                            main.removeCallbacks(probeTask)
                            main.removeCallbacks(reconnectTask)
                            mutableState.update {
                                it.copy(
                                    connected = false,
                                    permissions = null, permissionsSupported = false, permissionsError = null,
                                    authRequired = true,
                                    authError = if (code == 403) UiText.access_denied_sign_in_again else null,
                                )
                            }
                        } else {
                            onSocketClosed(webSocket, 1006)
                        }
                    }
                }
            },
        )
        socket = opening
    }

    private fun onSocketClosed(closedSocket: WebSocket, code: Int, lookupTimeout: Boolean = false) {
        if (socket !== closedSocket) return
        clearInputs()
        resetSurfacePeer()
        socket = null
        cancelLookups(if (lookupTimeout) UiText.timeout else UiText.disconnected)
        if (lookupTimeout) closedSocket.close(1001, "lookup timeout")
        probeInFlight = false
        main.removeCallbacks(probeTask)
        val hadPendingSends = pendingSends.isNotEmpty()
        cancelSends()
        mutableState.update { cur ->
            cur.copy(
                connected = false,
                permissions = null, permissionsSupported = false, permissionsError = null,
                taskSearch = null,
                refreshingModels = emptySet(),
                hosts = cur.hosts.map { if (it.metrics != null) it.copy(metrics = null) else it },
                lastError = if (hadPendingSends) UiText.disconnected_check_whether_your_message_arrived else cur.lastError,
            )
        }
        if (code == 1008) {
            mutableState.update { it.copy(authRequired = true) }
            return
        }
        if (code == 1006 && !mutableState.value.initialized && address != null) {
            checkAuthRedirect()
        }
        if (!closed && foreground && !mutableState.value.authRequired && address != null) {
            main.removeCallbacks(reconnectTask)
            if (lookupTimeout) return connectLocked()
            main.postDelayed(reconnectTask, reconnectDelayMs)
            reconnectDelayMs = (reconnectDelayMs * 2).coerceAtMost(15_000L)
        }
    }

    private fun checkAuthRedirect() {
        val target = address ?: return
        thread(name = "yoke-auth-check", isDaemon = true) {
            val needsLogin = runCatching {
                val req = Request.Builder()
                    .url(target.origin + "/")
                    .header("Accept", "text/html")
                    .header("Cache-Control", "no-store")
                    .get()
                    .build()
                httpClient.newCall(req).execute().use { resp ->
                    val location = resp.header("Location").orEmpty()
                    resp.code == 401 || (resp.code in 300..399 && location.contains("/login"))
                }
            }.getOrDefault(false)
            if (needsLogin) {
                main.post {
                    main.removeCallbacks(reconnectTask)
                    socket?.close(1000, "auth required")
                    cancelSends()
                    cancelLookups(UiText.disconnected)
                    socket = null
                    mutableState.update { it.copy(connected = false, authRequired = true,
                        permissions = null, permissionsSupported = false, permissionsError = null) }
                }
            }
        }
    }

    private fun probe() {
        val ws = socket ?: return
        if (probeInFlight) return
        probeInFlight = true
        ws.send(JSONObject().put("type", "ping").toString())
        main.removeCallbacks(probeTask)
        main.postDelayed(probeTask, PROBE_TIMEOUT_MS)
    }

    suspend fun login(
        password: String,
        username: String? = null,
        expectedOrigin: String? = null,
        rememberIn: PanelPasswords? = null,
        onSaveFailed: () -> Unit = {},
    ): LoginResult = withContext(Dispatchers.IO) {
        val target = address ?: return@withContext LoginResult.Failure(UiText.center_address_not_configured)
        if ((expectedOrigin != null && target.origin != expectedOrigin) ||
            (rememberIn != null && rememberIn.origin != target.origin)) {
            return@withContext LoginResult.Failure(UiText.center_address_not_configured)
        }
        mutableState.update { it.copy(authChecking = true, authError = null) }
        try {
            // Clear any stale session cookies for this origin so an HTTP 200 failure cannot masquerade as success.
            cookieJar.clearSessionCookies(target.origin)
            val form = FormBody.Builder().apply {
                if (!username.isNullOrBlank()) add("username", username.trim())
                add("password", password)
            }.build()
            val req = Request.Builder()
                .url(target.origin + "/login")
                .header("Origin", target.origin)
                .post(form)
                .build()
            val result = httpClient.newCall(req).execute().use { resp ->
                val location = resp.header("Location").orEmpty()
                val ok = (resp.code in 300..399 && !location.contains("/login")) ||
                    (resp.code == 200 && resp.headers("Set-Cookie").isNotEmpty() && cookieJar.hasSessionCookie(target.origin))
                when {
                    ok -> LoginResult.Success
                    resp.code == 401 -> LoginResult.Failure(UiText.incorrect_account_or_password)
                    resp.code == 403 -> LoginResult.Failure(UiText.center_rejected_sign_in_origin_check_failed)
                    resp.code == 503 -> LoginResult.Failure(UiText.center_is_unavailable_try_again_later)
                    else -> LoginResult.Failure(UiText.sign_in_failed_http(resp.code))
                }
            }
            if (result is LoginResult.Success && rememberIn != null &&
                (!cookieJar.hasSessionCookie(target.origin) || !rememberIn.save(username, password))) {
                main.post { onSaveFailed() }
            }
            main.post {
                if (address?.origin != target.origin) return@post
                mutableState.update {
                    it.copy(
                        authChecking = false,
                        authRequired = result !is LoginResult.Success,
                        authError = (result as? LoginResult.Failure)?.message,
                    )
                }
                if (result is LoginResult.Success) {
                    reconnectDelayMs = 2_000L
                    disconnectSocket()
                    connectLocked()
                }
            }
            result
        } catch (e: IOException) {
            val msg = UiText.cannot_connect(e.message ?: UiText.network_error)
            main.post { if (address?.origin == target.origin) mutableState.update { it.copy(authChecking = false, authError = msg) } }
            LoginResult.Failure(msg)
        }
    }

    suspend fun logout() = withContext(Dispatchers.IO) {
        val target = address ?: return@withContext
        runCatching {
            val req = Request.Builder()
                .url(target.origin + "/logout")
                .header("Origin", target.origin)
                .post(FormBody.Builder().build())
                .build()
            httpClient.newCall(req).execute().close()
        }
        cookieJar.clearOrigin(target.origin)
        onLoggedOut?.invoke()
        main.post {
            disconnectSocket()
            activeWorkspaceId = null
            mutableState.value = CenterUiState(
                centerOrigin = target.origin,
                managedCenter = managedHint,
                authRequired = true,
            )
        }
    }

    private fun scheduleFlush() {
        if (flushScheduled) return
        flushScheduled = true
        main.postDelayed(flushTask, 20L)
    }

    private fun flushPendingEvents() {
        if (pendingEvents.isEmpty()) return
        val batch = ArrayList(pendingEvents)
        pendingEvents.clear()
        mutableState.update { it.copy(workspaces = StreamMerger.applyBatch(it.workspaces, batch)) }
    }

    private fun handleMessage(msg: JSONObject) {
        when (msg.optString("type")) {
            "init" -> {
                readySocket = socket
                val cfg = msg.optJSONObject("config") ?: JSONObject()
                val caps = cfg.optJSONObject("capabilities")
                visibilitySupported = caps?.optBoolean("browserVisibility") == true
                if (visibilitySupported && !foreground) {
                    socket?.send(JSONObject().put("type", "browser_visibility").put("visible", false).toString())
                }
                sendAckSupported = caps?.optBoolean("sendAck") == true
                val managed = if (msg.has("managedCenter") && !msg.isNull("managedCenter")) {
                    msg.optBoolean("managedCenter", false)
                } else {
                    sendAckSupported
                }
                val incomingWs = msg.optJSONArray("workspaces")?.toObjects(WorkspaceInfo::parse).orEmpty()
                val presets = cfg.optJSONArray("presets")?.toObjects(AgentPreset::parse).orEmpty()
                val models = cfg.optJSONArray("models")?.toObjects(ModelOption::parse).orEmpty()
                val commands = cfg.optJSONArray("commands")?.toObjects(CommandInfo::parse).orEmpty()
                val accounts = cfg.optJSONArray("accounts")?.toStrings().orEmpty()
                val defaultAcc = cfg.optStringOrNull("defaultAccount")
                val archiveDays = cfg.optInt("archiveAfterDays", 0)
                val hosts = msg.optJSONArray("hosts")?.toObjects(HostInfo::parse).orEmpty()
                val projects = msg.optJSONArray("projects")?.toObjects(ProjectInfo::parse).orEmpty()
                val issues = parseIssuesMap(msg.optJSONObject("issues"))
                val prevById = mutableState.value.workspaces.associateBy { it.id }
                val resyncWsId = activeWorkspaceId?.takeIf { id ->
                    prevById[id]?.messagesLoaded == true && incomingWs.any { it.id == id }
                }
                mutableState.update { cur ->
                    val curById = cur.workspaces.associateBy { it.id }
                    val mergedWs = incomingWs.map { w ->
                        val prev = curById[w.id]
                        if (prev?.messagesLoaded == true) {
                            w.copy(messages = prev.messages, messagesLoaded = true, hasMore = prev.hasMore)
                        } else w
                    }
                    cur.copy(
                        initialized = true,
                        managedCenter = managed,
                        projectPlugins = caps?.optBoolean("projectPlugins") == true,
                        permissionsSupported = caps?.optBoolean("permissions") == true,
                        permissions = null,
                        permissionsError = null,
                        taskSearch = null,
                        initCount = cur.initCount + 1,
                        authRequired = false,
                        authError = null,
                        workspaces = mergedWs,
                        projects = projects,
                        issues = issues,
                        hosts = hosts,
                        presets = presets,
                        models = models,
                        refreshingModels = emptySet(),
                        commands = commands,
                        accounts = accounts,
                        defaultAccount = defaultAcc,
                        archiveAfterDays = archiveDays,
                    )
                }
                if (resyncWsId != null) {
                    loadMessages(resyncWsId)
                }
                if (caps?.optBoolean("permissions") == true) refreshPermissions()
            }
            "permissions_state" -> {
                val permissions = AgentPermissions.parse(msg)
                mutableState.update { cur ->
                    if (permissions != null && permissions.revision < (cur.permissions?.revision ?: 0L)) cur
                    else cur.copy(permissionsSupported = true, permissions = permissions,
                        permissionsError = if (permissions == null) UiText.permissions_incompatible else cur.permissionsError)
                }
            }
            "permissions_error" -> {
                mutableState.update { it.copy(permissionsError = msg.optStringOrNull("message") ?: UiText.notSent) }
            }
            "plugin_state" -> {
                val plugin = PluginWorkspaceState.parse(msg) ?: return
                mutableState.update { cur ->
                    val old = cur.pluginStates[plugin.workspaceId]
                    val restored = if (old?.view?.id == plugin.view?.id && old?.view?.hash == plugin.view?.hash)
                        plugin.copy(webAssets = old?.webAssets, actionReply = old?.actionReply) else plugin
                    cur.copy(pluginStates = cur.pluginStates + (plugin.workspaceId to restored))
                }
            }
            "plugin_web_app" -> mutableState.update { fogsong.yoke.data.model.applyPluginAssets(it, msg) }
            "widget_action_reply", "widget_action_error" -> {
                pluginRepliesFlow.tryEmit(msg)
                val id = msg.optString("workspaceId")
                mutableState.update { cur ->
                    val page = cur.pluginStates[id] ?: return@update cur
                    cur.copy(pluginStates = cur.pluginStates + (id to page.copy(actionReply = msg)))
                }
            }
            "plugin_fetch_reply", "plugin_fetch_error" -> {
                pluginRepliesFlow.tryEmit(msg)
            }
            "plugin_changed" -> {
                val changedWorkspace = msg.optStringOrNull("workspaceId")
                val changedProject = msg.optStringOrNull("projectId")
                if (changedWorkspace != null)
                    mutableState.update { it.copy(pluginStates = it.pluginStates - changedWorkspace) }
                val w = mutableState.value.workspaceById(activeWorkspaceId) ?: return
                if (changedWorkspace == w.id || (changedProject != null && changedProject == w.projectLink?.projectId)) {
                    sendJson(JSONObject().put("type", "plugin_state").put("workspaceId", w.id))
                }
            }
            "widget_patch" -> mutableState.update { applyPluginPatch(it, msg) }
            "workspace_updated" -> {
                val info = WorkspaceInfo.parse(msg.optJSONObject("workspace")) ?: return
                val prevCwd = mutableState.value.workspaces.firstOrNull { it.id == info.id }?.cwd
                if (prevCwd != null && prevCwd != info.cwd) {
                    contentCache.invalidateWorkspace(info.id)
                }
                mutableState.update { cur ->
                    cur.copy(
                        workspaces = cur.workspaces.map { w ->
                            if (w.id != info.id) w
                            else info.copy(
                                messages = w.messages,
                                messagesLoaded = w.messagesLoaded,
                                hasMore = w.hasMore,
                                loadingOlder = w.loadingOlder,
                            )
                        },
                    )
                }
            }
            "workspace_worktrees" -> {
                val wsId = msg.optStringOrNull("workspaceId") ?: return
                val list = msg.optJSONArray("worktrees")?.toObjects(WorktreeEntry::parse).orEmpty()
                mutableWorktrees.update { it + (wsId to list) }
            }
            "workspace_created" -> {
                val info = WorkspaceInfo.parse(msg.optJSONObject("workspace")) ?: return
                mutableState.update { cur ->
                    if (cur.workspaces.any { it.id == info.id }) cur
                    else cur.copy(workspaces = cur.workspaces + info)
                }
            }
            "workspace_deleted" -> {
                val wsId = msg.optStringOrNull("workspaceId") ?: return
                contentCache.invalidateWorkspace(wsId)
                mutableWorktrees.update { it - wsId }
                mutableState.update { cur ->
                    cur.copy(workspaces = cur.workspaces.filterNot { it.id == wsId }, pluginStates = cur.pluginStates - wsId)
                }
            }
            "workspace_seen" -> {
                val wsId = msg.optStringOrNull("workspaceId") ?: return
                mutableState.update { cur ->
                    cur.copy(workspaces = cur.workspaces.map { if (it.id == wsId) it.copy(unread = 0) else it })
                }
            }
            "workspace_archived" -> {
                val wsId = msg.optStringOrNull("workspaceId") ?: return
                val at = msg.optLong("archivedAt", System.currentTimeMillis())
                mutableState.update { cur ->
                    cur.copy(
                        workspaces = cur.workspaces.map {
                            if (it.id == wsId) it.copy(archivedAt = at, messages = emptyList(), messagesLoaded = false, hasMore = false)
                            else it
                        },
                    )
                }
            }
            "workspace_unarchived" -> {
                val wsId = msg.optStringOrNull("workspaceId") ?: return
                mutableState.update { cur ->
                    cur.copy(workspaces = cur.workspaces.map { if (it.id == wsId) it.copy(archivedAt = null) else it })
                }
            }
            "workspace_git_update" -> {
                val wsId = msg.optStringOrNull("workspaceId") ?: return
                contentCache.invalidateGit(wsId)
                val git = GitInfo.parse(msg.optJSONObject("git"))
                val pr = PrInfo.parse(msg.optJSONObject("pr"))
                mutableState.update { cur ->
                    cur.copy(workspaces = cur.workspaces.map { if (it.id == wsId) it.copy(git = git, pr = pr) else it })
                }
            }
            "project_updated" -> {
                val project = ProjectInfo.parse(msg.optJSONObject("project")) ?: return
                mutableState.update { cur ->
                    val next = if (cur.projects.any { it.id == project.id }) {
                        cur.projects.map { if (it.id == project.id) project else it }
                    } else cur.projects + project
                    cur.copy(projects = next)
                }
            }
            "project_deleted" -> {
                val pid = msg.optStringOrNull("projectId") ?: return
                mutableState.update { cur ->
                    cur.copy(
                        projects = cur.projects.filterNot { it.id == pid },
                        issues = cur.issues - pid,
                    )
                }
            }
            "project_issues" -> {
                val pid = msg.optStringOrNull("projectId") ?: return
                val mods = msg.optJSONArray("modules")?.toObjects(IssueModuleInfo::parse).orEmpty()
                mutableState.update { cur -> cur.copy(issues = cur.issues + (pid to mods)) }
            }
            "hosts_update" -> {
                val hosts = msg.optJSONArray("hosts")?.toObjects(HostInfo::parse).orEmpty()
                val before = state.value
                mutableState.update { it.copy(hosts = hosts) }
                val workspace = before.workspaceById(activeWorkspaceId)
                val recordHost = workspace?.recordHostId
                if (workspace != null && recordHost != null && before.hostById(recordHost)?.connected != true &&
                    hosts.any { it.id == recordHost && it.connected }) {
                    loadMessages(workspace.id)
                }
            }
            "models_refreshed" -> {
                val hostId = msg.optStringOrNull("hostId")
                mutableState.update { cur ->
                    cur.copy(refreshingModels = if (hostId == null) emptySet() else cur.refreshingModels - hostId)
                }
            }
            "commands_update" -> {
                val cmds = msg.optJSONArray("commands")?.toObjects(CommandInfo::parse).orEmpty()
                mutableState.update { it.copy(commands = cmds) }
            }
            "workspace_messages" -> {
                val wsId = msg.optStringOrNull("workspaceId") ?: return
                val incoming = msg.optJSONArray("messages")?.toObjects(ChatMessage::parse).orEmpty()
                val hasMore = msg.optBoolean("hasMore", false)
                val before = msg.optLongOrNull("before")
                val agents = if (before == null) msg.optJSONArray("agents")?.toObjects(AgentInfo::parse) else null
                flushPendingEvents()
                mutableState.update { cur ->
                    cur.copy(
                        workspaces = cur.workspaces.map { w ->
                            if (w.id != wsId) return@map w
                            if (!w.messagesLoaded) {
                                if (before != null) w
                                else w.copy(agents = agents ?: w.agents, messages = incoming, hasMore = hasMore, messagesLoaded = true, loadingOlder = false)
                            } else if (before != null) {
                                if (before != w.messages.firstOrNull()?.timestamp) w
                                else {
                                    val ids = w.messages.mapTo(HashSet()) { it.id }
                                    val prepended = incoming.filter { it.id !in ids }
                                    w.copy(messages = prepended + w.messages, hasMore = hasMore, loadingOlder = false)
                                }
                            } else {
                                val merged = StreamMerger.mergeLatestPage(w.messages, incoming)
                                for (id in StreamMerger.downgradedMessageIds(w.messages, merged)) {
                                    pendingDetailRefetches.add("$wsId/$id")
                                }
                                val keptOlder = merged.size > incoming.size
                                w.copy(
                                    agents = agents ?: w.agents,
                                    messages = merged,
                                    hasMore = if (keptOlder) w.hasMore else hasMore,
                                    loadingOlder = false,
                                )
                            }
                        },
                    )
                }
                flushDetailRefetches()
            }
            "agent_added" -> {
                val wsId = msg.optStringOrNull("workspaceId") ?: return
                val agent = AgentInfo.parse(msg.optJSONObject("agent")) ?: return
                mutableState.update { cur ->
                    cur.copy(workspaces = cur.workspaces.map { if (it.id == wsId) it.copy(agents = it.agents + agent) else it })
                }
            }
            "agent_updated" -> {
                val wsId = msg.optStringOrNull("workspaceId") ?: return
                val agent = AgentInfo.parse(msg.optJSONObject("agent")) ?: return
                mutableState.update { cur ->
                    cur.copy(
                        workspaces = cur.workspaces.map { w ->
                            if (w.id != wsId) w
                            else w.copy(agents = w.agents.map { if (it.id == agent.id) agent else it })
                        },
                    )
                }
            }
            "agent_removed" -> {
                val wsId = msg.optStringOrNull("workspaceId") ?: return
                val agentId = msg.optStringOrNull("agentId") ?: return
                mutableState.update { cur ->
                    cur.copy(
                        workspaces = cur.workspaces.map { w ->
                            if (w.id != wsId) w else w.copy(agents = w.agents.filterNot { it.id == agentId })
                        },
                    )
                }
            }
            "new_message" -> {
                val wsId = msg.optStringOrNull("workspaceId") ?: return
                val message = ChatMessage.parse(msg.optJSONObject("message")) ?: return
                val key = "echo:$wsId"
                val pending = pendingSends[key]
                if (pending?.echo?.invoke(message) == true && confirmedEchoes.add(wsId to message.id)) {
                    if (confirmedEchoes.size > 128) confirmedEchoes.remove(confirmedEchoes.first())
                    pendingSends.remove(key, pending)
                    pending.accepted.complete(true)
                }
                mutableState.update { cur ->
                    cur.copy(
                        workspaces = cur.workspaces.map { w ->
                            if (w.id != wsId) w
                            else w.copy(
                                messages = w.messages + message,
                                lastMessageAt = message.timestamp,
                                unread = w.unread + 1,
                            )
                        },
                    )
                }
            }
            "stream_event" -> {
                val wsId = msg.optStringOrNull("workspaceId") ?: return
                val messageId = msg.optStringOrNull("messageId") ?: return
                val ev = StreamEvent.parse(msg.optJSONObject("event")) ?: return
                pendingEvents.add(StreamMerger.PendingStreamEvent(wsId, messageId, ev))
                scheduleFlush()
            }
            "message_done" -> {
                val wsId = msg.optStringOrNull("workspaceId") ?: return
                val messageId = msg.optStringOrNull("messageId") ?: return
                val status = MessageStatus.parse(msg.optStringOrNull("status"))
                val content = msg.optString("content")
                val events = msg.optJSONArray("events")?.toObjects(StreamEvent::parse)
                val context = ContextUsage.parse(msg.optJSONObject("context"))
                val effort = msg.optStringOrNull("effort")
                val thinking = ThinkingStats.parse(msg.optJSONObject("thinking"))
                flushPendingEvents()
                mutableState.update { cur ->
                    cur.copy(
                        workspaces = cur.workspaces.map { w ->
                            if (w.id != wsId) return@map w
                            w.copy(
                                messages = w.messages.map { m ->
                                    if (m.id != messageId) return@map m
                                    val mergedEvs = events?.let { StreamMerger.mergeDetailEvents(m.events, it) } ?: m.events
                                    m.copy(
                                        status = status,
                                        content = content,
                                        events = mergedEvs,
                                        context = context ?: m.context,
                                        effort = effort ?: m.effort,
                                        thinking = thinking ?: m.thinking,
                                        liveThinking = null,
                                        liveThinkingSince = null,
                                    )
                                },
                            )
                        },
                    )
                }
            }
            "message_details" -> {
                val wsId = msg.optStringOrNull("workspaceId") ?: return
                val messageId = msg.optStringOrNull("messageId") ?: return
                val events = msg.optJSONArray("events")?.toObjects(StreamEvent::parse).orEmpty()
                flushPendingEvents()
                mutableState.update { cur ->
                    cur.copy(
                        workspaces = cur.workspaces.map { w ->
                            if (w.id != wsId) return@map w
                            w.copy(
                                messages = w.messages.map { m ->
                                    if (m.id != messageId) m
                                    else m.copy(events = StreamMerger.mergeDetailEvents(m.events, events), detail = null)
                                },
                            )
                        },
                    )
                }
            }
            "subagent_events" -> {
                val wsId = msg.optStringOrNull("workspaceId") ?: return
                val messageId = msg.optStringOrNull("messageId") ?: return
                val taskId = msg.optStringOrNull("taskId") ?: return
                val saEvents = msg.optJSONArray("events")?.toObjects(StreamEvent::parse).orEmpty()
                flushPendingEvents()
                mutableState.update { cur ->
                    cur.copy(
                        workspaces = cur.workspaces.map { w ->
                            if (w.id != wsId) return@map w
                            w.copy(
                                messages = w.messages.map { m ->
                                    if (m.id != messageId) return@map m
                                    m.copy(
                                        events = m.events.map { e ->
                                            if (e.subagent?.taskId != taskId) e
                                            else e.copy(subagent = e.subagent.copy(events = saEvents, eventCount = saEvents.size))
                                        },
                                    )
                                },
                            )
                        },
                    )
                }
            }
            "agent_busy", "agent_idle" -> {
                val wsId = msg.optStringOrNull("workspaceId") ?: return
                val agentId = msg.optStringOrNull("agentId") ?: return
                val busy = msg.optString("type") == "agent_busy"
                updateAgent(wsId, agentId) {
                    if (busy) it.copy(busy = true)
                    else it.copy(busy = false, state = RunState.IDLE, activity = null)
                }
            }
            "agent_activity" -> {
                val wsId = msg.optStringOrNull("workspaceId") ?: return
                val agentId = msg.optStringOrNull("agentId") ?: return
                updateAgent(wsId, agentId) { it.copy(activity = msg.optStringOrNull("activity")) }
            }
            "agent_state" -> {
                val wsId = msg.optStringOrNull("workspaceId") ?: return
                val agentId = msg.optStringOrNull("agentId") ?: return
                updateAgent(wsId, agentId) { it.copy(state = RunState.parse(msg.optStringOrNull("state"))) }
            }
            "agent_context" -> {
                val wsId = msg.optStringOrNull("workspaceId") ?: return
                val agentId = msg.optStringOrNull("agentId") ?: return
                val ctx = ContextUsage.parse(msg.optJSONObject("context")) ?: return
                val msgId = msg.optStringOrNull("messageId")
                mutableState.update { cur ->
                    cur.copy(
                        workspaces = cur.workspaces.map { w ->
                            if (w.id != wsId) w
                            else w.copy(
                                agents = w.agents.map { if (it.id == agentId) it.copy(context = ctx) else it },
                                messages = if (msgId == null) w.messages else w.messages.map {
                                    if (it.id == msgId) it.copy(context = ctx) else it
                                },
                            )
                        },
                    )
                }
            }
            "message_removed" -> {
                val wsId = msg.optStringOrNull("workspaceId") ?: return
                val messageId = msg.optStringOrNull("messageId") ?: return
                mutableState.update { cur ->
                    cur.copy(
                        workspaces = cur.workspaces.map { w ->
                            if (w.id != wsId) w else w.copy(messages = w.messages.filterNot { it.id == messageId })
                        },
                    )
                }
            }
            "config_update" -> {
                mutableState.update {
                    it.copy(
                        accounts = msg.optJSONArray("accounts")?.toStrings().orEmpty(),
                        defaultAccount = msg.optStringOrNull("defaultAccount"),
                    )
                }
            }
            "default_account" -> {
                mutableState.update { it.copy(defaultAccount = msg.optStringOrNull("account")) }
            }
            "search_results" -> {
                val query = msg.optStringOrNull("query") ?: return
                if (!searches.consume { it == query }) return
                val hits = msg.optJSONArray("hits")?.toObjects(SearchHit::parse).orEmpty()
                mutableState.update { it.copy(searchQuery = query, searchResults = hits, searchLoading = false) }
            }
            "dirs" -> {
                val hostId = msg.optStringOrNull("hostId")
                val prefix = msg.optString("prefix")
                if (!directories.consume { (host, path) -> prefix == path && (host == null || hostId == host) }) return
                val dirs = msg.optJSONArray("dirs")?.toStrings().orEmpty()
                mutableState.update { it.copy(dirHostId = hostId, dirPrefix = prefix, dirSuggestions = dirs, dirLoading = false) }
            }
            "system_status" -> {
                SystemStatus.parse(msg)?.let { status ->
                    mutableState.update { it.copy(systemStatus = status) }
                }
            }
            "surface_input_receipt" -> inputReceipt(msg)
            "surface_list", "surface_state" -> {
                val list = msg.string("type") == "surface_list"
                val host = msg.optStringOrNull("hostId").takeIf { list }
                val surfaces = (msg.optJSONArray("surfaces")?.toObjects(RemoteSurfaceInfo::parse)
                    ?: listOfNotNull(RemoteSurfaceInfo.parse(msg.optJSONObject("surface"))))
                    .filter { host == null || it.hostId == host }
                    .distinctBy { it.hostId to it.id }
                if (surfaces.isNotEmpty() || list) {
                    for (surface in surfaces) syncSurfaceAccess(surface)
                    mutableState.update { cur ->
                        val next = if (list) {
                            if (host == null) surfaces else cur.surfaces.filterNot { it.hostId == host } + surfaces
                        } else {
                            val map = cur.surfaces.associateBy { it.hostId to it.id }.toMutableMap()
                            for (s in surfaces) map[s.hostId to s.id] = s
                            map.values.toList()
                        }
                        val active = surfaces.firstOrNull { it.hostId == cur.activeSurfaceHostId && it.id == cur.activeSurfaceId }
                        val epoch = active?.let { msg.optLong("geometryEpoch", it.geometryEpoch ?: cur.surfaceGeometryEpoch) }
                        if (epoch == null || epoch == cur.surfaceGeometryEpoch) cur.copy(surfaces = next)
                        else cur.copy(
                            surfaces = next, surfaceGeometryEpoch = epoch,
                            surfaceFrameBytes = null, surfaceFrameWidth = 0, surfaceFrameHeight = 0,
                            surfaceOverlays = emptyList(),
                        )
                    }
                }
            }
            "surface_lan" -> {
                val offer = lanOffer ?: return
                if (msg.optString("requestId") == offer.id)
                    offer.result.complete(SurfaceLanOffer.read(msg, offer.viewer.host, offer.viewer.surface))
            }
            "surface_frame", "surface_overlay" -> {
                val host = msg.optString("hostId")
                val id = msg.optJSONObject("meta")?.optString("surfaceId")
                    ?: msg.optJSONObject("overlay")?.optString("surfaceId") ?: return
                val snapshot = msg.optString("type") == "surface_frame"
                if (snapshot) {
                    if (pendingSnapshot != msg.optString("requestId") || host != state.value.activeSurfaceHostId ||
                        id != state.value.activeSurfaceId) return
                    completeSurfaceSnapshot()
                }
                receiveSurfacePacket(host, id, msg, null, snapshot)
            }
            "surface_error" -> {
                val cur = mutableState.value
                if (msg.has("hostId") && cur.activeSurfaceHostId != msg.optString("hostId")) return
                if (msg.has("surfaceId") && cur.activeSurfaceId != msg.optString("surfaceId")) return
                if (msg.optString("operation") == "surface_lan") {
                    val offer = lanOffer ?: return
                    if (msg.optString("requestId") == offer.id) {
                        if (msg.optString("code") == "denied") offer.viewer.rejectWatch(permissionDenied = true)
                        offer.result.complete(null)
                    }
                    return
                }
                if (msg.optString("operation") == "surface_snapshot") {
                    if (pendingSnapshot != msg.optString("requestId")) return
                    completeSurfaceSnapshot()
                    if (activePeer.value?.hasFrame() == true) return
                }
                val op = msg.string("operation")
                if (op == "surface_watch" && !handleWatchError(msg)) return
                val err = msg.optStringOrNull("message") ?:
                    if (op == "surface_lease_grant") UiText.takeover_denied else UiText.connection_failed
                mutableState.update { it.copy(surfaceError = err, lastError = err) }
            }
            "task_search_status", "task_pdf_status" -> mutableState.update { cur ->
                val search = cur.taskSearch ?: return@update cur
                if (search.requestId != msg.optLong("requestId")) return@update cur
                val err = if (msg.optString("state") == "failed") {
                    msg.optStringOrNull("error") ?: UiText.fileFailure
                } else null
                cur.copy(taskSearch = search.update(msg), lastError = err ?: cur.lastError)
            }
            "error" -> {
                val err = msg.optStringOrNull("message") ?: msg.optStringOrNull("error") ?: UiText.serverFailure
                // Generic Center errors do not identify their originating command.
                pendingSends.values.singleOrNull()?.takeIf { it.echo != null }?.accepted?.complete(false)
                mutableState.update { it.copy(lastError = err) }
            }
            "pong" -> Unit
            "send_ack" -> {
                val clientId = msg.optStringOrNull("clientId") ?: return
                val pending = pendingSends[clientId] ?: return
                if (pending.echo != null || pending.workspace != msg.optStringOrNull("workspaceId")) return
                val ok = msg.opt("ok") as? Boolean ?: return
                pendingSends.remove(clientId, pending)
                pending.accepted.complete(ok)
                if (!ok) {
                    val err = msg.optStringOrNull("error")?.takeIf { it.isNotBlank() } ?: UiText.could_not_send_message
                    mutableState.update { it.copy(lastError = err) }
                }
            }
        }
    }

    private fun parseIssuesMap(obj: JSONObject?): Map<String, List<IssueModuleInfo>> {
        obj ?: return emptyMap()
        val result = linkedMapOf<String, List<IssueModuleInfo>>()
        val keys = obj.keys()
        while (keys.hasNext()) {
            val k = keys.next()
            result[k] = obj.optJSONArray(k)?.toObjects(IssueModuleInfo::parse).orEmpty()
        }
        return result
    }

    private fun updateAgent(wsId: String, agentId: String, transform: (AgentInfo) -> AgentInfo) {
        mutableState.update { cur ->
            cur.copy(
                workspaces = cur.workspaces.map { w ->
                    if (w.id != wsId) w
                    else w.copy(agents = w.agents.map { if (it.id == agentId) transform(it) else it })
                },
            )
        }
    }

    private fun flushDetailRefetches() {
        val ws = socket ?: return
        for (key in pendingDetailRefetches) {
            val idx = key.indexOf('/')
            if (idx > 0) {
                val wsId = key.substring(0, idx)
                val msgId = key.substring(idx + 1)
                ws.send(
                    JSONObject()
                        .put("type", "load_message_details")
                        .put("workspaceId", wsId)
                        .put("messageId", msgId)
                        .toString(),
                )
            }
        }
        pendingDetailRefetches.clear()
    }

    fun sendJson(payload: JSONObject): Boolean {
        val sent = socket?.send(payload.toString()) == true
        if (!sent) mutableState.update { it.copy(lastError = UiText.notSent) }
        return sent
    }

    fun clearError() {
        mutableState.update { it.copy(lastError = null, surfaceError = null) }
    }

    private fun sendPermission(request: JSONObject): Boolean {
        if (!state.value.connected || socket == null || readySocket !== socket) return false
        mutableState.update { it.copy(permissionsError = null) }
        if (sendJson(request)) return true
        mutableState.update { it.copy(permissionsError = UiText.notSent) }
        return false
    }

    fun refreshPermissions(): Boolean = sendPermission(JSONObject().put("type", "permissions_list"))

    fun decidePermission(id: String, decision: AccessDecision): Boolean {
        if (state.value.permissions?.pending?.none { it.id == id } != false) return false
        return sendPermission(JSONObject().put("type", "permissions_decide")
            .put("id", id).put("decision", decision.wire))
    }

    fun revokePermission(id: String): Boolean {
        val current = state.value.permissions ?: return false
        if (id != "all" && current.active.none { it.id == id }) return false
        return sendPermission(JSONObject().put("type", "permissions_revoke").put("id", id))
    }

    fun setPermissionRule(revision: Long, rule: AccessRule): Boolean {
        if (state.value.permissions?.revision != revision) {
            mutableState.update { it.copy(permissionsError = UiText.permissions_stale) }
            return false
        }
        return sendPermission(rule.request(revision))
    }

    // --- Workspace / Session / Agent commands ---

    fun loadMessages(wsId: String, before: Long? = null, limit: Int = if (before != null) 50 else 25) {
        if (before != null) {
            mutableState.update { cur ->
                cur.copy(workspaces = cur.workspaces.map { if (it.id == wsId) it.copy(loadingOlder = true) else it })
            }
        }
        val sent = sendJson(
            JSONObject().put("type", "load_messages").put("workspaceId", wsId).put("limit", limit).apply {
                if (before != null) put("before", before) else put("includeAgents", true)
            },
        )
        if (!sent && before != null) mutableState.update { cur ->
            cur.copy(workspaces = cur.workspaces.map { if (it.id == wsId) it.copy(loadingOlder = false) else it })
        }
    }

    fun loadMessageDetails(wsId: String, messageId: String) =
        sendJson(JSONObject().put("type", "load_message_details").put("workspaceId", wsId).put("messageId", messageId))

    fun loadSubagentEvents(wsId: String, messageId: String, taskId: String) =
        sendJson(
            JSONObject()
                .put("type", "load_subagent_events")
                .put("workspaceId", wsId)
                .put("messageId", messageId)
                .put("taskId", taskId),
        )

    fun cancelSubagent(wsId: String, agentId: String, taskId: String) =
        sendJson(
            JSONObject()
                .put("type", "cancel_subagent")
                .put("workspaceId", wsId)
                .put("agentId", agentId)
                .put("taskId", taskId),
        )

    fun sendMessage(
        wsId: String,
        content: String,
        target: String? = null,
        images: List<MessageImage> = emptyList(),
        quote: JSONObject? = null,
        deliveryMode: String? = null,
    ): Boolean {
        val key = if (needsSendAck(wsId)) UUID.randomUUID().toString() else null
        if (key != null) pendingSends[key] = PendingSend(wsId)
        return enqueueMessage(wsId, content, target, images, quote, deliveryMode, key)
    }

    // OkHttp accepting a frame only means it was queued locally. Keep the draft
    // until the same connection confirms delivery, including after image upload.
    suspend fun sendDraft(
        wsId: String, content: String, quote: JSONObject? = null, deliveryMode: String? = null,
        target: String? = null,
        stableId: String = UUID.randomUUID().toString(),
        upload: suspend () -> List<MessageImage>? = { emptyList() },
    ): Boolean {
        val connection = socket
        fun available(): Boolean {
            val current = state.value
            val workspace = current.workspaceById(wsId)
            if (connection != null && connection === socket && connection === readySocket &&
                current.connected && workspace != null && current.hostById(workspace.hostId)?.connected != false
            ) return true
            mutableState.update { it.copy(lastError = UiText.offline_message_not_sent) }
            return false
        }
        if (!available()) return false
        val images = upload() ?: return false
        if (!available()) return false
        val clientId = if (needsSendAck(wsId)) stableId else null
        val key = clientId ?: "echo:$wsId"
        // Local project plugins publish a system result instead of echoing the
        // command. Supply the request ID ourselves so only its result can confirm it.
        val pluginId = if (clientId == null && quote == null && images.isEmpty() &&
            state.value.projectPlugins && content.trimStart().startsWith("/") &&
            state.value.pluginStates[wsId]?.commands?.any { command ->
                content.trimStart().drop(1).takeWhile { !it.isWhitespace() } == command.name
            } == true
        ) stableId else null
        val pending = when {
            clientId != null -> PendingSend(wsId)
            pluginId != null -> PendingSend(wsId) { it.kind == "system" && it.id == "plugin:$pluginId" && it.status == MessageStatus.DONE }
            else -> PendingSend(wsId) { it.matchesDraft(content, images, quote) }
        }
        if (pendingSends.putIfAbsent(key, pending) != null) return false
        return try {
            val sent = if (pluginId == null) {
                enqueueMessage(wsId, content, target, images, quote, deliveryMode, clientId)
            } else {
                sendJson(JSONObject().put("type", "plugin_command").put("workspaceId", wsId)
                    .put("content", content).put("requestId", pluginId))
            }
            if (!sent) return false
            withTimeoutOrNull(20_000L) { pending.accepted.await() } ?: run {
                mutableState.update { it.copy(lastError = UiText.deliveryUnconfirmed) }
                false
            }
        } finally {
            pendingSends.remove(key, pending)
        }
    }

    private fun ChatMessage.matchesDraft(text: String, files: List<MessageImage>, quote: JSONObject?): Boolean {
        if (kind != "user" || from != null || content != text || images != files) return false
        if (status != MessageStatus.DONE && status != MessageStatus.QUEUED) return false
        if (forwardRef?.messageId == quote?.optStringOrNull("messageId")) return true
        // Local command echoes may omit the quote (web delivery.ts).
        if (quote == null || forwardRef != null || files.isNotEmpty() || status != MessageStatus.DONE) return false
        val command = text.trim()
        return Regex("^/(usage|cost|context)$|^/(model|effort|fast|goal)( |$)").containsMatchIn(command)
    }

    private fun enqueueMessage(
        wsId: String, content: String, target: String?, images: List<MessageImage>, quote: JSONObject?,
        deliveryMode: String?, clientId: String?,
    ): Boolean {
        val payload = JSONObject()
            .put("type", "send_message")
            .put("workspaceId", wsId)
            .put("content", content)
        if (!target.isNullOrBlank()) payload.put("target", target)
        if (images.isNotEmpty()) payload.put("images", JSONArray(images.map(MessageImage::toJson)))
        if (quote != null) payload.put("quote", quote)
        if (deliveryMode == "queue") payload.put("delivery", "queue")
        if (clientId != null) payload.put("clientId", clientId)
        val ok = sendJson(payload)
        if (!ok) {
            if (clientId != null) pendingSends.remove(clientId)
            mutableState.update { it.copy(lastError = UiText.offline_message_not_sent) }
        }
        return ok
    }

    fun forwardMessage(wsId: String, messageId: String, targetAgentId: String) =
        sendJson(
            JSONObject()
                .put("type", "forward_message")
                .put("workspaceId", wsId)
                .put("messageId", messageId)
                .put("targetAgentId", targetAgentId),
        )

    fun promoteTask(wsId: String, name: String, path: String? = null) =
        sendJson(
            JSONObject()
                .put("type", "promote_task")
                .put("workspaceId", wsId)
                .put("name", name)
                .apply {
                    val trimmed = path?.trim().orEmpty()
                    if (trimmed.isNotEmpty()) put("path", trimmed)
                },
        )

    fun bindProjectFolder(projectId: String, path: String) =
        sendJson(
            JSONObject()
                .put("type", "bind_project_folder")
                .put("projectId", projectId)
                .put("path", path.trim()),
        )

    fun editProjectFolder(projectId: String, hostId: String, path: String, add: Boolean) =
        sendJson(
            JSONObject()
                .put("type", if (add) "add_project_folder" else "remove_project_folder")
                .put("projectId", projectId)
                .put("hostId", hostId)
                .put("path", path),
        )

    fun setWorkspaceCwd(wsId: String, path: String) =
        sendJson(
            JSONObject()
                .put("type", "set_workspace_cwd")
                .put("workspaceId", wsId)
                .put("path", path.trim()),
        )

    fun listWorktrees(wsId: String) =
        sendJson(
            JSONObject()
                .put("type", "list_worktrees")
                .put("workspaceId", wsId),
        )

    fun refreshWorkspaceGit(wsId: String) =
        sendJson(
            JSONObject()
                .put("type", "refresh_workspace_git")
                .put("workspaceId", wsId),
        )

    fun setDefaultAccount(account: String?, hostId: String? = null) =
        sendJson(
            JSONObject()
                .put("type", "set_default_account")
                .put("account", account ?: JSONObject.NULL)
                .apply { if (!hostId.isNullOrBlank()) put("hostId", hostId) },
        )

    fun abort(wsId: String, agentId: String? = null) =
        sendJson(JSONObject().put("type", "abort").put("workspaceId", wsId).apply { agentId?.let { put("agentId", it) } })

    fun interrupt(wsId: String, agentId: String? = null) =
        sendJson(JSONObject().put("type", "interrupt").put("workspaceId", wsId).apply { agentId?.let { put("agentId", it) } })

    fun markSeen(wsId: String) = sendJson(JSONObject().put("type", "mark_seen").put("workspaceId", wsId))

    fun cancelQueued(wsId: String, messageId: String) =
        sendJson(JSONObject().put("type", "cancel_queued").put("workspaceId", wsId).put("messageId", messageId))

    fun clearContext(wsId: String, agentId: String) =
        sendJson(JSONObject().put("type", "clear_context").put("workspaceId", wsId).put("agentId", agentId))

    fun cancelWakeup(wsId: String, agentId: String) =
        sendJson(JSONObject().put("type", "cancel_wakeup").put("workspaceId", wsId).put("agentId", agentId))

    fun createTask(name: String, hostId: String, model: String, projectId: String? = null, effort: String? = null) =
        sendJson(
            JSONObject()
                .put("type", "create_task")
                .put("name", name)
                .put("hostId", hostId)
                .put("model", model)
                .apply {
                    if (!projectId.isNullOrBlank()) put("projectId", projectId)
                    if (!effort.isNullOrBlank()) put("effort", effort)
                },
        )

    fun createProject(name: String, path: String, hostId: String) =
        sendJson(
            JSONObject()
                .put("type", "create_project")
                .put("name", name)
                .put("path", path)
                .put("hostId", hostId),
        )

    fun createWorkspace(
        name: String,
        path: String,
        hostId: String,
        projectName: String? = null,
        projectId: String? = null,
    ) =
        sendJson(
            JSONObject()
                .put("type", "create_workspace")
                .put("name", name)
                .put("path", path)
                .put("hostId", hostId)
                .apply {
                    if (!projectName.isNullOrBlank()) put("projectName", projectName)
                    if (!projectId.isNullOrBlank()) put("projectId", projectId)
                },
        )

    fun renameProject(projectId: String, name: String) =
        sendJson(JSONObject().put("type", "rename_project").put("projectId", projectId).put("name", name))

    fun archiveProject(projectId: String, archived: Boolean) =
        sendJson(JSONObject().put("type", "archive_project").put("projectId", projectId).put("archived", archived))

    fun deleteProject(projectId: String) =
        sendJson(JSONObject().put("type", "delete_project").put("projectId", projectId))

    fun archiveWorkspace(wsId: String) =
        sendJson(JSONObject().put("type", "archive_workspace").put("workspaceId", wsId))

    fun unarchiveWorkspace(wsId: String) =
        sendJson(JSONObject().put("type", "unarchive_workspace").put("workspaceId", wsId))

    fun deleteWorkspace(wsId: String) =
        sendJson(JSONObject().put("type", "delete_workspace").put("workspaceId", wsId))

    fun purgeArchived(projectId: String? = null) =
        sendJson(JSONObject().put("type", "purge_archived").put("projectId", projectId ?: JSONObject.NULL))

    fun addAgent(wsId: String, name: String, model: String, avatar: String, color: String, effort: String? = null) =
        sendJson(
            JSONObject()
                .put("type", "add_agent")
                .put("workspaceId", wsId)
                .put("name", name)
                .put("model", model)
                .put("avatar", avatar)
                .put("color", color)
                .apply { if (!effort.isNullOrBlank()) put("effort", effort) },
        )

    fun removeAgent(wsId: String, agentId: String) =
        sendJson(JSONObject().put("type", "remove_agent").put("workspaceId", wsId).put("agentId", agentId))

    fun setReporting(wsId: String, reports: Boolean) =
        sendJson(JSONObject().put("type", "set_reporting").put("workspaceId", wsId).put("reports", reports))

    private val searches = LookupQueue<String>(main, ::rotateAfterLookupTimeout, { query ->
        sendJson(JSONObject().put("type", "search").put("query", query))
    }) { reason -> mutableState.update { it.copy(searchLoading = false, searchError = reason) } }

    private val directories = LookupQueue<Pair<String?, String>>(main, ::rotateAfterLookupTimeout, { (hostId, prefix) ->
        sendJson(JSONObject().put("type", "list_dirs").put("prefix", prefix).apply {
            hostId?.let { put("hostId", it) }
        })
    }) { reason -> mutableState.update { it.copy(dirLoading = false, dirError = reason) } }

    private fun cancelLookups(reason: String) {
        searches.reset(reason)
        directories.reset(reason)
    }

    private var nextSearch = 0L

    fun grantTaskSearch(workspaceId: String, agentId: String, targets: List<SearchTarget>) {
        val cur = state.value
        if (!cur.connected || cur.taskSearch != null || targets.size !in 1..4 ||
            targets.distinctBy { it.device }.size != targets.size ||
            targets.any { t -> cur.hosts.none { it.connected && it.id == t.device && t.folder in it.shares } }
        ) return
        val search = TaskSearch(workspaceId, agentId, ++nextSearch, targets)
        if (sendJson(search.command("grant_task_search").put("targets", JSONArray(targets.map { it.json() })))) {
            mutableState.update { it.copy(taskSearch = search) }
        }
    }

    fun retryTaskSearch(targets: List<SearchTarget>) {
        val cur = state.value
        val old = cur.taskSearch ?: return
        if (!cur.connected || targets.isEmpty() || old.pdf in listOf("sending", "extracting")) return
        if (!old.acceptsRetry(targets, cur.hosts)) {
            mutableState.update { it.copy(lastError = UiText.searchFailure) }
            return
        }
        val next = old.retry(++nextSearch, targets)
        val request = next.command("grant_task_search").put("targets", JSONArray(targets.map { it.json() }))
        if (sendJson(request)) mutableState.update { it.copy(taskSearch = next) }
    }

    fun cancelTaskSearch() {
        mutableState.update { it.copy(taskSearch = null) }
        if (state.value.connected) sendJson(JSONObject().put("type", "cancel_task_search"))
    }

    fun extractImages(device: String, revision: String, destination: String) {
        val search = state.value.taskSearch ?: return
        if (!search.canExtract(device, revision) || device == destination ||
            state.value.hosts.none { it.id == destination && it.type == "remote" && it.connected && it.pdfImages }
        ) return
        val request = search.command("extract_images").put("device", device).put("revision", revision)
            .put("destination", destination).put("allowRead", true).put("allowExtract", true)
        if (sendJson(request)) mutableState.update {
            it.copy(taskSearch = search.copy(destination = destination, pdf = "sending", images = emptyList(), partial = false))
        }
    }

    fun searchServer(query: String): Boolean {
        mutableState.update { it.copy(searchQuery = query, searchResults = emptyList(),
            searchLoading = true, searchError = null) }
        return searches.request(query)
    }

    fun listDirs(prefix: String, hostId: String? = null): Boolean {
        mutableState.update { it.copy(dirHostId = hostId, dirPrefix = prefix, dirSuggestions = emptyList(),
            dirLoading = true, dirError = null) }
        return directories.request(hostId to prefix)
    }

    fun refreshModels(hostId: String? = null): Boolean {
        val ok = sendJson(JSONObject().put("type", "refresh_models").apply { hostId?.let { put("hostId", it) } })
        if (ok && hostId != null) {
            mutableState.update { it.copy(refreshingModels = it.refreshingModels + hostId) }
        }
        return ok
    }

    fun restartServer() = sendJson(JSONObject().put("type", "restart_server"))

    // --- Live Surface commands ---

    fun listSurfaces(hostId: String? = null) =
        sendJson(
            JSONObject()
                .put("type", "surface_list")
                .put("requestId", "srv-${++surfaceRequestCounter}")
                .apply { hostId?.let { put("hostId", it) } },
        )

    private sealed interface Watch {
        data class Active(val requestId: String) : Watch
        data object Denied : Watch
    }

    private var watch: Watch? = null
    private val snapshotWake = MutableStateFlow(0L)
    private var pendingSnapshot: String? = null
        set(value) {
            if (field == value) return
            field = value
            snapshotWake.value++
        }
    private var snapshotStarted = 0L
    private var snapshotRtt = 250L
    private var snapshotInteractiveUntil = 0L
    @Volatile private var surfaceViewport: SurfaceViewport? = null
    private val peerBound: Boolean get() = activePeer.value != null
    private val activePeer = MutableStateFlow<SurfacePeerViewer?>(null)
    val surfacePeer = activePeer.asStateFlow()
    private data class SurfaceCandidate(val requestId: String, val ref: JSONObject? = null, val lan: String? = null)
    private data class LanRequest(val id: String, val viewer: SurfacePeerViewer, val result: CompletableDeferred<SurfaceLanOffer?>)
    private var lanOffer: LanRequest? = null
    private val surfaceCandidates = mutableMapOf<SurfacePeerViewer, SurfaceCandidate>()

    private fun handleWatchError(msg: JSONObject): Boolean {
        val candidate = surfaceCandidates.entries.firstOrNull { it.value.requestId == msg.string("requestId") }
        if (candidate != null) {
            val media = msg.string("code") == "media"
            surfaceCandidates.remove(candidate.key)
            candidate.key.rejectWatch(permissionDenied = !media)
            if (!media) {
                watch = Watch.Denied
                pendingSnapshot = null
                clearInputs()
            }
            return !media
        }
        val current = watch as? Watch.Active ?: return false
        if (msg.string("requestId") != current.requestId) return false
        val code = msg.string("code")
        val media = code == "media"
        val viewer = activePeer.value
        watch = null
        if (viewer != null) {
            viewer.rejectWatch(permissionDenied = !media)
            releaseSurfacePeer(viewer)
        }
        if (!media) {
            pendingSnapshot = null
            clearInputs()
            if (code == "denied") watch = Watch.Denied
            return true
        }
        if (viewer == null) return true
        // Desktop recovery owns its TURN trial. Data-only views can resume the snapshot immediately.
        if (!viewer.desktop) {
            bindSurface(viewer.host, viewer.surface, "server")
            requestSurfaceSnapshot(viewer.host, viewer.surface)
        }
        return false
    }

    fun prepareSurfaceCandidate(viewer: SurfacePeerViewer, ref: JSONObject): Boolean {
        val current = state.value
        if (watch == Watch.Denied || !current.connected || current.activeSurfaceId != viewer.surface ||
            current.activeSurfaceHostId != viewer.host || activePeer.value != null ||
            current.surfaces.none { it.hostId == viewer.host && it.id == viewer.surface && it.available }) return false
        val id = UUID.randomUUID().toString()
        if (!sendJson(surfacePeerWatch(viewer, id, ref).put("candidate", true))) return false
        surfaceCandidates[viewer] = SurfaceCandidate(id, ref)
        return true
    }

    suspend fun prepareSurfaceLan(viewer: SurfacePeerViewer): SurfaceLanOffer? {
        val current = state.value
        if (watch == Watch.Denied || !current.connected || current.activeSurfaceId != viewer.surface ||
            current.activeSurfaceHostId != viewer.host || activePeer.value != null || lanOffer != null) return null
        val request = LanRequest(UUID.randomUUID().toString(), viewer, CompletableDeferred())
        lanOffer = request
        try {
            if (!sendJson(JSONObject().put("type", "surface_lan").put("requestId", request.id)
                    .put("hostId", viewer.host).put("surfaceId", viewer.surface))) return null
            val offer = withTimeoutOrNull(DeviceKernel.peerDialMs(DeviceKernel.DIRECT).toLong()) {
                request.result.await()
            } ?: return null
            if (state.value.surfaceWatchRevision != current.surfaceWatchRevision || lanOffer !== request) return null
            surfaceCandidates[viewer] = SurfaceCandidate(request.id, lan = offer.session)
            return offer
        } finally {
            if (lanOffer === request) lanOffer = null
        }
    }

    fun promoteSurfaceCandidate(viewer: SurfacePeerViewer): Boolean {
        val candidate = surfaceCandidates[viewer] ?: return false
        if (watch == Watch.Denied || activePeer.value != null || !viewer.hasFrame()) return false
        val id = UUID.randomUUID().toString()
        if (!sendJson(surfacePeerWatch(viewer, id, candidate.ref).put("lan", candidate.lan))) return false
        surfaceCandidates.clear()
        watch = Watch.Active(id)
        pendingSnapshot = null
        activePeer.value = viewer
        snapshotWake.value++
        viewer.markSelected()
        mutableState.update { it.copy(desktopVideoFallback = false, surfaceError = null) }
        return true
    }

    private fun surfacePeerWatch(viewer: SurfacePeerViewer, request: String, ref: JSONObject?) =
        JSONObject().put("type", "surface_watch").put("hostId", viewer.host).put("requestId", request)
            .put("surfaceId", viewer.surface).put("tier", viewer.route.wire).put("peer", ref)

    fun renewSurfaceLan(viewer: SurfacePeerViewer, session: String): Boolean {
        if (activePeer.value !== viewer || watch == Watch.Denied) return false
        val id = UUID.randomUUID().toString()
        if (!sendJson(surfacePeerWatch(viewer, id, null).put("lan", session))) return false
        watch = Watch.Active(id)
        return true
    }

    fun desktopVideoFailed(target: RemoteSurfaceInfo, revision: Long, denied: Boolean = false) {
        mutableState.update {
            if (it.activeSurfaceHostId != target.hostId || it.activeSurfaceId != target.id ||
                it.surfaceWatchRevision != revision || !it.connected) it
            else if (denied) it.copy(surfaceError = it.surfaceError ?: UiText.surface_watch_denied)
            else it.copy(desktopVideoFallback = true)
        }
    }

    private fun resetSurfacePeer() {
        watch = null
        lanOffer?.result?.complete(null)
        lanOffer = null
        surfaceCandidates.keys.forEach(SurfacePeerViewer::stop)
        surfaceCandidates.clear()
        val old = activePeer.value
        activePeer.value = null
        snapshotWake.value++
        old?.stop()
        if (old?.desktop == true && old.hasFrame()) {
            pendingSnapshot = null
            mutableState.update { cur ->
                if (cur.activeSurfaceHostId != old.host || cur.activeSurfaceId != old.surface) cur
                else cur.copy(
                    surfaceFrameBytes = null, surfaceFrameWidth = 0, surfaceFrameHeight = 0,
                    surfaceFrameTier = "server", surfaceFrameRegion = null, surfaceOverlays = emptyList(),
                )
            }
        }
    }

    fun releaseSurfacePeer(viewer: SurfacePeerViewer) {
        surfaceCandidates.remove(viewer)
        if (activePeer.value !== viewer) return
        resetSurfacePeer()
        // End the old viewer's manual lease before any desktop redial.
        if (viewer.desktop) {
            pendingSnapshot = null
            clearInputs()
            sendJson(JSONObject().put("type", "surface_unwatch")
                .put("hostId", viewer.host).put("surfaceId", viewer.surface))
        }
    }

    fun watchSurface(hostId: String, surfaceId: String, tier: String = "server") {
        if (state.value.activeSurfaceHostId != hostId || state.value.activeSurfaceId != surfaceId) clearInputs()
        resetSurfacePeer()
        pendingSnapshot = null
        surfaceViewport = null
        mutableState.update {
            it.copy(
                activeSurfaceHostId = hostId, activeSurfaceId = surfaceId,
                surfaceWatchRevision = it.surfaceWatchRevision + 1, desktopVideoFallback = false,
                surfaceFrameBytes = null, surfaceFrameSeq = 0, surfaceFrameTier = tier,
                surfaceFrameWidth = 0, surfaceFrameHeight = 0, surfaceFrameRegion = null,
                surfaceGeometryEpoch = it.surfaces.firstOrNull { info ->
                    info.hostId == hostId && info.id == surfaceId
                }?.geometryEpoch ?: 0L,
                surfaceOverlays = emptyList(), surfaceError = null,
            )
        }
        bindSurface(hostId, surfaceId, tier)
    }

    fun refreshSurface(hostId: String, surfaceId: String) {
        val surface = state.value.surfaces.firstOrNull { it.hostId == hostId && it.id == surfaceId }
        if (surface?.projection == "idle" ||
            (surface?.kind == "desktop" && activePeer.value?.hasFrame() != true)) {
            watchSurface(hostId, surfaceId)
        } else requestSurfaceSnapshot(hostId, surfaceId)
    }

    fun bindSurface(hostId: String, surfaceId: String, tier: String, peer: JSONObject? = null,
                    viewer: SurfacePeerViewer? = null) {
        val cur = mutableState.value
        if (!cur.connected || cur.activeSurfaceId != surfaceId || cur.activeSurfaceHostId != hostId) return
        require((peer == null) == (viewer == null))
        require(viewer == null || (viewer.host == hostId && viewer.surface == surfaceId && viewer.route.wire == tier))
        if (watch == Watch.Denied) {
            viewer?.rejectWatch(permissionDenied = true)
            return
        }
        if (viewer != null && cur.surfaces.any { it.hostId == hostId && it.id == surfaceId && !it.available }) {
            viewer.stop()
            return
        }
        if (activePeer.value !== viewer) resetSurfacePeer()
        if (viewer != null && !viewer.desktop) pendingSnapshot = null
        val attempt = Watch.Active(UUID.randomUUID().toString())
        if (sendJson(JSONObject().put("type", "surface_watch").put("hostId", hostId)
                .put("requestId", attempt.requestId)
                .put("surfaceId", surfaceId).put("tier", tier).put("peer", peer))) {
            watch = attempt
            activePeer.value = viewer
        }
    }

    fun receiveSurfacePacket(host: String, id: String, msg: JSONObject, payload: ByteArray?, snapshot: Boolean = false) {
        val cur = mutableState.value
        if (!cur.connected || cur.activeSurfaceHostId != host || cur.activeSurfaceId != id ||
            msg.optString("hostId") != host) return
        if (msg.optString("type") == "surface_overlay") {
            if (msg.optLong("geometryEpoch", cur.surfaceGeometryEpoch) != cur.surfaceGeometryEpoch) return
            val body = msg.optJSONObject("overlay") ?: return
            if (body.optString("surfaceId") != id) return
            val item = SurfaceOverlayItem.parse(body) ?: return
            mutableState.update { it.copy(surfaceOverlays = (it.surfaceOverlays + item).takeLast(12)) }
            return
        }
        if (msg.optString("type") != "surface_frame") return
        val meta = msg.optJSONObject("meta") ?: return
        if (meta.optString("surfaceId") != id) return
        val rawRegion = meta.optJSONObject("region")
        val region = rawRegion?.let {
            val source = cur.surfaces.firstOrNull { it.hostId == host && it.id == id } ?: return
            SurfaceFrameRegion.read(it, source.width, source.height) ?: return
        }
        val viewer = activePeer.value
        if (meta.optString("tier") == "server") {
            if (region != null && surfaceViewport == null) return
            if (viewer != null && (!snapshot || !viewer.desktop || (region == null && viewer.hasFrame()))) return
        } else if (snapshot || viewer == null) return
        val epoch = msg.optLong("geometryEpoch", cur.surfaceGeometryEpoch)
        if (epoch < cur.surfaceGeometryEpoch) return
        val bytes = payload ?: runCatching { java.util.Base64.getDecoder().decode(msg.getString("data")) }.getOrNull() ?: return
        if (bytes.isEmpty() || meta.optInt("bytes", bytes.size) != bytes.size) return
        mutableState.update {
            it.copy(surfaceFrameBytes = bytes, surfaceFrameSeq = meta.optLong("seq", it.surfaceFrameSeq + 1),
                surfaceFrameWidth = meta.optInt("width"), surfaceFrameHeight = meta.optInt("height"),
                surfaceFrameTier = meta.optString("tier"), surfaceGeometryEpoch = epoch, surfaceFrameRegion = region,
                surfaceOverlays = if (it.surfaceGeometryEpoch == epoch) it.surfaceOverlays else emptyList(),
                surfaceError = null)
        }
    }

    fun unwatchSurface(hostId: String, surfaceId: String) {
        if (state.value.activeSurfaceHostId == hostId && state.value.activeSurfaceId == surfaceId) {
            clearInputs()
            pendingSnapshot = null
            surfaceViewport = null
            resetSurfacePeer()
        }
        sendJson(JSONObject().put("type", "surface_unwatch").put("hostId", hostId).put("surfaceId", surfaceId))
        mutableState.update {
            if (it.activeSurfaceHostId == hostId && it.activeSurfaceId == surfaceId) {
                it.copy(activeSurfaceHostId = null, activeSurfaceId = null, surfaceFrameBytes = null, surfaceOverlays = emptyList())
            } else it
        }
    }

    fun updateSurfaceViewport(hostId: String, surfaceId: String, viewport: SurfaceViewport?) {
        val cur = state.value
        if (cur.activeSurfaceHostId != hostId || cur.activeSurfaceId != surfaceId || surfaceViewport == viewport) return
        surfaceViewport = viewport
        if (viewport == null && activePeer.value?.video?.receivedFrame() == true) {
            mutableState.update { if (it.surfaceFrameRegion == null) it else
                it.copy(surfaceFrameRegion = null, surfaceFrameBytes = null) }
        }
        snapshotWake.value++
    }

    fun directViewport(viewer: SurfacePeerViewer): JSONObject? = surfaceViewport
        ?.takeIf { activePeer.value === viewer }
        ?.wire(state.value.surfaceGeometryEpoch)

    private fun canRequestSnapshot(hostId: String, surfaceId: String): Boolean {
        val cur = mutableState.value
        val active = activePeer.value
        return cur.connected && foreground && active?.lan != true &&
            active?.video?.receivedFrame() != true && (!peerBound || surfaceViewport != null) &&
            watch != Watch.Denied && cur.activeSurfaceHostId == hostId && cur.activeSurfaceId == surfaceId
    }

    fun requestSurfaceSnapshot(hostId: String, surfaceId: String, interactive: Boolean = false) {
        if (!canRequestSnapshot(hostId, surfaceId)) return
        val cur = state.value
        val now = android.os.SystemClock.elapsedRealtime()
        if (interactive) snapshotInteractiveUntil = now + 2000
        if (pendingSnapshot != null && now - snapshotStarted < 12_000L) return
        val request = "snap-" + ++surfaceRequestCounter
        if (sendJson(JSONObject().put("type", "surface_snapshot").put("requestId", request)
                .put("hostId", hostId).put("surfaceId", surfaceId).apply {
                    surfaceViewport?.let { put("viewport", it.wire(cur.surfaceGeometryEpoch)) }
                })) {
            pendingSnapshot = request
            snapshotStarted = now
        }
    }

    private fun completeSurfaceSnapshot() {
        val elapsed = android.os.SystemClock.elapsedRealtime() - snapshotStarted
        snapshotRtt = (snapshotRtt * 7 + elapsed.coerceIn(0, 12_000) * 3) / 10
        pendingSnapshot = null
    }

    suspend fun pollSurfaceSnapshots(hostId: String, surfaceId: String) {
        while (currentCoroutineContext().isActive) {
            val previous = snapshotWake.value
            if (!canRequestSnapshot(hostId, surfaceId)) {
                snapshotWake.first { it != previous }
                continue
            }
            requestSurfaceSnapshot(hostId, surfaceId)
            val request = pendingSnapshot
            if (request != null && withTimeoutOrNull(12_000) { snapshotWake.first { pendingSnapshot != request } } == null) {
                snapshotRtt = 12_000
            }
            val interactive = android.os.SystemClock.elapsedRealtime() < snapshotInteractiveUntil
            delay(DeviceKernel.snapshotDelayMs(snapshotRtt.toInt(), if (interactive) 1 else 0).toLong())
        }
    }

    fun delegationWorkspace() = state.value.workspaces.firstOrNull {
        it.id == activeWorkspaceId && !it.isArchived && it.projectLink?.isolated != true
    }

    fun delegateSurface(target: RemoteSurfaceInfo, workspaceId: String, member: String, grant: SurfaceGrant): Boolean {
        val workspace = delegationWorkspace()?.takeIf { it.id == workspaceId } ?: return false
        val agent = workspace.agents.find { it.id == member } ?: return false
        val current = state.value
        if (!foreground || readySocket == null || readySocket !== socket || !target.agentControl) return false
        if (current.surfaceGrants(target.hostId, workspace, agent).none { it.enabled && it.grant == grant }) return false
        return sendJson(JSONObject().put("type", "surface_delegate")
            .put("hostId", target.hostId).put("surfaceId", target.id)
            .put("agentId", member).put("workspaceId", workspaceId).put("ttlMs", 300_000)
            .apply { if (grant == SurfaceGrant.READ_ONLY) put("readOnly", true) }
            .apply { if (target.leaseHolder == "human") put("release", target.leaseId) })
    }

    fun grantSurfaceLease(hostId: String, surfaceId: String, holder: String = "human", ttlMs: Long = 120_000L, workspaceId: String? = null) =
        sendJson(
            JSONObject()
                .put("type", "surface_lease_grant")
                .put("hostId", hostId)
                .put("surfaceId", surfaceId)
                .put("holder", holder)
                .apply { workspaceId?.let { put("workspaceId", it) } }
                .put("ttlMs", ttlMs),
        )

    @Synchronized
    fun revokeSurfaceLease(hostId: String, surfaceId: String, leaseId: String? = null, reason: String = "user revoked"): Boolean {
        val current = inputs
        if (current?.host == hostId && current.surface == surfaceId &&
            (leaseId == null || leaseId == current.lease)) current.close()
        return sendJson(
            JSONObject()
                .put("type", "surface_lease_revoke")
                .put("hostId", hostId)
                .put("surfaceId", surfaceId)
                .put("reason", reason)
                .apply { leaseId?.let { put("leaseId", it) } },
        )
    }

    private var inputs: InputWindow? = null

    @Synchronized private fun clearInputs() {
        inputs?.close()
        inputs = null
    }

    @Synchronized private fun syncSurfaceAccess(info: RemoteSurfaceInfo) {
        val active = state.value
        if (!info.available && active.activeSurfaceHostId == info.hostId && active.activeSurfaceId == info.id) {
            pendingSnapshot = null
            if (watch != Watch.Denied) resetSurfacePeer()
        }
        val current = inputs ?: return
        if (info.hostId == current.host && info.id == current.surface &&
            (info.leaseId != current.lease || info.leaseHolder != "human" || !info.available)) current.close()
    }

    fun receivePeerInputReceipt(viewer: SurfacePeerViewer, msg: JSONObject) {
        if (activePeer.value !== viewer) return
        main.post { if (activePeer.value === viewer) inputReceipt(msg) }
    }

    @Synchronized private fun inputReceipt(message: JSONObject) {
        inputs?.receipt(message)
    }

    @Synchronized
    fun sendHumanInput(
        hostId: String,
        surfaceId: String,
        leaseId: String,
        input: JSONObject,
        geometryEpoch: Long? = null,
    ): Boolean {
        val current = state.value
        if (!foreground || !current.connected || watch == Watch.Denied || current.activeSurfaceHostId != hostId ||
            current.activeSurfaceId != surfaceId ||
            current.surfaces.any { it.hostId == hostId && it.id == surfaceId && !it.available } ||
            (geometryEpoch != null && current.surfaceGeometryEpoch != geometryEpoch)) return false
        if (inputs?.lease != leaseId) {
            clearInputs()
            inputs = InputWindow(hostId, surfaceId, leaseId, main, { packet ->
                foreground && state.value.connected &&
                    ((peerBound && activePeer.value?.sendInput(packet) == true) || sendJson(packet))
            }) {
                revokeSurfaceLease(hostId, surfaceId, leaseId, "input_reset")
                mutableState.update { it.copy(surfaceError = UiText.connection_failed) }
            }
        }
        val packet = JSONObject()
                .put("type", "surface_human_input")
                .put("hostId", hostId)
                .put("surfaceId", surfaceId)
                .put("leaseId", leaseId)
                .put("input", input)
                .apply { if (geometryEpoch != null) put("geometryEpoch", geometryEpoch) }
        return inputs?.submit(packet) == true
    }

    val contentCache: WorkspaceContentCache = WorkspaceContentCache()

    val api: CenterApiClient = CenterApiClient(
        httpClient = { httpClient },
        currentAddress = { address },
        hostedUploads = { sendAckSupported },
    )

    // --- Authenticated HTTP REST endpoint delegates (with shared LRU cache) ---

    suspend fun uploadImage(context: Context, uri: Uri, displayName: String): Result<MessageImage> =
        api.uploadImage(context, uri, displayName)

    fun peekCachedFile(
        workspaceId: String,
        path: String,
        isProject: Boolean = false,
        shared: SharedFile? = null,
    ): FileViewResult? = contentCache.peekFile(workspaceId, path, isProject, shared)?.value

    fun isCachedFileFresh(
        workspaceId: String,
        path: String,
        isProject: Boolean = false,
        shared: SharedFile? = null,
    ): Boolean = contentCache.isFileFresh(contentCache.peekFile(workspaceId, path, isProject, shared))

    suspend fun fetchFile(
        workspaceId: String,
        path: String,
        isProject: Boolean = false,
        shared: SharedFile? = null,
        forceRefresh: Boolean = false,
    ): FileViewResult {
        if (!forceRefresh) {
            val cached = contentCache.peekFile(workspaceId, path, isProject, shared)
            if (contentCache.isFileFresh(cached)) return cached!!.value
        }
        val fetched = api.fetchFile(workspaceId, path, isProject, shared)
        if (fetched.error == null) {
            contentCache.putFile(workspaceId, path, fetched, isProject, shared)
        }
        return fetched
    }

    fun rawFileUrl(workspaceId: String, path: String, isProject: Boolean = false, shared: SharedFile? = null): String? =
        api.rawFileUrl(workspaceId, path, isProject, shared)

    fun pdfChunkSession(url: String) = api.pdfChunkSession(url)

    fun peekCachedPdf(url: String): ByteArray? = contentCache.peekPdf(url)?.value

    suspend fun fetchRawBytes(url: String, maxBytes: Int = 24 * 1024 * 1024, forceRefresh: Boolean = false): Result<ByteArray> {
        if (!forceRefresh) {
            contentCache.peekPdf(url)?.let { return Result.success(it.value) }
        }
        return api.fetchRawBytes(url, maxBytes).onSuccess { bytes ->
            contentCache.putPdf(url, bytes)
        }
    }

    fun peekCachedDiffList(workspaceId: String): GitChangesResult? =
        contentCache.peekDiffList(workspaceId)?.value

    fun isCachedDiffListFresh(workspaceId: String): Boolean =
        contentCache.isDiffListFresh(contentCache.peekDiffList(workspaceId))

    suspend fun fetchDiffList(workspaceId: String, forceRefresh: Boolean = false): Result<GitChangesResult> {
        if (!forceRefresh) {
            val cached = contentCache.peekDiffList(workspaceId)
            if (contentCache.isDiffListFresh(cached)) return Result.success(cached!!.value)
        }
        return api.fetchDiffList(workspaceId).onSuccess { res ->
            contentCache.putDiffList(workspaceId, res)
        }
    }

    fun peekCachedFileDiff(workspaceId: String, file: GitChangedFile, against: String): FileDiff? =
        contentCache.peekFileDiff(workspaceId, file.path, against, file.status)?.value

    fun isCachedFileDiffFresh(workspaceId: String, file: GitChangedFile, against: String): Boolean =
        contentCache.isFileDiffFresh(contentCache.peekFileDiff(workspaceId, file.path, against, file.status))

    suspend fun fetchFileDiff(
        workspaceId: String,
        file: GitChangedFile,
        against: String,
        forceRefresh: Boolean = false,
    ): Result<FileDiff> {
        if (!forceRefresh) {
            val cached = contentCache.peekFileDiff(workspaceId, file.path, against, file.status)
            if (contentCache.isFileDiffFresh(cached)) return Result.success(cached!!.value)
        }
        return api.fetchFileDiff(workspaceId, file, against).onSuccess { diff ->
            contentCache.putFileDiff(workspaceId, file.path, against, file.status, diff)
        }
    }

    suspend fun fetchRemoteSettings(hostId: String?): Result<RemoteSettingsSnapshot> =
        api.fetchRemoteSettings(hostId)

    suspend fun patchRemoteSettings(hostId: String?, version: String, changes: JSONArray): Result<RemoteSettingsSnapshot> =
        api.patchRemoteSettings(hostId, version, changes)

    suspend fun patchHarnessSettings(hostId: String?, payload: JSONObject): Result<RemoteSettingsSnapshot> =
        api.patchSettings(hostId, payload)

    suspend fun listRegisteredNodes(): Result<List<RegisteredNode>?> =
        api.listRegisteredNodes()

    suspend fun registerNode(id: String, label: String?): Result<IssuedNodeCredentials> =
        api.registerNode(id, label)

    suspend fun revokeNode(id: String): Result<Unit> =
        api.revokeNode(id)

    fun close() {
        closed = true
        main.removeCallbacks(heartbeatTask)
        disconnectSocket()
        httpClient.dispatcher.executorService.shutdown()
    }

    companion object {
        private const val PROBE_TIMEOUT_MS = 5_000L
        private const val HEARTBEAT_MS = 30_000L
    }
}
