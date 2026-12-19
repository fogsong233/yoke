package com.arteam.node.client

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Handler
import android.os.Looper
import com.arteam.node.CenterAddress
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.URLEncoder
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.withContext
import okhttp3.FormBody
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONArray
import org.json.JSONObject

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

    @Volatile
    private var address: CenterAddress? = null
    private var socket: WebSocket? = null
    private var foreground = true
    private var closed = false
    private var sendAckSupported = false
    private var reconnectDelayMs = 2_000L
    private var surfaceRequestCounter = 0
    private val pendingEvents = ArrayList<StreamMerger.PendingStreamEvent>()
    private var flushScheduled = false
    private val pendingDetailRefetches = LinkedHashSet<String>()
    private val pendingSends = ConcurrentHashMap<String, String>()
    @Volatile
    private var activeWorkspaceId: String? = null
    private var probeInFlight = false
    private val reconnectTask = Runnable { connectLocked() }
    private val probeTask = Runnable {
        if (!probeInFlight) return@Runnable
        probeInFlight = false
        val dead = socket
        socket = null
        dead?.close(1001, "probe timeout")
        onSocketClosed(dead, 1006)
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
        activeWorkspaceId = workspaceId
    }

    private fun exactJsonBody(json: String) =
        json.toByteArray(Charsets.UTF_8).toRequestBody("application/json".toMediaType())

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

    private fun disconnectSocket() {
        main.removeCallbacks(reconnectTask)
        main.removeCallbacks(probeTask)
        main.removeCallbacks(flushTask)
        flushScheduled = false
        pendingEvents.clear()
        pendingSends.clear()
        probeInFlight = false
        val old = socket
        socket = null
        old?.close(1000, "client reset")
        mutableState.update { it.copy(connected = false, refreshingModels = emptySet()) }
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
                            socket = null
                            probeInFlight = false
                            main.removeCallbacks(probeTask)
                            main.removeCallbacks(reconnectTask)
                            mutableState.update {
                                it.copy(
                                    connected = false,
                                    authRequired = true,
                                    authError = if (code == 403) "Center 拒绝访问，请重新登录" else null,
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

    private fun onSocketClosed(closedSocket: WebSocket?, code: Int) {
        if (socket !== closedSocket && closedSocket != null) return
        socket = null
        probeInFlight = false
        main.removeCallbacks(probeTask)
        val hadPendingSends = pendingSends.isNotEmpty()
        pendingSends.clear()
        mutableState.update { cur ->
            cur.copy(
                connected = false,
                refreshingModels = emptySet(),
                hosts = cur.hosts.map { if (it.metrics != null) it.copy(metrics = null) else it },
                lastError = if (hadPendingSends && code != 1000 && code != 1008) "连接已断开，请确认消息是否送达" else cur.lastError,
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
            main.postDelayed(reconnectTask, reconnectDelayMs)
            reconnectDelayMs = (reconnectDelayMs * 2).coerceAtMost(15_000L)
        }
    }

    private fun checkAuthRedirect() {
        val target = address ?: return
        thread(name = "arteam-auth-check", isDaemon = true) {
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
                    socket = null
                    mutableState.update { it.copy(connected = false, authRequired = true) }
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

    suspend fun login(password: String, username: String? = null): LoginResult = withContext(Dispatchers.IO) {
        val target = address ?: return@withContext LoginResult.Failure("未配置 Center 地址")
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
                    resp.code == 401 -> LoginResult.Failure("密码或账号错误，请重试")
                    resp.code == 403 -> LoginResult.Failure("Center 拒绝登录请求（Origin 校验失败）")
                    resp.code == 503 -> LoginResult.Failure("Center 服务暂时不可用，请稍后重试")
                    else -> LoginResult.Failure("登录失败（HTTP ${resp.code}）")
                }
            }
            main.post {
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
            val msg = "无法连接 Center：${e.message ?: "网络异常"}"
            main.post { mutableState.update { it.copy(authChecking = false, authError = msg) } }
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
                val cfg = msg.optJSONObject("config") ?: JSONObject()
                sendAckSupported = cfg.optJSONObject("capabilities")?.optBoolean("sendAck") == true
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
            }
            "workspace_updated" -> {
                val info = WorkspaceInfo.parse(msg.optJSONObject("workspace")) ?: return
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
            "workspace_created" -> {
                val info = WorkspaceInfo.parse(msg.optJSONObject("workspace")) ?: return
                mutableState.update { cur ->
                    if (cur.workspaces.any { it.id == info.id }) cur
                    else cur.copy(workspaces = cur.workspaces + info)
                }
            }
            "workspace_deleted" -> {
                val wsId = msg.optStringOrNull("workspaceId") ?: return
                mutableState.update { cur -> cur.copy(workspaces = cur.workspaces.filterNot { it.id == wsId }) }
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
                mutableState.update { it.copy(hosts = hosts) }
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
                flushPendingEvents()
                mutableState.update { cur ->
                    cur.copy(
                        workspaces = cur.workspaces.map { w ->
                            if (w.id != wsId) return@map w
                            if (!w.messagesLoaded) {
                                if (before != null) w
                                else w.copy(messages = incoming, hasMore = hasMore, messagesLoaded = true, loadingOlder = false)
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
                updateAgent(wsId, agentId) { it.copy(busy = busy) }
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
                val query = msg.optString("query")
                val hits = msg.optJSONArray("hits")?.toObjects(SearchHit::parse).orEmpty()
                mutableState.update { it.copy(searchQuery = query, searchResults = hits) }
            }
            "dirs" -> {
                val hostId = msg.optStringOrNull("hostId")
                val prefix = msg.optString("prefix")
                val dirs = msg.optJSONArray("dirs")?.toStrings().orEmpty()
                mutableState.update { it.copy(dirHostId = hostId, dirPrefix = prefix, dirSuggestions = dirs) }
            }
            "system_status" -> {
                SystemStatus.parse(msg)?.let { status ->
                    mutableState.update { it.copy(systemStatus = status) }
                }
            }
            "surface_list", "surface_state" -> {
                val surfaces = msg.optJSONArray("surfaces")?.toObjects(RemoteSurfaceInfo::parse)
                    ?: listOfNotNull(RemoteSurfaceInfo.parse(msg.optJSONObject("surface")))
                val epoch = msg.optLong("geometryEpoch", mutableState.value.surfaceGeometryEpoch)
                if (surfaces.isNotEmpty() || msg.optString("type") == "surface_list") {
                    mutableState.update { cur ->
                        val next = if (msg.optString("type") == "surface_list") {
                            val byHost = surfaces.firstOrNull()?.hostId ?: msg.optStringOrNull("hostId")
                            if (byHost != null) cur.surfaces.filterNot { it.hostId == byHost } + surfaces
                            else surfaces
                        } else {
                            val map = cur.surfaces.associateBy { "${it.hostId}/${it.id}" }.toMutableMap()
                            for (s in surfaces) map["${s.hostId}/${s.id}"] = s
                            map.values.toList()
                        }
                        cur.copy(surfaces = next, surfaceGeometryEpoch = epoch)
                    }
                }
            }
            "surface_frame" -> {
                val meta = msg.optJSONObject("meta") ?: return
                val data = msg.optStringOrNull("data") ?: return
                val bytes = runCatching { java.util.Base64.getDecoder().decode(data) }.getOrNull() ?: return
                val epoch = msg.optLong("geometryEpoch", mutableState.value.surfaceGeometryEpoch)
                mutableState.update {
                    it.copy(
                        surfaceFrameBytes = bytes,
                        surfaceFrameSeq = meta.optLong("seq", it.surfaceFrameSeq + 1),
                        surfaceFrameWidth = meta.optInt("width", it.surfaceFrameWidth),
                        surfaceFrameHeight = meta.optInt("height", it.surfaceFrameHeight),
                        surfaceFrameTier = meta.optString("tier", "server"),
                        surfaceGeometryEpoch = epoch,
                        surfaceError = null,
                    )
                }
            }
            "surface_overlay" -> {
                val overlay = SurfaceOverlayItem.parse(msg.optJSONObject("overlay")) ?: return
                mutableState.update { cur ->
                    val trimmed = (cur.surfaceOverlays + overlay).takeLast(12)
                    cur.copy(surfaceOverlays = trimmed)
                }
            }
            "surface_error" -> {
                val err = msg.optStringOrNull("message") ?: return
                val op = msg.optStringOrNull("operation")
                if (op != "surface_watch") {
                    mutableState.update { it.copy(surfaceError = err, lastError = err) }
                }
            }
            "error" -> {
                val err = msg.optStringOrNull("message") ?: return
                mutableState.update { it.copy(lastError = err) }
            }
            "pong" -> Unit
            "send_ack" -> {
                val clientId = msg.optStringOrNull("clientId")
                if (clientId != null) pendingSends.remove(clientId)
                val ok = !msg.has("ok") || msg.optBoolean("ok", true)
                if (!ok) {
                    val err = msg.optStringOrNull("error")?.takeIf { it.isNotBlank() } ?: "消息发送失败"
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
        val ws = socket ?: return false
        return ws.send(payload.toString())
    }

    fun clearError() {
        mutableState.update { it.copy(lastError = null, surfaceError = null) }
    }

    // --- Workspace / Session / Agent commands ---

    fun loadMessages(wsId: String, before: Long? = null, limit: Int = if (before != null) 50 else 30) {
        if (before != null) {
            mutableState.update { cur ->
                cur.copy(workspaces = cur.workspaces.map { if (it.id == wsId) it.copy(loadingOlder = true) else it })
            }
        }
        sendJson(
            JSONObject().put("type", "load_messages").put("workspaceId", wsId).put("limit", limit).apply {
                if (before != null) put("before", before)
            },
        )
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
        val payload = JSONObject()
            .put("type", "send_message")
            .put("workspaceId", wsId)
            .put("content", content)
        if (!target.isNullOrBlank()) payload.put("target", target)
        if (images.isNotEmpty()) payload.put("images", JSONArray(images.map(MessageImage::toJson)))
        if (quote != null) payload.put("quote", quote)
        if (deliveryMode == "queue") payload.put("delivery", "queue")
        val clientId = if (sendAckSupported) UUID.randomUUID().toString() else null
        if (clientId != null) {
            payload.put("clientId", clientId)
            pendingSends[clientId] = wsId
        }
        val ok = sendJson(payload)
        if (!ok) {
            if (clientId != null) pendingSends.remove(clientId)
            mutableState.update { it.copy(lastError = "未连接，消息未发送") }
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

    fun promoteTask(wsId: String, name: String) =
        sendJson(JSONObject().put("type", "promote_task").put("workspaceId", wsId).put("name", name))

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

    fun createWorkspace(name: String, path: String, hostId: String, projectName: String? = null) =
        sendJson(
            JSONObject()
                .put("type", "create_workspace")
                .put("name", name)
                .put("path", path)
                .put("hostId", hostId)
                .apply { if (!projectName.isNullOrBlank()) put("projectName", projectName) },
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

    fun searchServer(query: String) =
        sendJson(JSONObject().put("type", "search").put("query", query))

    fun listDirs(prefix: String, hostId: String? = null) =
        sendJson(JSONObject().put("type", "list_dirs").put("prefix", prefix).apply { hostId?.let { put("hostId", it) } })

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

    fun watchSurface(hostId: String, surfaceId: String, tier: String = "server") {
        mutableState.update {
            it.copy(
                activeSurfaceHostId = hostId,
                activeSurfaceId = surfaceId,
                surfaceFrameBytes = null,
                surfaceOverlays = emptyList(),
                surfaceError = null,
            )
        }
        sendJson(
            JSONObject()
                .put("type", "surface_watch")
                .put("hostId", hostId)
                .put("surfaceId", surfaceId)
                .put("tier", tier),
        )
        requestSurfaceSnapshot(hostId, surfaceId)
    }

    fun unwatchSurface(hostId: String, surfaceId: String) {
        sendJson(JSONObject().put("type", "surface_unwatch").put("hostId", hostId).put("surfaceId", surfaceId))
        mutableState.update {
            if (it.activeSurfaceHostId == hostId && it.activeSurfaceId == surfaceId) {
                it.copy(activeSurfaceHostId = null, activeSurfaceId = null, surfaceFrameBytes = null, surfaceOverlays = emptyList())
            } else it
        }
    }

    fun requestSurfaceSnapshot(hostId: String, surfaceId: String) =
        sendJson(
            JSONObject()
                .put("type", "surface_snapshot")
                .put("requestId", "snap-${++surfaceRequestCounter}")
                .put("hostId", hostId)
                .put("surfaceId", surfaceId),
        )

    fun grantSurfaceLease(hostId: String, surfaceId: String, holder: String = "human", ttlMs: Long = 120_000L) =
        sendJson(
            JSONObject()
                .put("type", "surface_lease_grant")
                .put("hostId", hostId)
                .put("surfaceId", surfaceId)
                .put("holder", holder)
                .put("ttlMs", ttlMs),
        )

    fun revokeSurfaceLease(hostId: String, surfaceId: String, leaseId: String? = null, reason: String = "user revoked") =
        sendJson(
            JSONObject()
                .put("type", "surface_lease_revoke")
                .put("hostId", hostId)
                .put("surfaceId", surfaceId)
                .put("reason", reason)
                .apply { leaseId?.let { put("leaseId", it) } },
        )

    fun sendHumanInput(
        hostId: String,
        surfaceId: String,
        leaseId: String,
        input: JSONObject,
        geometryEpoch: Long? = null,
    ) =
        sendJson(
            JSONObject()
                .put("type", "surface_human_input")
                .put("hostId", hostId)
                .put("surfaceId", surfaceId)
                .put("leaseId", leaseId)
                .put("input", input)
                .apply { if (geometryEpoch != null) put("geometryEpoch", geometryEpoch) },
        )

    // --- Authenticated HTTP REST endpoints ---

    suspend fun uploadImage(context: Context, uri: Uri, displayName: String): Result<MessageImage> =
        withContext(Dispatchers.IO) {
            runCatching {
                val target = address ?: error("未配置 Center 地址")
                val rawBytes = context.contentResolver.openInputStream(uri)?.use { it.readBytes() }
                    ?: error("无法读取图片")
                val (payload, mime) = prepareUploadImage(rawBytes)
                val req = Request.Builder()
                    .url(target.origin + "/upload")
                    .header("Origin", target.origin)
                    .header("Content-Type", mime)
                    .header("X-Filename", URLEncoder.encode(displayName, "UTF-8").replace("+", "%20"))
                    .post(payload.toRequestBody(mime.toMediaType()))
                    .build()
                httpClient.newCall(req).execute().use { resp ->
                    val body = resp.body?.string().orEmpty()
                    if (!resp.isSuccessful) {
                        val err = runCatching { JSONObject(body).optString("error") }.getOrNull()
                        error(err?.takeIf { it.isNotBlank() } ?: "上传失败 (HTTP ${resp.code})")
                    }
                    val json = JSONObject(body)
                    MessageImage(json.optString("name", displayName), json.getString("url"))
                }
            }
        }

    private fun prepareUploadImage(raw: ByteArray): Pair<ByteArray, String> {
        val detected = detectImageMime(raw)
        if (raw.size <= 4 * 1024 * 1024 && detected != null) return raw to detected
        val bmp = BitmapFactory.decodeByteArray(raw, 0, raw.size)
            ?: return raw to (detected ?: "application/octet-stream")
        val maxDim = 1600
        val w = bmp.width
        val h = bmp.height
        val scaled = if (maxOf(w, h) > maxDim) {
            val ratio = maxDim.toFloat() / maxOf(w, h)
            Bitmap.createScaledBitmap(bmp, (w * ratio).toInt().coerceAtLeast(1), (h * ratio).toInt().coerceAtLeast(1), true)
        } else bmp
        val out = ByteArrayOutputStream()
        scaled.compress(Bitmap.CompressFormat.JPEG, 85, out)
        if (scaled !== bmp) scaled.recycle()
        bmp.recycle()
        return out.toByteArray() to "image/jpeg"
    }

    private fun detectImageMime(bytes: ByteArray): String? {
        if (bytes.size < 12) return null
        return when {
            bytes[0] == 0x89.toByte() && bytes[1] == 0x50.toByte() && bytes[2] == 0x4E.toByte() && bytes[3] == 0x47.toByte() -> "image/png"
            bytes[0] == 0xFF.toByte() && bytes[1] == 0xD8.toByte() && bytes[2] == 0xFF.toByte() -> "image/jpeg"
            bytes[0] == 'G'.code.toByte() && bytes[1] == 'I'.code.toByte() && bytes[2] == 'F'.code.toByte() -> "image/gif"
            bytes[0] == 'R'.code.toByte() && bytes[1] == 'I'.code.toByte() && bytes[2] == 'F'.code.toByte() &&
                bytes[8] == 'W'.code.toByte() && bytes[9] == 'E'.code.toByte() && bytes[10] == 'B'.code.toByte() && bytes[11] == 'P'.code.toByte() -> "image/webp"
            else -> null
        }
    }

    suspend fun fetchFile(workspaceId: String, path: String, isProject: Boolean = false): FileViewResult =
        withContext(Dispatchers.IO) {
            val target = address ?: return@withContext FileViewResult(path, kind = "error", isDirectory = false, error = "未配置 Center 地址")
            val key = if (isProject) "project" else "ws"
            val encId = URLEncoder.encode(workspaceId, "UTF-8")
            val encPath = URLEncoder.encode(path, "UTF-8")
            val url = "${target.origin}/api/file?$key=$encId&path=$encPath"
            runCatching {
                val req = Request.Builder().url(url).header("Origin", target.origin).get().build()
                httpClient.newCall(req).execute().use { resp ->
                    val body = resp.body?.string().orEmpty()
                    if (!resp.isSuccessful) {
                        val err = runCatching { JSONObject(body).optString("error") }.getOrNull()
                        return@use FileViewResult(path, kind = "error", isDirectory = false, error = err ?: "HTTP ${resp.code}")
                    }
                    val json = JSONObject(body)
                    val entries = json.optJSONArray("entries")?.toObjects(DirEntryItem::parse)
                    val rawKind = json.optString("kind").takeIf { it.isNotBlank() }
                    val kind = rawKind ?: when {
                        entries != null || json.optString("type") == "directory" -> "dir"
                        json.optBoolean("image", false) -> "image"
                        json.optBoolean("binary", false) -> "binary"
                        else -> "text"
                    }
                    when (kind) {
                        "dir" -> FileViewResult(
                            path = json.optString("path", path),
                            isDirectory = true,
                            kind = "dir",
                            entries = entries.orEmpty(),
                        )
                        "image" -> FileViewResult(
                            path = json.optString("path", path),
                            isDirectory = false,
                            kind = "image",
                            isImage = true,
                            size = json.optLong("size", 0L),
                        )
                        "binary" -> FileViewResult(
                            path = json.optString("path", path),
                            isDirectory = false,
                            kind = "binary",
                            binary = true,
                            size = json.optLong("size", 0L),
                        )
                        else -> FileViewResult(
                            path = json.optString("path", path),
                            isDirectory = false,
                            kind = "text",
                            content = json.optStringOrNull("content"),
                            truncated = json.optBoolean("truncated", false),
                            size = json.optLong("size", 0L),
                            totalLines = json.optInt("totalLines", 0),
                        )
                    }
                }
            }.getOrElse { FileViewResult(path, kind = "error", isDirectory = false, error = it.message ?: "读取失败") }
        }

    fun rawFileUrl(workspaceId: String, path: String, isProject: Boolean = false): String? {
        val target = address ?: return null
        val key = if (isProject) "project" else "ws"
        val encId = URLEncoder.encode(workspaceId, "UTF-8")
        val encPath = URLEncoder.encode(path, "UTF-8")
        return "${target.origin}/api/file/raw?$key=$encId&path=$encPath"
    }

    suspend fun fetchRawBytes(url: String, maxBytes: Int = 24 * 1024 * 1024): Result<ByteArray> =
        withContext(Dispatchers.IO) {
            runCatching {
                val target = address ?: error("未配置 Center 地址")
                val parsed = CenterAddress.parse(url) ?: error("无效地址")
                require(parsed.origin == target.origin) { "仅允许读取当前 Center 同源资源" }
                val req = Request.Builder().url(url).header("Origin", target.origin).get().build()
                httpClient.newCall(req).execute().use { resp ->
                    if (!resp.isSuccessful) error("HTTP ${resp.code}")
                    val body = resp.body ?: error("空响应体")
                    val declared = body.contentLength()
                    require(declared <= maxBytes) { "文件过大，请直接下载查看" }
                    readBoundedBytes(body.byteStream(), maxBytes)
                }
            }
        }

    suspend fun fetchDiffList(workspaceId: String): Result<GitChangesResult> = withContext(Dispatchers.IO) {
        runCatching {
            val target = address ?: error("未配置 Center 地址")
            val url = "${target.origin}/api/diff?ws=${URLEncoder.encode(workspaceId, "UTF-8")}"
            val req = Request.Builder().url(url).header("Origin", target.origin).get().build()
            httpClient.newCall(req).execute().use { resp ->
                val body = resp.body?.string().orEmpty()
                if (!resp.isSuccessful) error("HTTP ${resp.code}")
                val json = JSONObject(body)
                GitChangesResult(
                    against = json.optString("against"),
                    files = json.optJSONArray("files")?.toObjects(GitChangedFile::parse).orEmpty(),
                    truncated = json.optBoolean("truncated", false),
                )
            }
        }
    }

    suspend fun fetchFileDiff(workspaceId: String, file: GitChangedFile, against: String): Result<String> =
        withContext(Dispatchers.IO) {
            runCatching {
                val target = address ?: error("未配置 Center 地址")
                require(against.isNotBlank()) { "缺少 git diff 基线参数" }
                val url = buildString {
                    append("${target.origin}/api/diff/file")
                    append("?ws=${URLEncoder.encode(workspaceId, "UTF-8")}")
                    append("&path=${URLEncoder.encode(file.path, "UTF-8")}")
                    append("&against=${URLEncoder.encode(against, "UTF-8")}")
                    if (!file.oldPath.isNullOrBlank()) {
                        append("&old=${URLEncoder.encode(file.oldPath, "UTF-8")}")
                    }
                    if (file.isUntracked) {
                        append("&untracked=1")
                    }
                }
                val req = Request.Builder().url(url).header("Origin", target.origin).get().build()
                httpClient.newCall(req).execute().use { resp ->
                    val body = resp.body?.string().orEmpty()
                    if (!resp.isSuccessful) {
                        val err = runCatching { JSONObject(body).optString("error") }.getOrNull()
                        error(err?.takeIf { it.isNotBlank() } ?: "HTTP ${resp.code}")
                    }
                    val json = JSONObject(body)
                    json.optString("diff", body)
                }
            }
        }

    suspend fun fetchRemoteSettings(hostId: String?): Result<RemoteSettingsSnapshot> = withContext(Dispatchers.IO) {
        runCatching {
            val target = address ?: error("未配置 Center 地址")
            val query = if (hostId.isNullOrBlank()) "" else "?host=${URLEncoder.encode(hostId, "UTF-8")}"
            val req = Request.Builder()
                .url("${target.origin}/api/settings$query")
                .header("Origin", target.origin)
                .header("X-Agent-Team", "settings")
                .get()
                .build()
            httpClient.newCall(req).execute().use { resp ->
                val body = resp.body?.string().orEmpty()
                if (!resp.isSuccessful) {
                    val err = runCatching { JSONObject(body).optString("error") }.getOrNull()
                    error(err?.takeIf { it.isNotBlank() } ?: "HTTP ${resp.code}")
                }
                RemoteSettingsSnapshot.parse(JSONObject(body))
            }
        }
    }

    suspend fun patchRemoteSettings(hostId: String?, version: String, changes: JSONArray): Result<RemoteSettingsSnapshot> =
        withContext(Dispatchers.IO) {
            runCatching {
                val target = address ?: error("未配置 Center 地址")
                val query = if (hostId.isNullOrBlank()) "" else "?host=${URLEncoder.encode(hostId, "UTF-8")}"
                val payload = JSONObject().put("version", version).put("changes", changes)
                val req = Request.Builder()
                    .url("${target.origin}/api/settings$query")
                    .header("Origin", target.origin)
                    .header("X-Agent-Team", "settings")
                    .patch(exactJsonBody(payload.toString()))
                    .build()
                httpClient.newCall(req).execute().use { resp ->
                    val body = resp.body?.string().orEmpty()
                    if (!resp.isSuccessful) {
                        val err = runCatching { JSONObject(body).optString("error") }.getOrNull()
                        error(err?.takeIf { it.isNotBlank() } ?: "HTTP ${resp.code}")
                    }
                    RemoteSettingsSnapshot.parse(JSONObject(body))
                }
            }
        }

    suspend fun listRegisteredNodes(): Result<List<RegisteredNode>?> = withContext(Dispatchers.IO) {
        runCatching {
            val target = address ?: error("未配置 Center 地址")
            val req = Request.Builder()
                .url("${target.origin}/api/registered-nodes")
                .header("Origin", target.origin)
                .get()
                .build()
            httpClient.newCall(req).execute().use { resp ->
                if (resp.code == 404) return@use null
                val body = resp.body?.string().orEmpty()
                if (!resp.isSuccessful) error("HTTP ${resp.code}")
                val json = JSONObject(body)
                if (!json.optBoolean("supported", false)) return@use null
                json.optJSONArray("nodes")?.toObjects(RegisteredNode::parse).orEmpty()
            }
        }
    }

    suspend fun registerNode(id: String, label: String?): Result<IssuedNodeCredentials> = withContext(Dispatchers.IO) {
        runCatching {
            val target = address ?: error("未配置 Center 地址")
            val payload = JSONObject().put("id", id).apply {
                if (!label.isNullOrBlank()) put("label", label.trim())
            }
            val req = Request.Builder()
                .url("${target.origin}/api/registered-nodes")
                .header("Origin", target.origin)
                .post(exactJsonBody(payload.toString()))
                .build()
            httpClient.newCall(req).execute().use { resp ->
                val body = resp.body?.string().orEmpty()
                if (!resp.isSuccessful) {
                    val err = runCatching { JSONObject(body).optString("error") }.getOrNull()
                    error(err?.takeIf { it.isNotBlank() } ?: "添加失败 (HTTP ${resp.code})")
                }
                val json = JSONObject(body)
                IssuedNodeCredentials(
                    id = json.getString("id"),
                    label = json.optStringOrNull("label"),
                    token = json.getString("token"),
                    createdAt = json.optLong("createdAt", System.currentTimeMillis()),
                )
            }
        }
    }

    suspend fun revokeNode(id: String): Result<Unit> = withContext(Dispatchers.IO) {
        runCatching {
            val target = address ?: error("未配置 Center 地址")
            val enc = URLEncoder.encode(id, "UTF-8").replace("+", "%20")
            val req = Request.Builder()
                .url("${target.origin}/api/registered-nodes/$enc")
                .header("Origin", target.origin)
                .delete()
                .build()
            httpClient.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) {
                    val body = resp.body?.string().orEmpty()
                    val err = runCatching { JSONObject(body).optString("error") }.getOrNull()
                    error(err?.takeIf { it.isNotBlank() } ?: "吊销失败 (HTTP ${resp.code})")
                }
            }
        }
    }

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
