package fogsong.yoke

import fogsong.yoke.control.AiControlCoordinator
import fogsong.yoke.control.AiControlOverlayContract
import fogsong.yoke.control.AiControlScope
import fogsong.yoke.control.AiControlSession
import fogsong.yoke.control.AiControlTurn
import fogsong.yoke.control.AndroidDriver
import fogsong.yoke.control.ControlLease
import fogsong.yoke.control.ControlLeases
import fogsong.yoke.control.EmergencyOverlay
import fogsong.yoke.control.LeaseHolder
import fogsong.yoke.control.LeasePermit
import fogsong.yoke.control.PROMPT_TIMEOUT_MS
import fogsong.yoke.control.PendingAiConsent
import fogsong.yoke.control.ScreenPromptActivity
import fogsong.yoke.control.ShizukuBridge
import fogsong.yoke.core.CenterAddress
import fogsong.yoke.core.CenterCall
import fogsong.yoke.core.CenterConfig
import fogsong.yoke.core.CenterConnection
import fogsong.yoke.core.CenterPhase
import fogsong.yoke.core.CenterPowerProfile
import fogsong.yoke.core.CenterResponder
import fogsong.yoke.core.CenterStatus
import fogsong.yoke.core.DevicePermissions
import fogsong.yoke.core.KeepAliveController
import fogsong.yoke.core.NodeIpc
import fogsong.yoke.core.NodeMessage
import fogsong.yoke.core.NodeStore
import fogsong.yoke.core.ScopedDocuments
import fogsong.yoke.core.SettingsSnapshot
import fogsong.yoke.core.UiText
import fogsong.yoke.core.centerCapabilities
import fogsong.yoke.core.decodeUtf8
import fogsong.yoke.core.hasAllFilesAccess
import fogsong.yoke.core.integer
import fogsong.yoke.core.json
import fogsong.yoke.core.jsonArray
import fogsong.yoke.core.requiredString
import fogsong.yoke.core.string
import fogsong.yoke.runtime.AndroidTransfers
import fogsong.yoke.runtime.AndroidWorkspaces
import fogsong.yoke.runtime.CodexSelection
import fogsong.yoke.runtime.LoginMode
import fogsong.yoke.runtime.NodeSessions
import fogsong.yoke.runtime.RemoteCodex
import fogsong.yoke.runtime.RemoteLaunch
import fogsong.yoke.runtime.RemoteNodeSessions
import fogsong.yoke.runtime.RemoteRuntime
import fogsong.yoke.runtime.RuntimePaths
import fogsong.yoke.runtime.idleThreadPool
import fogsong.yoke.runtime.installPython
import fogsong.yoke.runtime.stream
import fogsong.yoke.surface.AndroidPeerPool
import fogsong.yoke.surface.InputStatus
import fogsong.yoke.surface.OrderedInput
import fogsong.yoke.surface.PeerConnectionFactoryAdapter
import fogsong.yoke.surface.PeerOwner
import fogsong.yoke.surface.PhoneApproval
import fogsong.yoke.surface.RemoteSurface
import fogsong.yoke.surface.SCREEN_ID
import fogsong.yoke.surface.ScreenBounds
import fogsong.yoke.surface.ScreenCaptureManager
import fogsong.yoke.surface.ScreenFrame
import fogsong.yoke.surface.SurfaceTier
import fogsong.yoke.surface.SurfaceViewer
import fogsong.yoke.surface.WebRtcPeerFactory
import fogsong.yoke.surface.screenSurface

