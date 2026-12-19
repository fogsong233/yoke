package com.arteam.node

import android.Manifest
import android.app.AppOpsManager
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.hardware.display.DisplayManager
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.Message
import android.os.MessageQueue.OnFileDescriptorEventListener
import android.os.Messenger
import android.os.ParcelFileDescriptor
import android.os.RemoteException
import android.os.SystemClock
import android.provider.Settings
import android.system.ErrnoException
import android.system.Os
import android.system.OsConstants
import android.system.StructPollfd
import android.view.Display
import java.io.File
import java.io.FileDescriptor
import java.util.Base64
import java.util.UUID
import java.util.concurrent.Executors
import kotlin.concurrent.thread
import org.json.JSONObject

internal interface PagePipeMonitor {
    fun isOpen(descriptor: FileDescriptor): Boolean
    fun watch(descriptor: FileDescriptor, onClosed: () -> Unit)
    fun unwatch(descriptor: FileDescriptor)
}

private object AndroidPagePipeMonitor : PagePipeMonitor {
    override fun isOpen(descriptor: FileDescriptor): Boolean {
        val poll = StructPollfd().apply {
            fd = descriptor
            events = OsConstants.POLLIN.toShort()
        }
        return try {
            Os.poll(arrayOf(poll), 0) == 0
        } catch (_: ErrnoException) {
            false
        }
    }

    override fun watch(descriptor: FileDescriptor, onClosed: () -> Unit) {
        // The pipe delivers page closure even when Binder cannot enqueue a revoke or unbind.
        Looper.getMainLooper().queue.addOnFileDescriptorEventListener(descriptor,
            OnFileDescriptorEventListener.EVENT_INPUT or OnFileDescriptorEventListener.EVENT_ERROR) { _, _ ->
            onClosed()
            0
        }
    }

    override fun unwatch(descriptor: FileDescriptor) {
        Looper.getMainLooper().queue.removeOnFileDescriptorEventListener(descriptor)
    }
}

