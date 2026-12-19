package com.arteam.node

import android.app.AppOpsManager
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.hardware.display.DisplayManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.Message
import android.os.MessageQueue.OnFileDescriptorEventListener
import android.os.Messenger
import android.os.ParcelFileDescriptor
import android.os.RemoteException
import android.os.SystemClock
import android.provider.DocumentsContract
import android.provider.Settings
import android.system.ErrnoException
import android.system.Os
import android.system.OsConstants
import android.system.StructPollfd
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

internal class AndroidNodeService(private val pipeMonitor: PagePipeMonitor = AndroidPagePipeMonitor) : Service() {
    private class Client(
        val reply: Messenger,
        val id: String,
        var visible: Boolean,
        val lifetime: ParcelFileDescriptor,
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

    private class TreeGrant(val uri: Uri)

    private val main = Handler(Looper.getMainLooper())
    private val ipc = Messenger(Handler(main.looper, ::receive))
    private val queryWorker = Executors.newFixedThreadPool(2)
    private val clients = mutableMapOf<IBinder, Client>()
    private lateinit var store: NodeStore
    private lateinit var hostId: String
    private lateinit var documents: ScopedDocuments
    private lateinit var driver: AndroidDriver
    private lateinit var overlay: EmergencyOverlay
    private lateinit var capture: ScreenCaptureManager
    private lateinit var keepAlive: KeepAliveController
    private lateinit var sessions: NodeSessions
    @Volatile private var treeGrant: TreeGrant? = null
    private var consent: Consent? = null
    private var authorizedProjection: Long? = null
    private val projection: Boolean get() = authorizedProjection?.let(capture::isCurrent) == true
    private var foreground = false
    private var destroyed = false
    private var frameSeq = 0L
    private val leaseClock = Runnable { leases.current() }
    private val leases = ControlLeases(SystemClock::elapsedRealtime, changed = ::leaseChanged)
    private val appOpsListener = AppOpsManager.OnOpChangedListener { _, _ ->
        main.post { if (!destroyed && !Settings.canDrawOverlays(this)) leases.revoke() }
    }
    private val screenOff = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            leases.revoke()
            consent = null
            stopCapture()
        }
    }
    private val displays = object : DisplayManager.DisplayListener {
        override fun onDisplayAdded(displayId: Int) = Unit
        override fun onDisplayRemoved(displayId: Int) = Unit
        override fun onDisplayChanged(displayId: Int) {
            if (displayId == android.view.Display.DEFAULT_DISPLAY) {
                capture.screenChanged()
                publishState()
            }
        }
    }

    override fun onCreate() {
        super.onCreate()
        store = NodeStore(this)
        hostId = store.hostId()
        treeGrant = store.documentTree()?.let { TreeGrant(Uri.parse(it)) }
        documents = ScopedDocuments {
            treeGrant?.let { grant -> SafTree(contentResolver, grant.uri) { treeGrant === grant } }
        }
        overlay = EmergencyOverlay(this, ::emergency)
        capture = ScreenCaptureManager(this, { generation, frame ->
            main.post { if (capture.isCurrent(generation)) pushFrame(frame) }
        }, { generation, enabled ->
            main.post {
                if (!destroyed && capture.isCurrent(generation)) captureState(generation.takeIf { enabled })
            }
        })
        driver = AndroidDriver(this, main, leases, capture, overlay, {
            consent != null || (authorizedProjection != null && !projection)
        }) { action ->
            sendWatchers(json("type" to "surface_overlay", "hostId" to hostId,
                "coordinateSpace" to "viewport", "overlay" to action))
        }
        keepAlive = KeepAliveController(this, main, { sessions.releaseIdle() }, ::heartbeat)
        val paths = RuntimePaths(File(applicationInfo.nativeLibraryDir, "libcodex.so"),
            File(filesDir, "home"), File(filesDir, "codex"), File(cacheDir, "codex"), File(cacheDir, "codex-roots.pem"))
        sessions = NodeSessions(main, store, paths, driver, documents, { busy, status ->
            if (!destroyed) {
                keepAlive.task(busy, status)
                heartbeat()
            }
        }, ::publishMessage)
        ArteamAccessibilityService.changed = { available ->
            if (!available) leases.revoke()
            publishState()
        }
        getSystemService(AppOpsManager::class.java).startWatchingMode(
            AppOpsManager.OPSTR_SYSTEM_ALERT_WINDOW, packageName, appOpsListener,
        )
        getSystemService(DisplayManager::class.java).registerDisplayListener(displays, main)
        val filter = IntentFilter(Intent.ACTION_SCREEN_OFF)
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(screenOff, filter, RECEIVER_NOT_EXPORTED)
        else registerReceiver(screenOff, filter)
    }

    override fun onBind(intent: Intent?): IBinder = ipc.binder

    @Suppress("DEPRECATION")
    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == NodeIpc.EMERGENCY_STOP) {
            emergency()
            return START_STICKY
        }
        foreground = true
        when (intent?.action) {
            NodeIpc.PROJECTION -> {
                val data = intent.getParcelableExtra<Intent>("projection")
                if (data != null) {
                    leases.revoke()
                    stopCapture()
                    try {
                        keepAlive.foreground(capturing = true)
                        capture.authorize(data)
                    } catch (_: SecurityException) {
                        keepAlive.foreground(capturing = projection)
                    }
                } else keepAlive.foreground(capturing = projection)
            }
            NodeIpc.STOP_PROJECTION -> {
                leases.revoke()
                stopCapture()
            }
            else -> keepAlive.foreground(capturing = projection)
        }
        return START_STICKY
    }

    @Suppress("DEPRECATION")
    private fun receive(msg: Message): Boolean {
        if (destroyed) return true
        val reply = msg.replyTo ?: return false
        val data = msg.data
        val page = data.getString("page")
        val client = clients[reply.binder]?.takeIf { it.id == page && it.connected }
        try {
            when (msg.what) {
                NodeIpc.DESCRIBE -> send(reply, NodeIpc.READY) { putString("hostId", hostId) }
                NodeIpc.CONNECT -> connect(reply, requireNotNull(page), data.getBoolean("visible"),
                    requireNotNull(data.getParcelable<ParcelFileDescriptor>(NodeIpc.LIFETIME)))
                NodeIpc.DISCONNECT -> if (client != null) disconnect(client)
                NodeIpc.PACKET -> if (client != null) {
                    val text = data.getString("text") ?: data.getByteArray("bytes")?.decodeUtf8()
                    require(text != null && text.length <= NodeIpc.PAYLOAD_LIMIT) { "Invalid bridge message" }
                    packet(client, JSONObject(text))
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
                NodeIpc.TREE -> updateTree(reply, data.getString("uri")?.let(Uri::parse))
                NodeIpc.LOGIN -> {
                    val key = requireNotNull(data.getString("key")?.takeIf { it.isNotBlank() && it.length <= 1_024 })
                    sessions.login(key) { nativeStatus(reply, it) }
                }
                else -> return false
            }
        } catch (error: Exception) {
            val reason = when (error) {
                is IllegalStateException, is IllegalArgumentException -> error.message ?: "Invalid request"
                else -> "Android Node could not handle the request"
            }
            if (msg.what == NodeIpc.LOGIN || msg.what == NodeIpc.TREE) nativeStatus(reply, reason)
            else if (client != null) fail(client, reason)
        }
        return true
    }

    private fun connect(reply: Messenger, page: String, visible: Boolean, lifetime: ParcelFileDescriptor) {
        val client = Client(reply, page, visible, lifetime, pipeMonitor)
        try {
            if (clients[reply.binder]?.let { it.id == page && it.connected } == true) return
            require(client.connected)
            clients.values.filter { !it.connected }.forEach(::disconnect)
            clients[reply.binder]?.let(::disconnect)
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

    private fun disconnect(client: Client) {
        if (clients[client.reply.binder] !== client) return
        clients.remove(client.reply.binder)
        client.closed = true
        runCatching { pipeMonitor.unwatch(client.lifetime.fileDescriptor) }
        runCatching { client.lifetime.close() }
        runCatching { client.reply.binder.unlinkToDeath(client.death, 0) }
        if (consent?.client === client) consent = null
        leases.revoke(owner = client.id)
        client.viewer.select(null)
        capture.unwatch(client.id)
    }

    private fun packet(client: Client, request: JSONObject) {
        val type = request.requiredString("type")
        val target = request.string("hostId")
        if (target != null) require(target == hostId) { "Host ID does not match this Android Node" }
        if (type.startsWith("surface_") && type != "surface_list") {
            require(target == hostId && request.string("surfaceId") == SCREEN_ID) { "Unknown Android surface" }
        }
        when (type) {
            "surface_list" -> send(client, json("type" to "surface_list", "surfaces" to jsonArray(listOf(surface(client)))).apply {
                request.string("requestId")?.let { put("requestId", it) }
            })
            "surface_watch" -> {
                val tier = SurfaceTier.parse(request.requiredString("tier"))
                client.requestedTier = tier
                updateWatch(client)
                send(client, state(client))
            }
            "surface_unwatch" -> {
                client.requestedTier = null
                updateWatch(client)
                revokeHumanControl(client)
            }
            "surface_lease_grant" -> askConsent(client, request)
            "surface_lease_revoke" -> {
                if (consent?.client === client) consent = null
                val changed = leases.revoke(owner = client.id, leaseId = request.string("leaseId"))
                if (!changed) send(client, state(client))
            }
            "surface_human_input" -> {
                val permit = LeasePermit(client.id, request.requiredString("leaseId"), LeaseHolder.HUMAN)
                val action = ScreenAction.parse(requireNotNull(request.optJSONObject("input")), human = true)
                require(leases.permits(permit)) { "A human control lease is required" }
                driver.act(permit, action) { client.connected }.whenComplete { ok, error ->
                    main.post { if (error != null || ok != true) fail(client, "Android did not accept the input") }
                }
            }
            "surface_snapshot" -> snapshot(client)
            "node_files_list" -> query(client, request) { documents.list(request.string("path") ?: "") }
            "node_files_read" -> query(client, request) { documents.read(request.requiredString("path", 2_048)) }
            "node_history" -> {
                val workspace = request.requiredString("workspaceId")
                require(client.workspaces.size < 64 || workspace in client.workspaces)
                client.workspaces.add(workspace)
                query(client, request) { json("messages" to records(store.history(workspace, request.cursor()))) }
            }
            "node_sync_pull" -> query(client, request) { json("messages" to records(store.pendingSync(request.cursor()))) }
            "node_sync_ack" -> query(client, request) {
                val seq = requireNotNull(request.integer("seq")?.takeIf { it > 0 })
                json("acknowledged" to store.acknowledge(seq, request.requiredString("msgId")))
            }
            "node_turn_start" -> {
                val workspace = request.requiredString("workspaceId")
                require(client.workspaces.size < 64 || workspace in client.workspaces)
                client.workspaces.add(workspace)
                sessions.submit(workspace, request.requiredString("requestId"), request.requiredString("text", NodeStore.TEXT_LIMIT),
                    leases.forTurn(client.id, workspace), { client.connected }) { body ->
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
    }

    private fun heartbeat() {
        val state = json("type" to "node_status", "hostId" to hostId, "busy" to sessions.busy)
        clients.values.toList().forEach { send(it, state) }
    }

    private fun askConsent(client: Client, request: JSONObject) {
        check(foreground && driver.interactive()) { "Enable Android accessibility before granting control" }
        val holder = LeaseHolder.parse(request.requiredString("holder"))
        if (holder == LeaseHolder.HUMAN) check(client.viewer.watch != null) { "Watch the surface before taking control" }
        if (holder == LeaseHolder.AI) check(Settings.canDrawOverlays(this)) { "Enable the emergency overlay before granting AI control" }
        val workspace = request.string("workspaceId")
        require(workspace == null || (workspace.length in 1..256 && workspace.none(Char::isWhitespace)))
        val ttl = requireNotNull(request.integer("ttlMs")?.takeIf { it > 0 }).coerceAtMost(ControlLeases.MAX_TTL_MS)
        val previous = consent
        check(previous == null || SystemClock.elapsedRealtime() >= previous.deadline) { "A control confirmation is already pending" }
        val next = Consent(client, UUID.randomUUID().toString(), holder, workspace, ttl, SystemClock.elapsedRealtime() + 30_000)
        consent = next
        main.postDelayed({ if (consent === next) consent = null }, 30_000)
        send(client.reply, NodeIpc.ASK_CONSENT) {
            putString("page", client.id)
            putString("consent", next.id)
            putString("holder", holder.wire)
            putString("workspace", workspace)
            putLong("ttl", ttl)
        }
    }

    private fun confirm(client: Client, data: Bundle) {
        val pending = consent ?: return
        if (pending.client !== client || pending.id != data.getString("consent")) return
        consent = null
        if (!data.getBoolean("allowed")) {
            fail(client, "Android control was declined")
            return
        }
        check(client.connected && client.visible && SystemClock.elapsedRealtime() < pending.deadline && driver.interactive()) {
            "Android control confirmation expired"
        }
        if (pending.holder == LeaseHolder.HUMAN) check(client.viewer.watch != null)
        leases.grant(client.id, pending.holder, pending.workspace, pending.ttl) {
            if (pending.holder == LeaseHolder.AI) check(overlay.show()) { "Could not display the emergency overlay" }
        }
    }

    private fun leaseChanged(lease: ControlLease?) {
        main.removeCallbacks(leaseClock)
        if (lease?.permit?.holder != LeaseHolder.AI) overlay.hide()
        if (lease != null) main.postDelayed(leaseClock, (lease.deadline - SystemClock.elapsedRealtime()).coerceAtLeast(0))
        capture.humanControl(lease?.permit?.holder == LeaseHolder.HUMAN)
        keepAlive.control(lease?.permit?.holder == LeaseHolder.AI)
        publishState()
    }

    private fun emergency() {
        consent = null
        leases.revoke()
        sessions.interrupt()
    }

    private fun updateWatch(client: Client) {
        val tier = client.requestedTier.takeIf { client.visible && client.connected }
        client.viewer.select(tier)
        if (tier == null) capture.unwatch(client.id) else capture.watch(client.id, tier)
    }

    private fun revokeHumanControl(client: Client) {
        if (consent?.let { it.client === client && it.holder == LeaseHolder.HUMAN } == true) consent = null
        val current = leases.current()?.permit
        if (current?.holder == LeaseHolder.HUMAN) leases.revoke(client.id, current.leaseId)
    }

    private fun stopCapture() {
        capture.stop()
        captureState(null)
    }

    private fun captureState(generation: Long?) {
        authorizedProjection = generation
        if (!projection) {
            leases.revoke()
            clients.values.forEach { it.viewer.clearPending() }
        }
        if (foreground) keepAlive.foreground(projection)
        publishState()
    }

    private fun snapshot(client: Client) {
        val watch = requireNotNull(client.viewer.snapshotWatch()) { "Snapshot requires an active watch" }
        val generation = capture.generation()
        fun valid() = client.connected && client.viewer.watch === watch && capture.isCurrent(generation)
        require(projection) { "Screen capture is unavailable" }
        val now = SystemClock.elapsedRealtime()
        require(client.lastSnapshot?.let { now - it >= 250 } ?: true) { "Snapshot requested too quickly" }
        client.lastSnapshot = now
        capture.snapshot(watch.tier, ::valid).whenComplete { frame, _ ->
            main.post {
                if (valid() && projection) {
                    if (frame == null) fail(client, "Screen capture is unavailable")
                    else sendFrame(client, frameDelivery(frame))
                }
            }
        }
    }

    private fun pushFrame(frame: ScreenFrame) {
        if (destroyed || !projection) return
        val viewers = clients.values.filter { it.viewer.watch?.tier == frame.tier }
        if (viewers.isEmpty()) return
        val delivery = frameDelivery(frame)
        viewers.forEach { sendFrame(it, delivery) }
    }

    private fun frameDelivery(frame: ScreenFrame): SurfaceViewer.Delivery {
        val seq = ++frameSeq
        val packet = json(
            "type" to "surface_frame", "hostId" to hostId, "meta" to frame.meta(seq),
            "data" to Base64.getEncoder().encodeToString(frame.data),
        )
        return SurfaceViewer.Delivery(packet, seq, frame.captureSeq)
    }

    private fun sendFrame(client: Client, delivery: SurfaceViewer.Delivery) {
        if (!client.connected) return
        client.viewer.offer(delivery)?.let { send(client, it.packet, it.seq) }
    }

    private fun surface(client: Client, lease: ControlLease? = leases.current()) = screenSurface(
        hostId, driver.size(), projection || ArteamAccessibilityService.instance != null, lease, client.id,
    )

    private fun state(client: Client, lease: ControlLease? = leases.current()) =
        json("type" to "surface_state", "surface" to surface(client, lease))

    private fun publishState() {
        if (destroyed) return
        val lease = leases.current()
        clients.values.toList().forEach { send(it, state(it, lease)) }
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

    private fun updateTree(reply: Messenger, uri: Uri?) {
        if (uri != null) {
            require(uri.scheme == "content" && DocumentsContract.isTreeUri(uri)) { "请选择文档目录" }
            require(contentResolver.persistedUriPermissions.any { it.uri == uri && it.isReadPermission }) {
                "目录的只读授权已失效"
            }
        }
        val old = treeGrant?.uri
        treeGrant = null
        if (old != null && old != uri) runCatching {
            contentResolver.releasePersistableUriPermission(old, Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        store.setDocumentTree(uri?.toString())
        treeGrant = uri?.let(::TreeGrant)
        nativeStatus(reply, if (uri == null) "已撤销目录授权" else "已保存目录只读授权")
    }

    override fun onDestroy() {
        destroyed = true
        ArteamAccessibilityService.changed = null
        main.removeCallbacks(leaseClock)
        unregisterReceiver(screenOff)
        getSystemService(DisplayManager::class.java).unregisterDisplayListener(displays)
        getSystemService(AppOpsManager::class.java).stopWatchingMode(appOpsListener)
        clients.values.toList().forEach(::disconnect)
        leases.revoke()
        capture.close()
        overlay.hide()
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