import android.Manifest
import android.app.AppOpsManager
import android.app.KeyguardManager
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.hardware.display.DisplayManager
import android.net.ConnectivityManager
import android.net.Network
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
import android.os.PowerManager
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
    private val createOverlay: (Context, () -> Unit) -> AiControlOverlayContract = ::EmergencyOverlay,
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

    private class UiObserver(val reply: Messenger, val death: IBinder.DeathRecipient) {
        var visible = false
        var settings = false
        var lastSettings: SettingsSnapshot? = null
    }

    private val main = Handler(Looper.getMainLooper())
    private val ipc = Messenger(Handler(main.looper, ::receive))
    private val queryWorker = idleThreadPool(2)
    private val transferWorker = idleThreadPool(4)
    private val clients = mutableMapOf<IBinder, Client>()
    private var localInputs = OrderedInput()
    private val uiObservers = mutableMapOf<IBinder, UiObserver>()
    private lateinit var store: NodeStore
    private lateinit var hostId: String
    private lateinit var centerConfig: CenterConfig
    private lateinit var center: CenterConnection
    private lateinit var remote: RemoteSurface
    private lateinit var projectionNotice: ProjectionPromptNotification
    private lateinit var controlNotice: RemoteControlNotification
    private lateinit var aiControl: AiControlCoordinator
    private var centerStatus = CenterStatus()
    private lateinit var selection: CodexSelection
    private lateinit var documents: ScopedDocuments
    private lateinit var driver: AndroidDriver
    private lateinit var overlay: AiControlOverlayContract
    private lateinit var capture: ScreenCaptureManager
    private lateinit var peerPool: AndroidPeerPool
    private lateinit var keepAlive: KeepAliveController
    private lateinit var sessions: NodeSessions
    private lateinit var workspaces: AndroidWorkspaces
    private lateinit var transfers: AndroidTransfers
    private lateinit var execution: RemoteNodeSessions
    private val busy get() = sessions.busy || execution.busy
    private var trustCenterControl = false
    private var shareSystemAudio = false
    private var allowAgentControlSelf = false
    private var shizukuKeepAlive = false
    private var lastShizukuRestoreMs = 0L
    private var quota: JSONObject? = null
    private lateinit var connectivity: ConnectivityManager
    private lateinit var power: PowerManager
    private var defaultNetwork: Network? = null
    private var usableNetwork: Network? = null
    private var interactive = false
    private var powerRestricted = false
    private var displayTracked = false
    private var controlActive = false
    private var lastBusy = false
    private var consent: Consent? = null
    private val consentDeadline = Runnable { cancelLocalConsent() }
    private var authorizedProjection: Long? = null
    private var authorizingProjection = false
    private var projectionNotified = false
    private var controlNotified = false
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
                if (!Settings.canDrawOverlays(this)) {
                    aiControl.reset("Android emergency overlay permission was removed")
                    leases.revoke()
                }
                publishSettings()
            }
        }
    }
    private val networks = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
            defaultNetwork = network
            if (Build.VERSION.SDK_INT < 29) updateNetwork(network)
        }

        override fun onBlockedStatusChanged(network: Network, blocked: Boolean) {
            if (network == defaultNetwork) updateNetwork(network.takeUnless { blocked })
        }

        override fun onLost(network: Network) {
            if (network != defaultNetwork) return
            defaultNetwork = null
            updateNetwork(null)
        }
    }

    private val powerChanges = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            readPowerState()
            if (intent?.action == Intent.ACTION_SCREEN_OFF) {
                interactive = false
                cancelLocalConsent()
                aiControl.suspendControl("Android screen was locked")
                leases.revoke()
                remote.cancelConsent("Android screen was locked", reset = true)
                clearProjectionPrompt()
                if (authorizedProjection != null || authorizingProjection) stopCapture()
            }
            updateCenterPower()
            updateDisplayTracking()
        }
    }
    private val displays = object : DisplayManager.DisplayListener {
        override fun onDisplayAdded(displayId: Int) = Unit
        override fun onDisplayRemoved(displayId: Int) = Unit
        override fun onDisplayChanged(displayId: Int) {
            if (displayId == Display.DEFAULT_DISPLAY) updateGeometry()
        }
    }

    private fun openVpnSocket(address: java.net.InetAddress, port: Int): java.net.Socket {
        val cm = getSystemService(android.net.ConnectivityManager::class.java)
        val network = cm.activeNetwork?.takeIf {
            cm.getNetworkCapabilities(it)?.hasTransport(android.net.NetworkCapabilities.TRANSPORT_VPN) == true
        } ?: throw java.io.IOException("Fake DNS address requires an active VPN")
        val socket = network.socketFactory.createSocket()
        try {
            socket.connect(java.net.InetSocketAddress(address, port), 8_000)
            return socket
        } catch (e: Exception) {
            runCatching { socket.close() }
            throw e
        }
    }

    override fun onCreate() {
        super.onCreate()
        power = getSystemService(PowerManager::class.java)
        connectivity = getSystemService(ConnectivityManager::class.java)
        readPowerState()
        store = NodeStore(this)
        trustCenterControl = store.trustCenterControl()
        shareSystemAudio = store.shareSystemAudio()
        allowAgentControlSelf = store.allowAgentControlSelf()
        shizukuKeepAlive = store.shizukuKeepAlive()
        ArteamAccessibilityService.allowSelfControl = allowAgentControlSelf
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
        controlNotice = RemoteControlNotification(this)
        overlay = createOverlay(this, ::emergency)
        aiControl = AiControlCoordinator(main, leases, overlay, store.aiControlScope(), { scope ->
            store.setAiControlScope(scope)
            main.post { publishSettings() }
        },
            setupProblem = {
                when {
                    !screenUnlocked() -> "Unlock the Android phone before granting control"
                    ArteamAccessibilityService.instance == null -> "Enable the Yoke accessibility service before granting control"
                    !Settings.canDrawOverlays(this) -> "Enable the Yoke emergency overlay before granting control"
                    else -> null
                }
            },
            blocked = ::controlPromptsBlocking,
            present = ::presentAiConsent,
            dismiss = controlNotice::dismiss,
        )
        capture = createCapture(this, { generation, frame ->
            main.post { if (capture.isCurrent(generation)) pushFrame(frame) }
        }, { generation, enabled ->
            main.post {
                if (!destroyed && capture.isCurrent(generation)) captureState(generation.takeIf { enabled })
            }
        })
        driver = AndroidDriver(this, main, leases, capture, overlay, {
            controlPromptsBlocking() || aiControl.waitingForConsent
        }, { action ->
            val packet = json("type" to "surface_overlay", "hostId" to hostId,
                "coordinateSpace" to "viewport", "overlay" to action)
            sendWatchers(packet)
            remote.trace(packet)
            if (::peerPool.isInitialized) peerPool.sendOverlay(packet)
        }, ::awaitVisualProjection)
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
                        updateCenterPower()
                        updateDisplayTracking()
                    }
                }
            },
        )
        geometry = driver.size()
        rotation = getSystemService(DisplayManager::class.java).getDisplay(Display.DEFAULT_DISPLAY)?.rotation
        keepAlive = KeepAliveController(this)
        val paths = RuntimePaths(File(applicationInfo.nativeLibraryDir, "libcodex.so"),
            File(filesDir, "home"), File(filesDir, "codex"), File(cacheDir, "codex"), File(cacheDir, "codex-roots.pem"),
            lazy { installPython(applicationContext) })
        sessions = NodeSessions(main, store, paths, driver, documents, { _, status ->
            if (!destroyed) {
                keepAlive.task(busy, if (execution.busy) UiText.codex_is_handling_a_center_task else status)
                syncBusyState()
            }
        }, ::publishMessage, vpnSocket = ::openVpnSocket, aiControl = aiControl) { account ->
            if (!destroyed) {
                if (!busy) {
                    val active = account.login != null
                    keepAlive.task(active, if (active) UiText.waiting_for_codex_sign_in else UiText.waiting_for_local_tasks)
                }
                if (::center.isInitialized) center.publishCapabilities()
                updateCenterPower()
                publishSettings()
            }
        }
        workspaces = AndroidWorkspaces(this, store) { sessions.accounts.status.catalog }
        transfers = AndroidTransfers(workspaces, peerPool, ioExecutor = transferWorker)
        center = CenterConnection(
            main, { centerCapabilities(defaultSelection(), quota) }, ::centerChanged, ::centerCall,
            onLinkLost = { if (::remote.isInitialized) remote.markDisconnected() },
        )
        remote = RemoteSurface(
            main, center, { hostId },
            { screenSurface(hostId, geometry, true, null, "", projectionStatus(), currentStreamMode())
                .apply { phoneApproval()?.let { put("approval", it.json()) } } },
            { geometryEpoch }, { projection }, { foreground },
            { consent == null && !aiControl.waitingForConsent && ArteamAccessibilityService.instance != null },
            capture, driver, overlay, leases,
            { token, offer ->
                if (offer.holder == LeaseHolder.AI && !Settings.canDrawOverlays(this)) false
                else {
                    controlNotified = controlNotice.show(token, offer, centerConfig.address?.origin.orEmpty())
                    visibleReviewClient()?.let { showPhoneReviews(it.reply) }
                    true
                }
            },
            { controlNotice.dismiss() }, ::frameDelivery,
            onWatchChanged = { watching ->
                if (!watching) releaseCaptureIfIdle()
                updateDisplayTracking()
            },
            onProjectionNeeded = ::requestProjectionOnDemand,
            onConsentChanged = ::publishState,
            trustCenterControl = { trustCenterControl },
            onPeersBound = { bindings -> peerPool.bindSurfacePeers(bindings) },
            onPeerReceipt = { binding, packet -> peerPool.sendPacket(binding, packet) },
        )
        ScreenPromptActivity.visibilityChanged = ::publishState
        val codex = RemoteCodex(paths, { sessions.newProxy() }, driver, documents, workspaces::documents, aiControl)
        execution = RemoteNodeSessions(workspaces, File(cacheDir, "center-uploads"), { main.post(it) },
            openRemote ?: codex::open, center::event, center::call, { center.isLinkAlive && !destroyed }, remote::permitForTurn,
            ::defaultSelection, {
                if (!destroyed) {
                    keepAlive.task(busy, if (busy) UiText.codex_is_working else UiText.waiting_for_tasks)
                    syncBusyState()
                }
            }, { quota = it; center.publishCapabilities() }, { remote.sessionOwner }, aiControl,
            { leases.revoke(it.owner, it.leaseId) })
        connectivity.registerDefaultNetworkCallback(networks, main)
        defaultNetwork = connectivity.activeNetwork
        updateNetwork(defaultNetwork)
        updateCenterPower()
        center.configure(centerConfig)
        ArteamAccessibilityService.changed = { available ->
            if (!available) {
                cancelLocalConsent()
                aiControl.reset("Android accessibility was disabled")
                leases.revoke()
                remote.cancelConsent("Android accessibility was disabled", reset = true)
                if (shizukuKeepAlive && !destroyed) {
                    maybeRestoreAccessibilityViaShizuku(force = false, reply = null)
                }
            }
            publishState()
            publishSettings()
        }
        if (shizukuKeepAlive && ArteamAccessibilityService.instance == null) {
            maybeRestoreAccessibilityViaShizuku(force = false, reply = null)
        }
        getSystemService(AppOpsManager::class.java).startWatchingMode(
            AppOpsManager.OPSTR_SYSTEM_ALERT_WINDOW, packageName, appOpsListener,
        )
        val filter = IntentFilter().apply {
            addAction(Intent.ACTION_SCREEN_OFF)
            addAction(Intent.ACTION_SCREEN_ON)
            addAction(PowerManager.ACTION_POWER_SAVE_MODE_CHANGED)
            addAction(PowerManager.ACTION_DEVICE_IDLE_MODE_CHANGED)
        }
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(powerChanges, filter, RECEIVER_NOT_EXPORTED)
        else registerReceiver(powerChanges, filter)
    }

    private fun updateNetwork(network: Network?) {
        if (destroyed) return
        val previous = usableNetwork
        usableNetwork = network
        center.networkChanged(network != null, previous != null && network != null && network != previous)
    }

    private fun readPowerState() {
        interactive = power.isInteractive
        powerRestricted = power.isPowerSaveMode || power.isDeviceIdleMode
    }

    private fun syncBusyState() {
        if (lastBusy == busy) return
        lastBusy = busy
        if (clients.isNotEmpty()) {
            val event = json("type" to "node_status", "hostId" to hostId, "busy" to busy)
            clients.values.toList().forEach { send(it, event) }
        }
        updateCenterPower()
        publishSettings()
    }

    private fun updateCenterPower() {
        if (destroyed) return
        val visible = interactive && (uiObservers.values.any { it.visible || it.settings } || clients.values.any { it.visible })
        val streaming = ::peerPool.isInitialized && peerPool.hasActiveMediaPeers()
        center.setPowerProfile(when {
            visible || busy || sessions.accounts.status.login != null || projection ||
                authorizingProjection || controlActive || streaming -> CenterPowerProfile.ACTIVE
            !interactive || powerRestricted -> CenterPowerProfile.QUIET
            else -> CenterPowerProfile.BACKGROUND
        })
    }

    private fun screenUnlocked() =
        interactive && power.isInteractive && !getSystemService(KeyguardManager::class.java).isKeyguardLocked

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
        if (intent?.action == NodeIpc.AI_CONTROL_DECISION) {
            val scope = if (intent.getBooleanExtra("allowed", false)) {
                AiControlScope.parse(intent.getStringExtra("scope")) ?: return START_STICKY
            } else null
            aiControl.decide(intent.getStringExtra("token"), scope)
            publishSettings()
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
                if (data != null && hasCaptureDemand() && screenUnlocked()) {
                    if (authorizedProjection != null || authorizingProjection) {
                        leases.revoke()
                        stopCapture()
                    }
                    authorizingProjection = true
                    clearProjectionPrompt()
                    try {
                        keepAlive.foreground(capturing = true)
                        updateCenterPower()
                        updateDisplayTracking()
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
                aiControl.reset("Android screen sharing stopped")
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
        val aiActive = leases.current()?.permit?.holder == LeaseHolder.AI
        return hasWatchDemand() || aiActive
    }

    private fun hasWatchDemand(): Boolean {
        val localWatching = clients.values.any { it.connected && it.visible && it.requestedTier != null }
        val webrtcWatching = ::peerPool.isInitialized && peerPool.hasActiveMediaPeers()
        return localWatching || remote.isWatching || webrtcWatching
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

    private fun visibleReviewClient() = clients.values.firstOrNull { it.connected && it.visible }

    private fun phoneApproval(): PhoneApproval? {
        fun status(notified: Boolean, token: String?) =
            if (notified || ScreenPromptActivity.isReviewing(token)) PhoneApproval.Status.WAITING
            else PhoneApproval.Status.NOTIFICATIONS_BLOCKED
        projectionNotice.pendingToken?.let {
            return PhoneApproval(PhoneApproval.Kind.PROJECTION, status(projectionNotified, it))
        }
        remote.pendingLeaseId?.let {
            return PhoneApproval(PhoneApproval.Kind.CONTROL, status(controlNotified, controlNotice.remoteToken), it)
        }
        return null
    }

    private fun showPhoneReviews(reply: Messenger) {
        if (ScreenPromptActivity.reviewVisible || !screenUnlocked()) return
        projectionNotice.pendingToken?.let { token ->
            if (projectionNotice.accepts(token)) {
                send(reply, NodeIpc.REQUEST_PROJECTION) { putString("token", token) }
                return
            }
        }
        controlNotice.remoteToken?.let { token ->
            send(reply, NodeIpc.REMOTE_CONTROL_REVIEW) { putString("token", token) }
        }
    }

    private fun controlPromptsBlocking() = consent != null || remote.waitingForConsent ||
        projectionNotice.pending || authorizingProjection || (authorizedProjection != null && !projection) ||
        ScreenPromptActivity.reviewVisible

    private fun presentAiConsent(request: PendingAiConsent, deadline: Long, session: AiControlSession) {
        val origin = if (session.remote) centerConfig.address?.origin.orEmpty() else ""
        controlNotice.showAi(request, deadline, origin)
        if (!screenUnlocked()) return
        val client = clients.values.firstOrNull { it.connected && it.visible }
        if (client != null && send(client.reply, NodeIpc.AI_CONTROL_REVIEW) {
                putString("token", request.requestId)
            }) return
        ArteamAccessibilityService.instance?.let { service ->
            runCatching {
                service.startActivity(controlReview(service, request.requestId).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            }
        }
    }

    private fun awaitVisualProjection(allowed: () -> Boolean): java.util.concurrent.CompletableFuture<Unit> {
        val result = java.util.concurrent.CompletableFuture<Unit>()
        val wasPending = projectionNotice.pending
        if (!projection) requestProjectionOnDemand()
        val requested = projectionNotice.pendingToken.takeUnless { wasPending }
        result.whenComplete { _, _ ->
            if (result.isCancelled && requested != null) main.post {
                if (projectionNotice.accepts(requested) && !hasWatchDemand()) clearProjectionPrompt()
            }
        }
        val deadline = SystemClock.elapsedRealtime() + PROMPT_TIMEOUT_MS
        fun poll() {
            if (result.isDone) return
            when {
                !allowed() || destroyed -> result.cancel(false)
                projection && !ScreenPromptActivity.reviewVisible -> result.complete(Unit)
                (!projection && projectionStatus() == "idle") || SystemClock.elapsedRealtime() >= deadline ->
                    result.completeExceptionally(IllegalStateException("Android screen sharing was declined or timed out. Allow it on the phone to capture an image."))
                else -> main.postDelayed(::poll, 60)
            }
        }
        poll()
        return result
    }

    private fun requestProjectionOnDemand() {
        if (destroyed || projectionStatus() != "idle" || !hasCaptureDemand()) return
        val token = projectionNotice.begin(centerConfig.address?.origin.orEmpty(),
            leases.current()?.permit?.holder == LeaseHolder.AI)
        projectionNotified = projectionNotice.show(token)
        main.removeCallbacks(projectionPromptTimeout)
        main.postDelayed(projectionPromptTimeout, PROMPT_TIMEOUT_MS)
        visibleReviewClient()?.let { showPhoneReviews(it.reply) }
        publishState()
        publishSettings()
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
                NodeIpc.DESCRIBE -> {
                    describe(reply)
                    showPhoneReviews(reply)
                    if (!ScreenPromptActivity.reviewVisible && screenUnlocked()) {
                        aiControl.state.value.pending?.let { pending ->
                            send(reply, NodeIpc.AI_CONTROL_REVIEW) { putString("token", pending.requestId) }
                        }
                    }
                }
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
                NodeIpc.VISIBILITY -> {
                    val visible = data.getBoolean("visible")
                    if (visible) observeUi(reply).visible = true
                    else uiObservers[reply.binder]?.let {
                        it.visible = false
                        if (!it.settings) removeUiObserver(it)
                    }
                    if (client != null) {
                        client.visible = visible
                        updateWatch(client)
                        if (!visible) revokeHumanControl(client)
                    }
                    updateCenterPower()
                    updateDisplayTracking()
                }
                NodeIpc.LOGIN -> {
                    check(!busy) { UiText.wait_for_the_current_codex_task_to }
                    val mode = requireNotNull(LoginMode.parse(data.getString("mode")))
                    val id = requireNotNull(data.getString("id")?.takeIf { it.length in 1..64 })
                    val key = if (mode == LoginMode.API_KEY) requireNotNull(
                        data.getString("key")?.trim()?.takeIf { it.isNotBlank() && it.length <= 1_024 },
                    ) { UiText.enter_a_valid_api_key } else null
                    sessions.accounts.start(id, mode, key)
                }
                NodeIpc.SETTINGS_SUBSCRIBE -> {
                    observeUi(reply).apply {
                        settings = true
                        lastSettings = null
                    }
                    publishSettings()
                    updateCenterPower()
                    if (!busy) sessions.accounts.refresh()
                }
                NodeIpc.SETTINGS_UNSUBSCRIBE -> uiObservers[reply.binder]?.let {
                    it.settings = false
                    it.lastSettings = null
                    if (!it.visible) removeUiObserver(it)
                    updateCenterPower()
                }
                NodeIpc.SETTINGS_REFRESH -> {
                    if (uiObservers[reply.binder]?.settings == true) publishSettings()
                    else send(reply, NodeIpc.SETTINGS_STATE) { putString("text", snapshot().wire(native = true).toString()) }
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
                NodeIpc.SETTINGS_SET_AI_CONTROL_SCOPE -> {
                    val scope = requireNotNull(AiControlScope.parse(data.getString("scope"))) { "Unknown Android control scope" }
                    aiControl.setPolicy(scope)
                    publishSettings()
                }
                NodeIpc.SETTINGS_SET_ALLOW_SELF_CONTROL -> {
                    val enabled = data.getBoolean("enabled")
                    store.setAllowAgentControlSelf(enabled)
                    allowAgentControlSelf = enabled
                    ArteamAccessibilityService.allowSelfControl = enabled
                    publishSettings()
                }
                NodeIpc.SETTINGS_SET_SHIZUKU_KEEP_ALIVE -> {
                    val enabled = data.getBoolean("enabled")
                    store.setShizukuKeepAlive(enabled)
                    shizukuKeepAlive = enabled
                    if (enabled) maybeRestoreAccessibilityViaShizuku(force = true, reply = reply)
                    publishSettings()
                }
                NodeIpc.SETTINGS_SHIZUKU_RESTORE -> {
                    maybeRestoreAccessibilityViaShizuku(force = true, reply = reply)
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
        require(next.model == null || catalog.models.any { it.name == next.baseModel }) { UiText.this_model_is_unavailable }
        require(next.effort == null || catalog.selectedModel(next)?.efforts?.contains(next.effort) == true) {
            UiText.this_model_does_not_support_the_selected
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
            updateGeometry()
            remote.connected()
            centerSyncAvailable()
        } else if (wasOnline) {
            execution.disconnect()
            remote.disconnect()
            transfers.closeAll()
            peerPool.closeAll()
        }
        keepAlive.connection(status.phase)
        publishSettings()
    }

    private fun centerCall(call: CenterCall, reply: CenterResponder) {
        val request = requireNotNull(call.payload) { "Invalid Android node request" }
        when (call.method) {
            "surface_watch", "surface_unwatch", "surface_lease_grant", "surface_lease_revoke",
            "surface_human_input", "surface_snapshot", "surface_agent" -> remote.handle(call, request, reply)
            "surface_peer_pool" -> {
                val owner = PeerOwner.browser(request)
                val command = requireNotNull(request.optJSONObject("command")) { "Invalid peer pool command" }
                peerPool.handleCommand(owner, command).whenComplete { result, error ->
                    main.post {
                        if (destroyed || !call.live()) return@post
                        if (result != null) reply(result, null)
                        else reply.fail(error, "Peer pool unavailable")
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
            "peer_pool" -> {
                transfers.handlePeerPool(request).whenComplete { result, error ->
                    main.post {
                        if (destroyed || !call.live()) return@post
                        if (result != null) reply(result, null)
                        else reply.fail(error, "Peer pool unavailable")
                    }
                }
            }
            "rtc" -> {
                transfers.handleRtc(request).whenComplete { result, error ->
                    main.post {
                        if (destroyed || !call.live()) return@post
                        if (result != null) reply(result, null)
                        else reply.fail(error, "Transfer RTC unavailable")
                    }
                }
            }
            "transfer" -> {
                require(call.id != null) { "Invalid Android transfer request" }
                transferWorker.execute {
                    val result = runCatching {
                        check(call.live())
                        transfers.handleTransfer(request)
                    }
                    main.post {
                        if (destroyed || !call.live()) return@post
                        val error = result.exceptionOrNull()
                        if (error == null) reply(result.getOrNull(), null)
                        else reply.fail(error, "File transfer failed")
                    }
                }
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
                        if (error == null) reply(result.getOrNull(), null)
                        else reply.fail(error, "Android workspace unavailable")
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
        aiControlScope = aiControl.policy,
        allowAgentControlSelf = allowAgentControlSelf,
        shizukuKeepAlive = shizukuKeepAlive,
    )

    private fun maybeRestoreAccessibilityViaShizuku(force: Boolean, reply: Messenger?) {
        val now = SystemClock.elapsedRealtime()
        if (!force && now - lastShizukuRestoreMs < 10_000L) return
        lastShizukuRestoreMs = now
        queryWorker.execute {
            val ok = ShizukuBridge.restoreAccessibility(applicationContext)
            main.post {
                if (destroyed) return@post
                if (reply != null) {
                    nativeStatus(
                        reply,
                        if (ok) UiText.shizuku_accessibility_restored else UiText.shizuku_restore_failed,
                    )
                }
                publishState()
                publishSettings()
            }
        }
    }

    private fun observeUi(reply: Messenger): UiObserver = uiObservers.getOrPut(reply.binder) {
        lateinit var observer: UiObserver
        observer = UiObserver(reply, IBinder.DeathRecipient {
            main.post { removeUiObserver(observer) }
        })
        reply.binder.linkToDeath(observer.death, 0)
        observer
    }

    private fun removeUiObserver(observer: UiObserver) {
        val binder = observer.reply.binder
        if (!uiObservers.remove(binder, observer)) return
        runCatching { binder.unlinkToDeath(observer.death, 0) }
        updateCenterPower()
    }

    private fun publishSettings() {
        if (destroyed) return
        val observers = uiObservers.values.filter { it.settings }
        if (observers.isEmpty()) return
        val state = snapshot()
        val payload by lazy { state.wire(native = true).toString() }
        for (observer in observers) {
            if (state == observer.lastSettings) continue
            if (send(observer.reply, NodeIpc.SETTINGS_STATE) { putString("text", payload) }) {
                observer.lastSettings = state
            } else removeUiObserver(observer)
        }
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
            if (visible) updateGeometry()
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
            updateCenterPower()
            updateDisplayTracking()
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
        aiControl.disconnect(client.id)
        leases.revoke(owner = client.id)
        client.requestedTier = null
        client.viewer.select(null)
        capture.unwatch(client.id)
        releaseCaptureIfIdle()
        updateCenterPower()
        updateDisplayTracking()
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
                val watch = client.viewer.watch
                require(watch != null && projection && leases.permits(permit)) { "A human control lease is required" }
                localInputs.dispatch(request, { geometryEpoch }, { receipt, status ->
                    send(client, receipt)
                    when (status) {
                        InputStatus.RESET -> leases.revoke(client.id, permit.leaseId)
                        InputStatus.FAILED -> fail(client, "Android did not accept the input")
                        InputStatus.STALE -> fail(client, "Surface geometry changed")
                        InputStatus.APPLIED -> Unit
                    }
                }) { action, version, done ->
                    driver.act(permit, action) {
                        client.connected && client.viewer.watch === watch && projection && geometryEpoch == version
                    }.whenComplete { ok, error -> main.post { done(error == null && ok == true) } }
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
                    AiControlTurn(localSession(client, workspace), leases.forTurn(client.id, workspace)), { client.connected }, selection) { body ->
                    send(client, body.put("requestId", request.string("requestId")))
                }
            }
            "node_turn_interrupt", "node_session_close" -> {
                val session = localSession(client, request.requiredString("workspaceId"))
                sessions.interrupt(session)
                if (type == "node_session_close") {
                    aiControl.closeSession(session)
                    leases.forTurn(client.id, session.workspaceId)?.let { leases.revoke(it.owner, it.leaseId) }
                }
            }
            else -> throw IllegalArgumentException("Unknown Android Node message")
        }
    }

    private fun localSession(client: Client, workspace: String) = AiControlSession(client.id, workspace, workspace)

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
        check(!remote.waitingForConsent && !aiControl.waitingForConsent &&
            (previous == null || SystemClock.elapsedRealtime() >= previous.deadline)) {
            "A control confirmation is already pending"
        }
        val next = Consent(client, UUID.randomUUID().toString(), holder, workspace, ttl, SystemClock.elapsedRealtime() + PROMPT_TIMEOUT_MS)
        consent = next
        main.removeCallbacks(consentDeadline)
        main.postDelayed(consentDeadline, PROMPT_TIMEOUT_MS)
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

    private fun clearConsent() {
        consent = null
        main.removeCallbacks(consentDeadline)
    }

    private fun cancelLocalConsent() {
        val pending = consent ?: return
        clearConsent()
        send(pending.client.reply, NodeIpc.CANCEL_CONSENT) {
            putString("page", pending.client.id)
            putString("consent", pending.id)
        }
        controlFailed(pending.client)
    }

    private fun confirm(client: Client, data: Bundle) {
        val pending = consent ?: return
        if (pending.client !== client || pending.id != data.getString("consent")) return
        clearConsent()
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
        localInputs.close()
        localInputs = OrderedInput()
        main.removeCallbacks(leaseClock)
        controlActive = lease != null
        ArteamAccessibilityService.instance?.observeControl(controlActive)
        if (lease?.permit?.holder != LeaseHolder.AI) overlay.hide()
        lease?.deadline?.let { main.postDelayed(leaseClock, (it - SystemClock.elapsedRealtime()).coerceAtLeast(0)) }
        aiControl.leaseChanged(lease)
        capture.humanControl(lease?.permit?.holder == LeaseHolder.HUMAN)
        keepAlive.control(lease?.permit?.holder)
        if (lease == null) releaseCaptureIfIdle()
        updateCenterPower()
        updateDisplayTracking()
        publishState()
        remote.leaseChanged(lease)
    }

    private fun revokeControl(): Boolean {
        val hadControl = leases.current() != null
        aiControl.reset("Android emergency stop")
        cancelLocalConsent()
        remote.cancelConsent("Android emergency stop", reset = true)
        return leases.revoke() || hadControl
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
        if (generation != null && (!hasCaptureDemand() || !screenUnlocked())) {
            stopCapture()
            return
        }
        authorizedProjection = generation
        if (!projection) {
            if (consent?.holder == LeaseHolder.HUMAN) cancelLocalConsent()
            if (leases.current()?.permit?.holder == LeaseHolder.HUMAN) leases.revoke()
            clients.values.forEach { it.viewer.clearPending() }
            remote.clearCapture()
        }
        if (foreground) keepAlive.foreground(projection)
        updateCenterPower()
        updateDisplayTracking()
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
        if (remoteWatching) remote.stream(delivery) {
            // Bound peer viewers are excluded from Center frame broadcasts.
            // Send the binary payload separately, without duplicating base64 in the header.
            if (::peerPool.isInitialized) {
                peerPool.sendFallbackFrame(json(
                    "type" to "surface_frame", "hostId" to hostId, "meta" to frame.meta(delivery.seq),
                    "geometryEpoch" to frame.geometryEpoch,
                ), frame.data)
            }
        }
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

    private fun updateDisplayTracking() {
        val streaming = ::peerPool.isInitialized && peerPool.hasActiveMediaPeers()
        val wanted = !destroyed && interactive && (projection || authorizingProjection || controlActive ||
            remote.isWatching || streaming || clients.values.any { it.visible })
        if (wanted == displayTracked) return
        displayTracked = wanted
        val displayManager = getSystemService(DisplayManager::class.java)
        if (wanted) {
            displayManager.registerDisplayListener(displays, main)
            updateGeometry()
        } else displayManager.unregisterDisplayListener(displays)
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
    ).put("geometryEpoch", geometryEpoch).apply {
        phoneApproval()?.takeIf { it.kind == PhoneApproval.Kind.PROJECTION }?.let { put("approval", it.json()) }
    }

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
        ScreenPromptActivity.visibilityChanged = null
        ArteamAccessibilityService.changed = null
        main.removeCallbacks(leaseClock)
        clearConsent()
        clearProjectionPrompt()
        aiControl.reset("Android node stopped")
        unregisterReceiver(powerChanges)
        connectivity.unregisterNetworkCallback(networks)
        updateDisplayTracking()
        getSystemService(AppOpsManager::class.java).stopWatchingMode(appOpsListener)
        clients.values.toList().forEach { disconnect(it) }
        execution.disconnect()
        remote.disconnect()
        if (::transfers.isInitialized) transfers.close()
        if (::peerPool.isInitialized) peerPool.close()
        leases.revoke()
        driver.close()
        capture.close()
        overlay.hide()
        center.close()
        uiObservers.values.toList().forEach(::removeUiObserver)
        keepAlive.close()
        sessions.close()
        queryWorker.shutdown()
        transferWorker.shutdown()
        thread(name = "node-store-close", isDaemon = true) {
            sessions.awaitClose()
            if (queryWorker.awaitTermination(10, java.util.concurrent.TimeUnit.SECONDS)) store.close()
        }
        super.onDestroy()
    }
}