internal class AndroidNodeService(
    private val pipeMonitor: PagePipeMonitor = AndroidPagePipeMonitor,
    private val openRemote: ((RemoteLaunch) -> RemoteRuntime)? = null,
    private val createCapture: (Context, (Long, ScreenFrame) -> Unit, (Long, Boolean) -> Unit) -> ScreenCaptureManager =
        ::ScreenCaptureManager,
    private val createPeerFactory: ((Context, ScreenCaptureManager) -> PeerConnectionFactoryAdapter)? = null,
) : Service() {
    private class Client(
        val reply: Messenger,
        val id: String,
        var visible: Boolean,
        val lifetime: ParcelFileDescriptor,
        val boundHostId: String?,
        val boundOrigin: String?,
        private val pipeMonitor: PagePipeMonitor,
    ) {
        lateinit var death: IBinder.DeathRecipient
        @Volatile var closed = false
        val connected: Boolean get() {
            if (closed) return false
            val descriptor = lifetime.fileDescriptor
            return descriptor.valid() && pipeMonitor.isOpen(descriptor) && !closed
        }
        var requestedTier: SurfaceTier? = null
        val viewer = SurfaceViewer()
        var lastSnapshot: Long? = null
        var outstanding = 0
        val workspaces = mutableSetOf<String>()
    }

    private data class Consent(
        val client: Client, val id: String, val holder: LeaseHolder, val workspace: String?, val ttl: Long, val deadline: Long,
    )

    private val main = Handler(Looper.getMainLooper())
    private val ipc = Messenger(Handler(main.looper, ::receive))
    private val queryWorker = Executors.newFixedThreadPool(2)
    private val clients = mutableMapOf<IBinder, Client>()
    private val settingsObservers = mutableMapOf<IBinder, Messenger>()
    private lateinit var store: NodeStore
    private lateinit var hostId: String
    private lateinit var centerConfig: CenterConfig
    private lateinit var center: CenterConnection
    private lateinit var remote: RemoteSurface
    private lateinit var projectionNotice: ProjectionPromptNotification
    private var centerStatus = CenterStatus()
    private lateinit var selection: CodexSelection
    private lateinit var documents: ScopedDocuments
    private lateinit var driver: AndroidDriver
    private lateinit var overlay: EmergencyOverlay
    private lateinit var capture: ScreenCaptureManager
    private lateinit var peerPool: AndroidPeerPool
    private lateinit var keepAlive: KeepAliveController
    private lateinit var sessions: NodeSessions
    private lateinit var workspaces: AndroidWorkspaces
    private lateinit var execution: RemoteNodeSessions
    private val busy get() = sessions.busy || execution.busy
    private var trustCenterControl = false
    private var shareSystemAudio = false
    private var quota: JSONObject? = null
    private var consent: Consent? = null
    private var authorizedProjection: Long? = null
    private var authorizingProjection = false
    private val projectionPromptTimeout = Runnable { clearProjectionPrompt() }
    private val projection: Boolean get() = authorizedProjection?.let(capture::isCurrent) == true
    private var foreground = false
    private var destroyed = false
    private var frameSeq = 0L
    private var geometryEpoch = 1L
    private lateinit var geometry: ScreenBounds
    private var rotation: Int? = null
    private var centerQueries = 0
    private val leaseClock = Runnable { leases.current() }
    private val leases = ControlLeases(SystemClock::elapsedRealtime, changed = ::leaseChanged)
    private val appOpsListener = AppOpsManager.OnOpChangedListener { _, _ ->
        main.post {
            if (!destroyed) {
                if (!Settings.canDrawOverlays(this)) leases.revoke()
                publishSettings()
            }
        }
    }
    private val screenOff = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            leases.revoke()
            cancelLocalConsent()
            remote.cancelConsent("Android screen was locked", reset = true)
            clearProjectionPrompt()
            stopCapture()
        }
    }
    private val displays = object : DisplayManager.DisplayListener {
        override fun onDisplayAdded(displayId: Int) = Unit
        override fun onDisplayRemoved(displayId: Int) = Unit
        override fun onDisplayChanged(displayId: Int) {
            if (displayId == Display.DEFAULT_DISPLAY) updateGeometry()
        }
    }

    override fun onCreate() {
        super.onCreate()
        store = NodeStore(this)
        trustCenterControl = store.trustCenterControl()
        shareSystemAudio = store.shareSystemAudio()
        centerConfig = store.centerConfig() ?: CenterConfig(
            getSharedPreferences("settings", MODE_PRIVATE).getString("center", null)?.let(CenterAddress::parse),
            store.hostId(), Build.MODEL.take(80).ifBlank { "Android" }, "",
        )
        hostId = centerConfig.id
        selection = store.codexSelection()
        documents = ScopedDocuments(
            { Environment.getExternalStorageDirectory() },
            { hasAllFilesAccess(this) },
        )
        projectionNotice = ProjectionPromptNotification(this)
        overlay = EmergencyOverlay(this, ::emergency)
        capture = createCapture(this, { generation, frame ->
            main.post { if (capture.isCurrent(generation)) pushFrame(frame) }
        }, { generation, enabled ->
            main.post {
                if (!destroyed && capture.isCurrent(generation)) captureState(generation.takeIf { enabled })
            }
        })
        driver = AndroidDriver(this, main, leases, capture, overlay, {
            consent != null || remote.waitingForConsent || projectionNotice.pending ||
                authorizingProjection || (authorizedProjection != null && !projection)
        }, { action ->
            val packet = json("type" to "surface_overlay", "hostId" to hostId,
                "coordinateSpace" to "viewport", "overlay" to action)
            sendWatchers(packet)
            remote.trace(packet)
            if (::peerPool.isInitialized) peerPool.sendOverlay(packet)
        }, {
            requestProjectionOnDemand()
        })
        val peerFactory = createPeerFactory?.invoke(this, capture) ?: WebRtcPeerFactory(this, capture)
        peerPool = AndroidPeerPool(
            factory = peerFactory,
            audioEnabled = ::audioCaptureAvailable,
            onPeerInput = { binding, packet ->
                if (::remote.isInitialized) remote.handlePeerInput(binding, packet)
            },
            onPeersChanged = {
                main.post {
                    if (!destroyed) {
                        if (peerPool.hasActiveMediaPeers()) {
                            if (!projection) requestProjectionOnDemand()
                        } else {
                            releaseCaptureIfIdle()
                        }
                    }
                }
            },
        )
        geometry = driver.size()
        rotation = getSystemService(DisplayManager::class.java).getDisplay(Display.DEFAULT_DISPLAY)?.rotation
        keepAlive = KeepAliveController(this, main, { sessions.releaseIdle() }, ::heartbeat)
        val paths = RuntimePaths(File(applicationInfo.nativeLibraryDir, "libcodex.so"),
            File(filesDir, "home"), File(filesDir, "codex"), File(cacheDir, "codex"), File(cacheDir, "codex-roots.pem"))
        sessions = NodeSessions(main, store, paths, driver, documents, { _, status ->
            if (!destroyed) {
                keepAlive.task(busy, if (execution.busy) "Codex 正在处理 Center 任务" else status)
                heartbeat()
            }
        }, ::publishMessage) { account ->
            if (!destroyed) {
                if (!busy) {
                    val active = account.login != null
                    keepAlive.task(active, if (active) "等待 Codex 登录" else "等待本地任务")
                }
                if (::center.isInitialized) center.publishCapabilities()
                publishSettings()
            }
        }
        workspaces = AndroidWorkspaces(this, store) { sessions.accounts.status.catalog }
        center = CenterConnection(
            main, { centerCapabilities(defaultSelection(), quota) }, ::centerChanged, ::centerCall,
            onLinkLost = { if (::remote.isInitialized) remote.markDisconnected() },
        )
        val remoteNotification = RemoteControlNotification(this)
        remote = RemoteSurface(
            main, center, { hostId },
            { screenSurface(hostId, geometry, true, null, "", projectionStatus(), currentStreamMode()) },
            { geometryEpoch }, { projection }, { foreground },
            { consent == null && ArteamAccessibilityService.instance != null }, capture, driver, overlay, leases,
            { token, offer ->
                (offer.holder != LeaseHolder.AI || Settings.canDrawOverlays(this)) &&
                    remoteNotification.show(token, offer, centerConfig.address?.origin.orEmpty())
            },
            remoteNotification::dismiss, ::frameDelivery,
            onWatchChanged = { watching ->
                if (!watching) releaseCaptureIfIdle()
            },
            onProjectionNeeded = ::requestProjectionOnDemand,
            trustCenterControl = { trustCenterControl },
            onPeersBound = { bindings -> peerPool.bindSurfacePeers(bindings) },
        )
        val codex = RemoteCodex(paths, { sessions.newProxy() }, driver, documents, workspaces::documents, leases::live)
        execution = RemoteNodeSessions(workspaces, File(cacheDir, "center-uploads"), { main.post(it) },
            openRemote ?: codex::open, center::event, center::call, { center.isLinkAlive && !destroyed }, remote::permitForTurn,
            ::defaultSelection, {
                if (!destroyed) {
                    keepAlive.task(busy, if (busy) "Codex 正在处理任务" else "等待任务")
                    heartbeat()
                }
            }, { quota = it; center.publishCapabilities() })
        center.configure(centerConfig)
        ArteamAccessibilityService.changed = { available ->
            if (!available) {
                cancelLocalConsent()
                leases.revoke()
                remote.cancelConsent("Android accessibility was disabled", reset = true)
            }
            publishState()
            publishSettings()
        }
        getSystemService(AppOpsManager::class.java).startWatchingMode(
            AppOpsManager.OPSTR_SYSTEM_ALERT_WINDOW, packageName, appOpsListener,
        )
        getSystemService(DisplayManager::class.java).registerDisplayListener(displays, main)
        val filter = IntentFilter(Intent.ACTION_SCREEN_OFF)
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(screenOff, filter, RECEIVER_NOT_EXPORTED)
        else registerReceiver(screenOff, filter)
        sessions.accounts.refresh()
    }

    override fun onBind(intent: Intent?): IBinder = ipc.binder

    @Suppress("DEPRECATION")
    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == NodeIpc.EMERGENCY_STOP) {
            emergency()
            return START_STICKY
        }
        if (intent?.action == NodeIpc.REMOTE_DECISION) {
            remote.confirm(intent.getStringExtra("token"), intent.getBooleanExtra("allowed", false))
            return START_STICKY
        }
        if (intent?.action == NodeIpc.PROJECTION_DENIED) {
            if (projectionNotice.accepts(intent.getStringExtra("token"))) clearProjectionPrompt()
            return START_STICKY
        }
        foreground = true
        when (intent?.action) {
            NodeIpc.PROJECTION -> {
                if (!projectionNotice.accepts(intent.getStringExtra("token"))) {
                    keepAlive.foreground(capturing = projection || authorizingProjection)
                    return START_STICKY
                }
                val data = intent.getParcelableExtra<Intent>("projection")
                if (data != null && hasCaptureDemand()) {
                    authorizingProjection = true
                    clearProjectionPrompt()
                    try {
                        keepAlive.foreground(capturing = true)
                        capture.authorize(data)
                    } catch (_: SecurityException) {
                        stopCapture()
                    }
                } else {
                    // Never hold MediaProjection when no viewer or visual Computer Use needs it.
                    clearProjectionPrompt()
                    keepAlive.foreground(capturing = projection)
                }
            }
            NodeIpc.STOP_PROJECTION -> {
                cancelLocalConsent()
                remote.cancelConsent("Android screen sharing stopped", reset = true)
                clearProjectionPrompt()
                leases.revoke()
                stopCapture()
            }
            else -> keepAlive.foreground(capturing = projection || authorizingProjection)
        }
        return START_STICKY
    }

    private fun hasCaptureDemand(): Boolean {
        val localWatching = clients.values.any { it.connected && it.visible && it.requestedTier != null }
        val webrtcWatching = ::peerPool.isInitialized && peerPool.hasActiveMediaPeers()
        val aiActive = leases.current()?.permit?.holder == LeaseHolder.AI
        return localWatching || remote.isWatching || webrtcWatching || aiActive
    }

    private fun audioCaptureAvailable(): Boolean =
        Build.VERSION.SDK_INT >= 29 &&
            shareSystemAudio &&
            checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

    private fun currentStreamMode(): String = if (audioCaptureAvailable()) "av" else "video"

    private fun releaseCaptureIfIdle() {
        if (!hasCaptureDemand()) {
            clearProjectionPrompt()
            if (projection || authorizedProjection != null || authorizingProjection) {
                stopCapture()
            }
        }
    }

    private fun projectionStatus(): String = when {
        projection -> "active"
        projectionNotice.pending || authorizingProjection -> "requesting"
        else -> "idle"
    }

    private fun requestProjectionOnDemand() {
        if (destroyed || projectionStatus() != "idle" || !hasCaptureDemand()) return
        val token = projectionNotice.begin(centerConfig.address?.origin.orEmpty(),
            leases.current()?.permit?.holder == LeaseHolder.AI)
        main.postDelayed(projectionPromptTimeout, PROMPT_TIMEOUT_MS)
        publishState()
        publishSettings()
        if (!projectionNotice.accepts(token)) return

        // Prefer asking a visible local MainActivity directly when the app is in the foreground.
        val visibleClient = clients.values.firstOrNull { it.connected && it.visible }
        if (visibleClient != null && send(visibleClient.reply, NodeIpc.REQUEST_PROJECTION) {
            putString("page", visibleClient.id)
            putString("token", token)
        }) {
            return
        }

        // Background starts can be silently ignored. Prefer a user-initiated notification.
        if (projectionNotice.show(token)) return
        val startedDirectly = if (Settings.canDrawOverlays(this)) {
            runCatching {
                startActivity(projectionReview(this, token).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            }.isSuccess
        } else false

        if (!startedDirectly) clearProjectionPrompt()
    }

    private fun clearProjectionPrompt() {
        if (!projectionNotice.pending) return
        main.removeCallbacks(projectionPromptTimeout)
        projectionNotice.dismiss()
        if (!authorizingProjection) {
            publishState()
            publishSettings()
        }
    }

    @Suppress("DEPRECATION")
    private fun receive(msg: Message): Boolean {
        if (destroyed) return true
        val reply = msg.replyTo ?: return false
        val data = msg.data
        val page = data.getString("page")
        val client = clients[reply.binder]?.takeIf { it.id == page && it.connected }
        var controlRequest = msg.what == NodeIpc.CONFIRM
        try {
            when (msg.what) {
                NodeIpc.DESCRIBE -> describe(reply)
                NodeIpc.CONNECT -> connect(
                    reply,
                    requireNotNull(page),
                    data.getBoolean("visible"),
                    requireNotNull(data.getParcelable<ParcelFileDescriptor>(NodeIpc.LIFETIME)),
                    data.getString("hostId"),
                    data.getString("origin"),
                )
                NodeIpc.DISCONNECT -> if (client != null) disconnect(client)
                NodeIpc.PACKET -> if (client != null) {
                    val text = data.getString("text") ?: data.getByteArray("bytes")?.decodeUtf8()
                    require(text != null && text.length <= NodeIpc.PAYLOAD_LIMIT) { "Invalid bridge message" }
                    val request = JSONObject(text)
                    controlRequest = request.string("type") == "surface_lease_grant"
                    packet(client, request)
                }
                NodeIpc.CONFIRM -> if (client != null) confirm(client, data)
                NodeIpc.FRAME_ACK -> if (client != null) {
                    if (!projection) client.viewer.clearPending()
                    client.viewer.acknowledge(data.getLong("seq"))?.let { send(client, it.packet, it.seq) }
                }
                NodeIpc.VISIBILITY -> if (client != null) {
                    client.visible = data.getBoolean("visible")
                    updateWatch(client)
                    if (!client.visible) revokeHumanControl(client)
                }
                NodeIpc.LOGIN -> {
                    check(!busy) { "请等待当前 Codex 任务结束" }
                    val mode = requireNotNull(LoginMode.parse(data.getString("mode")))
                    val id = requireNotNull(data.getString("id")?.takeIf { it.length in 1..64 })
                    val key = if (mode == LoginMode.API_KEY) requireNotNull(
                        data.getString("key")?.trim()?.takeIf { it.isNotBlank() && it.length <= 1_024 },
                    ) { "请输入有效的 API Key" } else null
                    sessions.accounts.start(id, mode, key)
                }
                NodeIpc.SETTINGS_SUBSCRIBE -> {
                    settingsObservers[reply.binder] = reply
                    sendSettings(reply)
                    if (!busy) sessions.accounts.refresh()
                }
                NodeIpc.SETTINGS_UNSUBSCRIBE -> settingsObservers.remove(reply.binder)
                NodeIpc.SETTINGS_REFRESH -> {
                    sendSettings(reply)
                    if (!busy) sessions.accounts.refresh(force = data.getBoolean("account"))
                }
                NodeIpc.SETTINGS_SAVE_CENTER -> saveCenter(reply, JSONObject(requireNotNull(data.getString("text"))))
                NodeIpc.SETTINGS_SAVE_MODEL -> saveModel(CodexSelection.parse(JSONObject(requireNotNull(data.getString("text")))))
                NodeIpc.SETTINGS_CANCEL_LOGIN -> sessions.accounts.cancel()
                NodeIpc.SETTINGS_SET_TRUST_CONTROL -> {
                    val enabled = data.getBoolean("enabled")
                    store.setTrustCenterControl(enabled)
                    trustCenterControl = enabled
                    publishSettings()
                }
                NodeIpc.SETTINGS_SET_SHARE_AUDIO -> {
                    val enabled = data.getBoolean("enabled") &&
                        Build.VERSION.SDK_INT >= 29 &&
                        checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
                    store.setShareSystemAudio(enabled)
                    shareSystemAudio = enabled
                    publishState()
                    publishSettings()
                }
                NodeIpc.BRIDGE_STATUS -> if (client != null) {
                    if (!matchesActiveCenter(client.boundHostId, client.boundOrigin)) {
                        disconnect(client, notifyPage = true)
                        describe(reply)
                    } else {
                        send(reply, NodeIpc.BRIDGE_STATUS) {
                            putString("page", client.id)
                            putInt("request", data.getInt("request"))
                            putString("text", snapshot().wire(native = false).toString())
                        }
                        if (!busy) sessions.accounts.refresh()
                    }
                }
                else -> return false
            }
        } catch (error: Exception) {
            val reason = when (error) {
                is IllegalStateException, is IllegalArgumentException -> error.message ?: "Invalid request"
                else -> "Android Node could not handle the request"
            }
            if (msg.what == NodeIpc.LOGIN ||
                msg.what == NodeIpc.SETTINGS_SAVE_CENTER || msg.what == NodeIpc.SETTINGS_SAVE_MODEL
            ) nativeStatus(reply, reason)
            else if (client != null) {
                if (controlRequest) controlFailed(client)
                fail(client, reason)
            }
        }
        return true
    }

    private fun matchesActiveCenter(expectedHostId: String?, expectedOrigin: String?): Boolean {
        if (expectedHostId != null && expectedHostId != hostId) return false
        if (expectedOrigin != null && expectedOrigin != centerConfig.address?.origin) return false
        return true
    }

    private fun describe(reply: Messenger) = send(reply, NodeIpc.READY) {
        putString("hostId", hostId)
        putString("name", centerConfig.name)
        putString("center", centerConfig.address?.url)
    }

    private fun saveCenter(reply: Messenger, value: JSONObject) {
        val next = CenterConfig.parse(value, centerConfig)
        store.setCenterConfig(next)
        val switched = next.id != hostId || next.address?.origin != centerConfig.address?.origin
        centerConfig = next
        hostId = next.id
        if (switched) {
            val previousClients = clients.values.toList()
            previousClients.forEach { old ->
                disconnect(old, notifyPage = true)
                describe(old.reply)
            }
            sessions.interrupt()
        }
        center.configure(next)
        describe(reply)
        publishSettings()
    }

    private fun saveModel(next: CodexSelection) {
        val catalog = sessions.accounts.status.catalog
        require(next.model == null || catalog.models.any { it.name == next.baseModel }) { "此模型当前不可用" }
        require(next.effort == null || catalog.selectedModel(next)?.efforts?.contains(next.effort) == true) {
            "此模型不支持所选推理档位"
        }
        store.setCodexSelection(next)
        selection = next
        center.publishCapabilities()
        publishSettings()
    }

    private fun defaultSelection(): CodexSelection =
        if (selection.model == null) sessions.accounts.status.catalog.resolve(selection) else selection

    private fun centerChanged(status: CenterStatus) {
        val wasOnline = centerStatus.phase == CenterPhase.ONLINE
        centerStatus = status
        if (status.phase == CenterPhase.ONLINE) {
            remote.connected()
            centerSyncAvailable()
        } else if (wasOnline) {
            execution.disconnect()
            remote.disconnect()
            peerPool.closeAll()
        }
        keepAlive.connection(centerStatus)
        publishSettings()
    }

    private fun centerCall(call: CenterCall, reply: CenterReply) {
        val request = requireNotNull(call.payload) { "Invalid Android node request" }
        when (call.method) {
            "surface_watch", "surface_unwatch", "surface_lease_grant", "surface_lease_revoke",
            "surface_human_input", "surface_snapshot" -> remote.handle(call, request, reply)
            "surface_peer_pool" -> {
                val owner = request.requiredString("owner", 128)
                val command = requireNotNull(request.optJSONObject("command")) { "Invalid peer pool command" }
                peerPool.handleCommand(owner, command).whenComplete { result, error ->
                    main.post {
                        if (destroyed || !call.live()) return@post
                        if (result != null) reply(result, null)
                        else {
                            val cause = (error as? java.util.concurrent.CompletionException)?.cause ?: error
                            reply(null, when (cause) {
                                is IllegalArgumentException, is IllegalStateException -> cause.message ?: "Peer pool error"
                                else -> "Peer pool unavailable"
                            })
                        }
                    }
                }
            }
            "node_sync_pull", "node_sync_ack" -> {
                require(call.id != null && centerQueries < 4) { "Too many Android sync requests" }
                val requestId = request.requiredString("requestId")
                centerQueries++
                queryWorker.execute {
                    val result = runCatching {
                        check(call.live())
                        syncResult(call.method, request)
                    }
                    main.post {
                        centerQueries--
                        val data = result.getOrNull()
                        if (data != null) reply(json("type" to call.method, "requestId" to requestId, "result" to data), null)
                        else reply(null, "Android sync request failed")
                    }
                }
            }
            "restore", "restore_task", "action", "destroy" -> {
                if (request.string("action") == "send") check(sessions.accounts.status.login == null) { "Codex login in progress" }
                execution.handle(call.method, request, reply)
            }
            "dirs", "resolve", "git", "pr", "trees", "head", "since", "file", "settings" -> {
                require(call.id != null && centerQueries < 24) { "Too many Android workspace requests" }
                centerQueries++
                queryWorker.execute {
                    val result = runCatching {
                        check(call.live())
                        workspaces.call(call.method, request)
                    }
                    main.post {
                        centerQueries--
                        if (destroyed || !call.live()) return@post
                        if (result.isSuccess && call.method == "settings" && request.has("body")) {
                            selection = store.codexSelection()
                            center.publishCapabilities()
                            publishSettings()
                        }
                        val error = result.exceptionOrNull()
                        reply(result.getOrNull(), when (error) {
                            null -> null
                            is IllegalArgumentException, is IllegalStateException -> error.message ?: "Invalid workspace request"
                            else -> "Android workspace unavailable"
                        })
                    }
                }
            }
            else -> reply(null, "Unknown Android node request")
        }
    }

    private fun syncResult(method: String, request: JSONObject) = when (method) {
        "node_sync_pull" -> json("messages" to records(store.pendingSync(request.cursor())))
        else -> {
            val seq = requireNotNull(request.integer("seq")?.takeIf { it > 0 })
            json("acknowledged" to store.acknowledge(seq, request.requiredString("msgId")))
        }
    }

    private fun centerSyncAvailable() = center.notify("node_sync_available", json("type" to "node_sync_available", "hostId" to hostId))

    private fun snapshot(): SettingsSnapshot = SettingsSnapshot(
        centerConfig,
        centerStatus,
        sessions.accounts.status,
        selection,
        DevicePermissions.read(this, ArteamAccessibilityService.instance != null, projection,
            projectionStatus() == "requesting"),
        busy,
        trustCenterControl = trustCenterControl,
        shareSystemAudio = shareSystemAudio,
    )

    private fun sendSettings(reply: Messenger) {
        if (!send(reply, NodeIpc.SETTINGS_STATE) { putString("text", snapshot().wire(native = true).toString()) }) {
            settingsObservers.remove(reply.binder)
        }
    }

    private fun publishSettings() {
        if (!destroyed && settingsObservers.isNotEmpty()) settingsObservers.values.toList().forEach(::sendSettings)
    }

    private fun connect(
        reply: Messenger,
        page: String,
        visible: Boolean,
        lifetime: ParcelFileDescriptor,
        expectedHostId: String?,
        expectedOrigin: String?,
    ) {
        if (!matchesActiveCenter(expectedHostId, expectedOrigin)) {
            runCatching { lifetime.close() }
            send(reply, NodeIpc.DISCONNECT) { putString("page", page) }
            describe(reply)
            return
        }
        val client = Client(reply, page, visible, lifetime, expectedHostId, expectedOrigin, pipeMonitor)
        try {
            if (clients[reply.binder]?.let { it.id == page && it.connected } == true) return
            require(client.connected)
            clients.values.filter { !it.connected }.forEach { disconnect(it) }
            clients[reply.binder]?.let { disconnect(it) }
            require(clients.size < 4 && page.length <= 64 && clients.values.none { it.id == page })
            client.death = IBinder.DeathRecipient {
                client.closed = true
                main.post { disconnect(client) }
            }
            reply.binder.linkToDeath(client.death, 0)
            clients[reply.binder] = client
            try {
                pipeMonitor.watch(lifetime.fileDescriptor) { disconnect(client) }
            } catch (error: RuntimeException) {
                disconnect(client)
                throw error
            }
            send(client, state(client))
        } finally {
            if (clients[reply.binder] !== client) runCatching { lifetime.close() }
        }
    }

    private fun disconnect(client: Client, notifyPage: Boolean = false) {
        if (clients[client.reply.binder] !== client) return
        clients.remove(client.reply.binder)
        client.closed = true
        runCatching { pipeMonitor.unwatch(client.lifetime.fileDescriptor) }
        runCatching { client.lifetime.close() }
        runCatching { client.reply.binder.unlinkToDeath(client.death, 0) }
        if (notifyPage) {
            send(client.reply, NodeIpc.DISCONNECT) { putString("page", client.id) }
        }
        if (consent?.client === client) cancelLocalConsent()
        leases.revoke(owner = client.id)
        client.requestedTier = null
        client.viewer.select(null)
        capture.unwatch(client.id)
        releaseCaptureIfIdle()
    }

    private fun packet(client: Client, request: JSONObject) {
        if (!matchesActiveCenter(client.boundHostId, client.boundOrigin)) {
            disconnect(client, notifyPage = true)
            describe(client.reply)
            return
        }
        val type = request.requiredString("type")
        val target = request.string("hostId")
        if (target != null) require(target == hostId) { "Host ID does not match this Android Node" }
        if (type.startsWith("surface_") && type != "surface_list") {
            require(target == hostId && request.string("surfaceId") == SCREEN_ID) { "Unknown Android surface" }
        }
        when (type) {
            "surface_list" -> send(client, json("type" to "surface_list", "surfaces" to jsonArray(listOf(surface(client))),
                "geometryEpoch" to geometryEpoch).apply {
                request.string("requestId")?.let { put("requestId", it) }
            })
            "surface_watch" -> {
                val tier = SurfaceTier.parse(request.requiredString("tier"))
                client.requestedTier = tier
                updateWatch(client)
                if (client.visible && client.connected && !projection) requestProjectionOnDemand()
                send(client, state(client))
            }
            "surface_unwatch" -> {
                client.requestedTier = null
                updateWatch(client)
                revokeHumanControl(client)
            }
            "surface_lease_grant" -> askConsent(client, request)
            "surface_lease_revoke" -> {
                // Only a visible page bound to this phone and its active Center may stop another controller.
                val stopAll = request.string("reason") == "emergency-stop" && !request.has("leaseId") &&
                    client.visible && client.connected && client.boundHostId == hostId && client.boundOrigin != null
                val changed = if (stopAll) revokeControl() else {
                    if (consent?.client === client) cancelLocalConsent()
                    leases.revoke(owner = client.id, leaseId = request.string("leaseId"))
                }
                if (!changed) send(client, state(client))
            }
            "surface_human_input" -> {
                val permit = LeasePermit(client.id, request.requiredString("leaseId"), LeaseHolder.HUMAN)
                val version = geometryEpoch
                require(!request.has("geometryEpoch") || request.integer("geometryEpoch") == version) { "Surface geometry changed" }
                val watch = client.viewer.watch
                require(watch != null && projection && leases.permits(permit)) { "A human control lease is required" }
                val action = ScreenAction.parse(requireNotNull(request.optJSONObject("input")), human = true)
                driver.act(permit, action) {
                    client.connected && client.viewer.watch === watch && projection && geometryEpoch == version
                }.whenComplete { ok, error ->
                    main.post { if (error != null || ok != true) fail(client, "Android did not accept the input") }
                }
            }
            "surface_snapshot" -> snapshot(client, request.string("requestId")?.takeIf { it.length in 1..256 })
            "node_files_list" -> query(client, request) { documents.list(request.string("path") ?: "") }
            "node_files_read" -> query(client, request) { documents.read(request.requiredString("path", 2_048)) }
            "node_history" -> {
                val workspace = request.requiredString("workspaceId")
                require(client.workspaces.size < 64 || workspace in client.workspaces)
                client.workspaces.add(workspace)
                query(client, request) { json("messages" to records(store.history(workspace, request.cursor()))) }
            }
            "node_sync_pull", "node_sync_ack" -> query(client, request) { syncResult(type, request) }
            "node_turn_start" -> {
                val workspace = request.requiredString("workspaceId")
                require(client.workspaces.size < 64 || workspace in client.workspaces)
                client.workspaces.add(workspace)
                sessions.submit(workspace, request.requiredString("requestId"), request.requiredString("text", NodeStore.TEXT_LIMIT),
                    leases.forTurn(client.id, workspace), { client.connected }, selection) { body ->
                    send(client, body.put("requestId", request.string("requestId")))
                }
            }
            else -> throw IllegalArgumentException("Unknown Android Node message")
        }
    }

    private fun JSONObject.cursor() = (integer("afterSeq") ?: 0L).coerceAtLeast(0)
    private fun records(records: List<NodeMessage>) = jsonArray(records.map(NodeMessage::wire))

    private fun query(client: Client, request: JSONObject, block: () -> JSONObject) {
        require(client.outstanding < 4) { "Too many outstanding requests" }
        client.outstanding++
        queryWorker.execute {
            val reply = try {
                json("type" to request.string("type"), "requestId" to request.string("requestId"), "result" to block())
            } catch (error: Exception) {
                json("type" to "node_error", "requestId" to request.string("requestId"),
                    "error" to if (error is IllegalArgumentException || error is IllegalStateException) error.message
                    else "Android Node request failed")
            }
            main.post {
                client.outstanding--
                send(client, reply)
            }
        }
    }

    private fun publishMessage(record: NodeMessage) {
        val event = json("type" to "node_message", "hostId" to hostId, "message" to record.wire())
        clients.values.toList().forEach { client ->
            if (record.workspaceId in client.workspaces) send(client, event)
            send(client, json("type" to "node_sync_available", "hostId" to hostId))
        }
        centerSyncAvailable()
    }

    private fun heartbeat() {
        val state = json("type" to "node_status", "hostId" to hostId, "busy" to busy)
        clients.values.toList().forEach { send(it, state) }
        publishSettings()
    }

    private fun askConsent(client: Client, request: JSONObject) {
        check(foreground && driver.interactive()) { "Enable Android accessibility before granting control" }
        val holder = LeaseHolder.parse(request.requiredString("holder"))
        if (holder == LeaseHolder.HUMAN) check(client.viewer.watch != null && projection) {
            "Watch the surface before taking control"
        }
        if (holder == LeaseHolder.AI) check(Settings.canDrawOverlays(this)) { "Enable the emergency overlay before granting AI control" }
        val workspace = request.string("workspaceId")
        require(workspace == null || (workspace.length in 1..256 && workspace.none(Char::isWhitespace)))
        val ttl = requireNotNull(request.integer("ttlMs")?.takeIf { it > 0 }).coerceAtMost(ControlLeases.MAX_TTL_MS)
        val previous = consent
        check(!remote.waitingForConsent && (previous == null || SystemClock.elapsedRealtime() >= previous.deadline)) {
            "A control confirmation is already pending"
        }
        val next = Consent(client, UUID.randomUUID().toString(), holder, workspace, ttl, SystemClock.elapsedRealtime() + PROMPT_TIMEOUT_MS)
        consent = next
        main.postDelayed({ if (consent === next) cancelLocalConsent() }, PROMPT_TIMEOUT_MS)
        if (!send(client.reply, NodeIpc.ASK_CONSENT) {
            putString("page", client.id)
            putString("consent", next.id)
            putLong("deadline", next.deadline)
            putString("holder", holder.wire)
            putString("workspace", workspace)
            putLong("ttl", ttl)
        }) {
            consent = null
            controlFailed(client)
        }
    }

    private fun controlFailed(client: Client) = send(client, json(
        "type" to "surface_error", "operation" to "surface_lease_grant",
        "hostId" to hostId, "surfaceId" to SCREEN_ID,
    ))

    private fun cancelLocalConsent() {
        val pending = consent ?: return
        consent = null
        send(pending.client.reply, NodeIpc.CANCEL_CONSENT) {
            putString("page", pending.client.id)
            putString("consent", pending.id)
        }
        controlFailed(pending.client)
    }

    private fun confirm(client: Client, data: Bundle) {
        val pending = consent ?: return
        if (pending.client !== client || pending.id != data.getString("consent")) return
        consent = null
        if (!data.getBoolean("allowed")) {
            controlFailed(client)
            fail(client, "Android control was declined")
            return
        }
        check(client.connected && client.visible && SystemClock.elapsedRealtime() < pending.deadline && driver.interactive()) {
            "Android control confirmation expired"
        }
        if (pending.holder == LeaseHolder.HUMAN) check(client.viewer.watch != null && projection)
        leases.grant(client.id, pending.holder, pending.workspace, pending.ttl) {
            if (pending.holder == LeaseHolder.AI) check(overlay.show()) { "Could not display the emergency overlay" }
        }
    }

    private fun leaseChanged(lease: ControlLease?) {
        main.removeCallbacks(leaseClock)
        if (lease?.permit?.holder != LeaseHolder.AI) overlay.hide()
        if (lease != null) main.postDelayed(leaseClock, (lease.deadline - SystemClock.elapsedRealtime()).coerceAtLeast(0))
        capture.humanControl(lease?.permit?.holder == LeaseHolder.HUMAN)
        keepAlive.control(lease?.permit?.holder)
        if (lease == null) releaseCaptureIfIdle()
        publishState()
        remote.leaseChanged(lease)
    }

    private fun revokeControl(): Boolean {
        cancelLocalConsent()
        remote.cancelConsent("Android emergency stop", reset = true)
        return leases.revoke()
    }

    private fun emergency() {
        revokeControl()
        sessions.interrupt()
        execution.emergency()
        clearProjectionPrompt()
        stopCapture()
        if (::peerPool.isInitialized) peerPool.closeAll()
    }

    private fun updateWatch(client: Client) {
        val tier = client.requestedTier.takeIf { client.visible && client.connected }
        client.viewer.select(tier)
        if (tier == null) {
            capture.unwatch(client.id)
            releaseCaptureIfIdle()
        } else {
            capture.watch(client.id, tier)
        }
    }

    private fun revokeHumanControl(client: Client) {
        if (consent?.let { it.client === client && it.holder == LeaseHolder.HUMAN } == true) cancelLocalConsent()
        val current = leases.current()?.permit
        if (current?.holder == LeaseHolder.HUMAN) leases.revoke(client.id, current.leaseId)
    }

    private fun stopCapture() {
        authorizingProjection = false
        capture.stop()
        captureState(null)
    }

    private fun captureState(generation: Long?) {
        authorizingProjection = false
        if (generation != null && !hasCaptureDemand()) {
            stopCapture()
            return
        }
        authorizedProjection = generation
        if (!projection) {
            if (consent?.holder == LeaseHolder.HUMAN) cancelLocalConsent()
            leases.revoke()
            clients.values.forEach { it.viewer.clearPending() }
            remote.clearCapture()
        }
        if (foreground) keepAlive.foreground(projection)
        publishState()
        publishSettings()
    }

    private fun snapshot(client: Client, requestId: String?) {
        val watch = requireNotNull(client.viewer.snapshotWatch()) { "Snapshot requires an active watch" }
        val generation = capture.generation()
        fun valid() = client.connected && client.viewer.watch === watch && capture.isCurrent(generation)
        if (!projection) {
            requestProjectionOnDemand()
            fail(client, "Screen sharing authorization requested on Android")
            return
        }
        val now = SystemClock.elapsedRealtime()
        require(client.lastSnapshot?.let { now - it >= 250 } ?: true) { "Snapshot requested too quickly" }
        client.lastSnapshot = now
        capture.snapshot(watch.tier, ::valid).whenComplete { frame, _ ->
            main.post {
                if (valid() && projection) {
                    if (frame == null || !matchesGeometry(frame)) fail(client, "Screen capture is unavailable")
                    else sendFrame(client, frameDelivery(frame, requestId))
                }
            }
        }
    }

    private fun pushFrame(frame: ScreenFrame) {
        if (destroyed || !projection || !matchesGeometry(frame)) return
        val viewers = clients.values.filter { it.viewer.watch?.tier == frame.tier }
        val remoteWatching = remote.wantsFrame(frame.tier)
        if (viewers.isEmpty() && !remoteWatching) return
        val delivery = frameDelivery(frame, null)
        viewers.forEach { sendFrame(it, delivery) }
        if (remoteWatching) remote.stream(delivery)
    }

    private fun matchesGeometry(frame: ScreenFrame) =
        frame.geometryEpoch == geometryEpoch && frame.sourceWidth == geometry.width && frame.sourceHeight == geometry.height

    private fun frameDelivery(frame: ScreenFrame, requestId: String?): SurfaceViewer.Delivery {
        val seq = ++frameSeq
        val packet = json(
            "type" to "surface_frame", "hostId" to hostId, "meta" to frame.meta(seq), "geometryEpoch" to frame.geometryEpoch,
            "data" to Base64.getEncoder().encodeToString(frame.data),
        ).apply { requestId?.let { put("requestId", it) } }
        return SurfaceViewer.Delivery(packet, seq, frame.captureSeq)
    }

    private fun sendFrame(client: Client, delivery: SurfaceViewer.Delivery) {
        if (!client.connected) return
        client.viewer.offer(delivery)?.let { send(client, it.packet, it.seq) }
    }

    private fun updateGeometry() {
        val size = driver.size()
        val nextRotation = getSystemService(DisplayManager::class.java).getDisplay(Display.DEFAULT_DISPLAY)?.rotation
        if (size == geometry && rotation == nextRotation) return
        geometry = size
        rotation = nextRotation
        capture.screenChanged(++geometryEpoch)
        clients.values.forEach { it.viewer.clearPending() }
        publishState()
    }

    private fun surface(client: Client, lease: ControlLease? = leases.current()) = screenSurface(
        hostId, geometry, true, lease, client.id, projectionStatus(), currentStreamMode(),
    ).put("geometryEpoch", geometryEpoch)

    private fun state(client: Client, lease: ControlLease? = leases.current()) =
        json("type" to "surface_state", "surface" to surface(client, lease), "geometryEpoch" to geometryEpoch)

    private fun publishState() {
        if (destroyed) return
        val lease = leases.current()
        clients.values.toList().forEach { send(it, state(it, lease)) }
        remote.register()
    }

    private fun sendWatchers(payload: JSONObject) {
        clients.values.filter { it.viewer.watch != null }.forEach { send(it, payload) }
    }

    private fun fail(client: Client, reason: String) = send(client, json("type" to "node_error", "error" to reason))

    private fun send(client: Client, payload: JSONObject, frame: Long = 0L) {
        if (!client.connected || destroyed) return
        if (!send(client.reply, NodeIpc.PACKET) {
            putString("page", client.id)
            putString("text", payload.toString())
            putLong("frame", frame)
        }) disconnect(client)
    }

    private fun nativeStatus(reply: Messenger, text: String) {
        send(reply, NodeIpc.NATIVE_STATUS) { putString("text", text) }
    }

    private fun send(reply: Messenger, what: Int, body: Bundle.() -> Unit): Boolean = try {
        reply.send(Message.obtain(null, what).apply { data = Bundle().apply(body) })
        true
    } catch (_: RemoteException) {
        false
    }

    override fun onDestroy() {
        destroyed = true
        ArteamAccessibilityService.changed = null
        main.removeCallbacks(leaseClock)
        clearProjectionPrompt()
        unregisterReceiver(screenOff)
        getSystemService(DisplayManager::class.java).unregisterDisplayListener(displays)
        getSystemService(AppOpsManager::class.java).stopWatchingMode(appOpsListener)
        clients.values.toList().forEach { disconnect(it) }
        execution.disconnect()
        remote.disconnect()
        if (::peerPool.isInitialized) peerPool.close()
        leases.revoke()
        capture.close()
        overlay.hide()
        center.close()
        settingsObservers.clear()
        keepAlive.close()
        sessions.close()
        queryWorker.shutdown()
        thread(name = "node-store-close", isDaemon = true) {
            sessions.awaitClose()
            if (queryWorker.awaitTermination(10, java.util.concurrent.TimeUnit.SECONDS)) store.close()
        }
        super.onDestroy()
    }
}
