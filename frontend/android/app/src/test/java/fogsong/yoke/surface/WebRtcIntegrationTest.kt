package fogsong.yoke.surface

import fogsong.yoke.AndroidNodeService
import fogsong.yoke.ArteamAccessibilityService
import fogsong.yoke.MainActivity
import fogsong.yoke.control.AndroidDriver
import fogsong.yoke.control.ControlLeases
import fogsong.yoke.control.EmergencyOverlay
import fogsong.yoke.control.LeaseHolder
import fogsong.yoke.control.LeasePermit
import fogsong.yoke.core.CenterAddress
import fogsong.yoke.core.CenterCall
import fogsong.yoke.core.CenterConfig
import fogsong.yoke.core.CenterConnection
import fogsong.yoke.core.CenterPhase
import fogsong.yoke.core.CenterResponder
import fogsong.yoke.core.CenterStatus
import fogsong.yoke.core.DevicePermissions
import fogsong.yoke.core.KeepAliveController
import fogsong.yoke.core.NodeIpc
import fogsong.yoke.core.NodeStore
import fogsong.yoke.core.SettingsSnapshot
import fogsong.yoke.core.centerCapabilities
import fogsong.yoke.core.json
import fogsong.yoke.core.string
import fogsong.yoke.runtime.CodexSelection
import fogsong.yoke.runtime.CodexStatus
import fogsong.yoke.runtime.http
import fogsong.yoke.runtime.stream

import android.accessibilityservice.AccessibilityService
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Handler
import android.os.Looper
import android.os.Message
import android.os.Messenger
import android.view.accessibility.AccessibilityNodeInfo
import java.net.InetAddress
import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ServiceController
import org.robolectric.annotation.Config
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.shadow.api.Shadow
import org.robolectric.shadows.ShadowAccessibilityService
import org.robolectric.util.ReflectionHelpers

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], manifest = Config.NONE, shadows = [WebRtcIntegrationTest.A11yShadow::class])
class WebRtcIntegrationTest {
    @Implements(AccessibilityService::class)
    class A11yShadow : ShadowAccessibilityService() {
        var root: AccessibilityNodeInfo? = null

        @Implementation fun getRootInActiveWindow(): AccessibilityNodeInfo? =
            root?.let(AccessibilityNodeInfo::obtain)
    }

    private class StubPeerConnection(
        override val hasVideoTrack: Boolean,
        override val hasAudioTrack: Boolean,
    ) : PeerConnectionAdapter {
        override var localSdp: String? = null
        override var iceGatheringState = PeerConnectionAdapter.IceGatheringState.COMPLETE
        override var iceConnectionState = PeerConnectionAdapter.IceConnectionState.NEW
        var closed = false
        var currentListener: PeerConnectionAdapter.Listener? = null

        override fun setListener(listener: PeerConnectionAdapter.Listener?) {
            this.currentListener = listener
        }

        override fun createDataChannel(label: String, negotiated: Boolean, id: Int, ordered: Boolean) =
            object : PeerDataChannel {
                override val label = label
                override val state = PeerDataChannel.State.OPEN
                override val bufferedAmount = 0L
                override fun send(data: ByteArray) = true
                override fun close() = Unit
                override fun setListener(listener: PeerDataChannel.Listener?) = Unit
            }

        override fun createOffer(): CompletableFuture<String> =
            CompletableFuture.completedFuture("v=0\r\na=fingerprint:sha-256 AA:BB\r\na=candidate:1 1 UDP 1 1.2.3.4 5000 typ host\r\n")

        override fun setLocalDescriptionOffer(sdp: String): CompletableFuture<Unit> {
            localSdp = sdp
            return CompletableFuture.completedFuture(Unit)
        }

        override fun setRemoteDescriptionAnswer(sdp: String): CompletableFuture<Unit> =
            CompletableFuture.completedFuture(Unit)

        override fun setRemoteDescriptionOffer(sdp: String): CompletableFuture<Unit> =
            CompletableFuture.completedFuture(Unit)

        override fun createAnswer(): CompletableFuture<String> =
            CompletableFuture.completedFuture("v=0\r\na=fingerprint:sha-256 CC:DD\r\na=candidate:1 1 UDP 1 1.2.3.4 5000 typ host\r\n")

        override fun setLocalDescriptionAnswer(sdp: String): CompletableFuture<Unit> {
            localSdp = sdp
            return CompletableFuture.completedFuture(Unit)
        }

        override fun applyVideoProfile(profile: PeerVideoProfile) = Unit
        override fun close() { closed = true }
    }

    private class StubPeerFactory : PeerConnectionFactoryAdapter {
        val connections = mutableListOf<StubPeerConnection>()

        override fun createConnection(
            route: PeerRoute,
            servers: List<PeerIceServer>,
            media: PeerMediaMode?,
            surfaceId: String?,
            audioEnabled: Boolean,
        ): PeerConnectionAdapter = StubPeerConnection(media != null, media == PeerMediaMode.AV && audioEnabled).also {
            connections.add(it)
        }

        override fun close() {
            connections.forEach { it.close() }
        }
    }

    private fun buildA11y(): ServiceController<ArteamAccessibilityService> {
        val controller = Robolectric.buildService(ArteamAccessibilityService::class.java).create()
        val service = controller.get()
        ReflectionHelpers.callInstanceMethod<Unit>(service, "onServiceConnected")
        Shadow.extract<A11yShadow>(service).root = AccessibilityNodeInfo.obtain().apply { packageName = "com.example.app" }
        return controller
    }

    @Test fun interruptingFeedbackDoesNotReportAnAccessibilityDisconnect() {
        val updates = mutableListOf<Boolean>()
        val original = ArteamAccessibilityService.changed
        ArteamAccessibilityService.changed = { updates.add(it) }
        try {
            val a11y = buildA11y()
            a11y.get().onInterrupt()
            assertEquals(listOf(true), updates)
            a11y.destroy()
            assertEquals(listOf(true, false), updates)
        } finally {
            ArteamAccessibilityService.changed = original
        }
    }

    @Test fun storePersistsTrustCenterControlAndShareSystemAudioDefaultFalse() {
        val context = RuntimeEnvironment.getApplication()
        val name = "webrtc.db"
        context.deleteDatabase(name)
        val store = NodeStore(context, name)
        try {
            assertFalse(store.trustCenterControl())
            assertFalse(store.shareSystemAudio())
            store.setTrustCenterControl(true)
            store.setShareSystemAudio(true)
            assertTrue(store.trustCenterControl())
            assertTrue(store.shareSystemAudio())
            store.setTrustCenterControl(false)
            assertFalse(store.trustCenterControl())
            assertTrue(store.shareSystemAudio())
        } finally {
            store.close()
            context.deleteDatabase(name)
        }
    }

    @Test fun capabilitiesAnnouncePeerPoolAndPeerMedia() {
        val caps = centerCapabilities(CodexSelection())
        assertEquals(4, caps.getInt("transferWindow"))
        assertEquals(1, caps.getInt("peerPool"))
        assertTrue(caps.getBoolean("peerMedia"))
    }

    @Test fun videoLayoutRequiresBothNewOrientationAndCurrentEpoch() {
        val before = VideoLayout(width = 720, height = 1280, epoch = 2L)
        assertTrue(before.matches(1080, 1920, 2L))
        assertFalse(before.matches(1080, 1920, 3L))
        assertFalse(before.matches(1920, 1080, 2L))
        assertFalse(before.matches(0, 0, 2L))
        assertTrue(VideoLayout(1280, 720, 3L).matches(1920, 1080, 3L))
    }

    @Test fun settingsSnapshotCarriesTrustAndAudioOnlyInNativeMode() {
        val snapshot = SettingsSnapshot(
            CenterConfig(CenterAddress.parse("https://center.example/"), "android-a", "Pixel", "t".repeat(43)),
            CenterStatus(CenterPhase.ONLINE),
            CodexStatus(checked = true),
            CodexSelection(),
            DevicePermissions(true, true, false, false, true, false, null, audioCapture = true),
            busy = false,
            trustCenterControl = true,
            shareSystemAudio = true,
        )
        val native = snapshot.wire(native = true)
        val parsed = SettingsSnapshot.parse(native)
        assertTrue(parsed.trustCenterControl)
        assertTrue(parsed.shareSystemAudio)
        assertTrue(parsed.permissions.audioCapture)

        val publicWire = snapshot.wire(native = false)
        assertFalse(publicWire.has("trustCenterControl"))
        assertFalse(publicWire.has("shareSystemAudio"))
        assertFalse(publicWire.getJSONObject("permissions").has("audioCapture"))
    }

    @Test fun trustCenterControlAutoGrantsHumanOnlyWhenUnlockedWatchingSharingAndNeverForAi() {
        val a11yController = buildA11y()
        val a11y = a11yController.get()
        val main = Handler(Looper.getMainLooper())
        val leases = ControlLeases({ 10_000L }, { 100_000L })
        val capture = ScreenCaptureManager(a11y, { _, _ -> }, { _, _ -> })
        val center = CenterConnection(main, { centerCapabilities(CodexSelection()) }, {}, { _, _ -> })
        val overlay = EmergencyOverlay(a11y) {}
        val driver = AndroidDriver(a11y, main, leases, capture, overlay, { false }, {})
        var trusted = true
        var sharing = true
        var canOffer = true
        val promptCount = AtomicInteger(0)

        try {
            val remote = RemoteSurface(
                main = main,
                center = center,
                hostId = { "android-1" },
                screen = { screenSurface("android-1", ScreenBounds(0, 0, 1080, 2400), true, null, "", stream = "video") },
                geometry = { 1L },
                sharing = { sharing },
                foreground = { false }, // MainActivity in background!
                canOffer = { canOffer },
                capture = capture,
                driver = driver,
                overlay = overlay,
                leases = leases,
                consentPrompt = { _, _ -> promptCount.incrementAndGet(); true },
                dismissConsent = {},
                frame = { _, _ -> error("unused") },
                trustCenterControl = { trusted },
                elapsed = { 10_000L },
                wallClock = { 100_000L },
            )
            remote.connected()
            remote.handle(
                CenterCall("surface_watch", null, "w1"),
                json("hostId" to "android-1", "surfaceId" to SCREEN_ID, "tier" to "direct"),
            ) { _, _ -> }

            fun grant(id: String, holder: String, workspace: String? = null): String? {
                val req = json(
                    "hostId" to "android-1",
                    "surfaceId" to SCREEN_ID,
                    "holder" to holder,
                    "ttlMs" to 60_000,
                    "lease" to json(
                        "leaseId" to id,
                        "holder" to holder,
                        "grantedAt" to 100_000L,
                        "expiresAt" to 160_000L,
                    ).apply { if (workspace != null) put("workspaceId", workspace) },
                ).apply { if (workspace != null) put("workspaceId", workspace) }
                var err: String? = "pending"
                remote.handle(CenterCall("surface_lease_grant", req, "g-$id"), req) { _, e -> err = e }
                return err
            }

            // 1. trusted=true, HUMAN, background, watching, sharing, unlocked -> auto-granted immediately!
            assertNull(grant("l-human-1", "human"))
            assertEquals(0, promptCount.get())
            assertNotNull(leases.current())
            assertEquals(LeaseHolder.HUMAN, leases.current()!!.permit.holder)

            // Revoke human lease
            remote.handle(
                CenterCall("surface_lease_revoke", null, "r1"),
                json("hostId" to "android-1", "surfaceId" to SCREEN_ID, "leaseId" to "l-human-1", "reason" to "done"),
            ) { _, _ -> }
            assertNull(leases.current())

            // 2. AI lease with trusted=true in background -> MUST be rejected (never auto-granted)!
            assertNotNull(grant("l-ai-1", "ai", "ws-1"))
            assertNull(leases.current())
            assertEquals(0, promptCount.get())

            // 3. HUMAN lease when sharing=false -> MUST be rejected!
            sharing = false
            assertNotNull(grant("l-human-2", "human"))
            assertNull(leases.current())
            sharing = true

            // 4. HUMAN lease when canOffer=false (locked/blocked) -> MUST be rejected!
            canOffer = false
            assertNotNull(grant("l-human-3", "human"))
            assertNull(leases.current())
            canOffer = true

            // 5. HUMAN lease when trusted=false and foreground=false -> MUST be rejected!
            trusted = false
            assertNotNull(grant("l-human-4", "human"))
            assertNull(leases.current())
        } finally {
            capture.close()
            center.close()
            a11yController.destroy()
        }
    }

    @Test fun dataChannelHumanInputEnforcesBindingsLeaseEpochRevokeAndDisconnect() {
        val a11yController = buildA11y()
        val a11y = a11yController.get()
        val main = Handler(Looper.getMainLooper())
        val leases = ControlLeases({ 10_000L }, { 100_000L })
        val capture = ScreenCaptureManager(a11y, { _, _ -> }, { _, _ -> })
        val online = AtomicBoolean(false)
        val serverEpoch = UUID.randomUUID().toString()
        val server = MockWebServer()
        server.enqueue(MockResponse().withWebSocketUpgrade(object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                webSocket.send(json("epoch" to serverEpoch, "received" to 0).toString())
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                val packet = JSONObject(text)
                if (packet.string("method") == "settings") {
                    webSocket.send(json("ack" to packet.getLong("seq")).toString())
                }
            }
        }))
        server.start(InetAddress.getByName("127.0.0.1"), 0)

        val center = CenterConnection(
            main,
            { centerCapabilities(CodexSelection()) },
            { if (it.phase == CenterPhase.ONLINE) online.set(true) },
            { _, _ -> },
        )
        val overlay = EmergencyOverlay(a11y) {}
        val dispatched = mutableListOf<ScreenAction>()
        val testDriver = object : AndroidDriver(a11y, main, leases, capture, overlay, { false }, {}) {
            override fun act(
                permit: LeasePermit,
                action: ScreenAction,
                allowed: () -> Boolean,
            ): CompletableFuture<Boolean> {
                val ok = leases.permits(permit) && allowed()
                if (ok) dispatched.add(action)
                return CompletableFuture.completedFuture(ok)
            }
        }
        val owner = PeerOwner(PeerOwner.Kind.BROWSER, "a".repeat(64))
        val linkId = UUID.randomUUID().toString()
        val channelId = UUID.randomUUID().toString()
        val boundPeer = PeerBinding(owner, linkId, channelId)
        val roguePeer = PeerBinding(PeerOwner(PeerOwner.Kind.BROWSER, "b".repeat(64)), linkId, channelId)
        val boundEvents = mutableListOf<List<PeerBinding>>()
        val peerReceipts = mutableListOf<Pair<PeerBinding, JSONObject>>()

        try {
            center.configure(
                CenterConfig(
                    CenterAddress.parse("http://127.0.0.1:${server.port}"),
                    "android-1",
                    "Phone",
                    "t".repeat(43),
                ),
            )
            val deadline = System.nanoTime() + 5_000_000_000L
            while (!online.get() && System.nanoTime() < deadline) {
                shadowOf(Looper.getMainLooper()).idle()
                Thread.sleep(10)
            }
            assertTrue("Center socket must be online", center.isLinkAlive)

            val remote = RemoteSurface(
                main = main,
                center = center,
                hostId = { "android-1" },
                screen = { screenSurface("android-1", ScreenBounds(0, 0, 1080, 2400), true, null, "") },
                geometry = { 3L },
                sharing = { true },
                foreground = { false },
                canOffer = { true },
                capture = capture,
                driver = testDriver,
                overlay = overlay,
                leases = leases,
                consentPrompt = { _, _ -> true },
                dismissConsent = {},
                frame = { _, _ -> error("unused") },
                trustCenterControl = { true },
                onPeersBound = { boundEvents.add(it) },
                onPeerReceipt = { binding, packet -> peerReceipts.add(binding to packet) },
                elapsed = { 10_000L },
                wallClock = { 100_000L },
            )
            remote.connected()
            val watchReq = json(
                "hostId" to "android-1",
                "surfaceId" to SCREEN_ID,
                "tier" to "direct",
                "peers" to JSONArray().put(json("owner" to owner.wire(), "link" to linkId, "channel" to channelId)),
            )
            remote.handle(CenterCall("surface_watch", watchReq, "w1"), watchReq) { _, _ -> }
            assertEquals(listOf(boundPeer), boundEvents.last())

            // Grant human lease via trusted Center.
            val grantReq = json(
                "hostId" to "android-1", "surfaceId" to SCREEN_ID, "holder" to "human", "ttlMs" to 60_000,
                "lease" to json("leaseId" to "lease-dc", "holder" to "human", "grantedAt" to 100_000L, "expiresAt" to 160_000L),
            )
            var grantErr: String? = "pending"
            remote.handle(CenterCall("surface_lease_grant", grantReq, "g1"), grantReq) { _, e -> grantErr = e }
            assertNull(grantErr)

            fun inputPacket(leaseId: String = "lease-dc", epoch: Int = 3) = json(
                "type" to "surface_human_input", "inputSeq" to 1, "hostId" to "android-1", "surfaceId" to SCREEN_ID,
                "leaseId" to leaseId, "geometryEpoch" to epoch,
                "input" to json("type" to "move", "x" to 100, "y" to 200),
            )

            // 1. Authorized bound peer with valid lease & epoch -> ACCEPTED and receipt sent back on peer!
            remote.handlePeerInput(boundPeer, inputPacket())
            shadowOf(Looper.getMainLooper()).idle()
            assertEquals(1, dispatched.size)
            assertEquals(1, peerReceipts.size)
            assertEquals(boundPeer, peerReceipts[0].first)
            assertEquals("surface_input_receipt", peerReceipts[0].second.getString("type"))
            assertEquals("applied", peerReceipts[0].second.getString("status"))
            assertEquals(1, peerReceipts[0].second.getInt("inputSeq"))

            // 2. Rogue/unbound peer -> REJECTED!
            remote.handlePeerInput(roguePeer, inputPacket())
            shadowOf(Looper.getMainLooper()).idle()
            assertEquals(1, dispatched.size)

            // 3. Wrong leaseId -> REJECTED!
            remote.handlePeerInput(boundPeer, inputPacket(leaseId = "wrong-lease"))
            shadowOf(Looper.getMainLooper()).idle()
            assertEquals(1, dispatched.size)

            // 4. Stale geometryEpoch -> REJECTED!
            remote.handlePeerInput(boundPeer, inputPacket(epoch = 2))
            shadowOf(Looper.getMainLooper()).idle()
            assertEquals(1, dispatched.size)

            // 5. After markDisconnected() -> REJECTED immediately!
            remote.markDisconnected()
            remote.handlePeerInput(boundPeer, inputPacket())
            shadowOf(Looper.getMainLooper()).idle()
            assertEquals(1, dispatched.size)

            // 6. Unwatch clears peerBindings and revokes lease.
            remote.handle(
                CenterCall("surface_unwatch", null, "uw1"),
                json("hostId" to "android-1", "surfaceId" to SCREEN_ID),
            ) { _, _ -> }
            assertTrue(boundEvents.last().isEmpty())
            assertNull(leases.current())
        } finally {
            capture.close()
            center.close()
            server.shutdown()
            a11yController.destroy()
        }
    }

    @Test fun nodeServiceClosesPeersAndReleasesProjectionOnUnwatchAndEmergency() {
        val factory = StubPeerFactory()
        val controller = ServiceController.of(
            AndroidNodeService(createPeerFactory = { _, _ -> factory }),
            null,
        ).create()
        val node = controller.get()
        val keepAlive: KeepAliveController = ReflectionHelpers.getField(node, "keepAlive")
        val capture: ScreenCaptureManager = ReflectionHelpers.getField(node, "capture")
        val peerPool: AndroidPeerPool = ReflectionHelpers.getField(node, "peerPool")
        val looper = shadowOf(Looper.getMainLooper())
        val hostId: String = ReflectionHelpers.getField(node, "hostId")

        try {
            node.onStartCommand(Intent(node, AndroidNodeService::class.java).setAction(NodeIpc.START), 0, 1)
            looper.idle()

            // Stream mode defaults to "video" (audio off and ungranted).
            val streamMode: String = ReflectionHelpers.callInstanceMethod(node, "currentStreamMode")
            assertEquals("video", streamMode)

            // surface_peer_pool offer with media="av" succeeds BEFORE MediaProjection is granted!
            val owner = PeerOwner(PeerOwner.Kind.BROWSER, "c".repeat(64))
            val linkId = UUID.randomUUID().toString()
            val offerReq = json(
                "owner" to owner.wire(),
                "command" to json(
                    "op" to "offer",
                    "link" to linkId,
                    "route" to "direct",
                    "servers" to JSONArray(),
                    "media" to "av",
                    "surfaceId" to SCREEN_ID,
                ),
            )
            var offerReply: JSONObject? = null
            val replyFn = CenterResponder { value, error, code ->
                assertNull(error)
                assertNull(code)
                offerReply = value as? JSONObject
            }
            ReflectionHelpers.callInstanceMethod<Unit>(
                node,
                "centerCall",
                ReflectionHelpers.ClassParameter.from(CenterCall::class.java, CenterCall("surface_peer_pool", offerReq, "rpc-1")),
                ReflectionHelpers.ClassParameter.from(CenterResponder::class.java, replyFn),
            )
            looper.idle()
            assertEquals("description", offerReply?.getString("op"))
            assertTrue(factory.connections.single().hasVideoTrack)
            assertFalse(factory.connections.single().hasAudioTrack)
            assertFalse(peerPool.hasActiveMediaPeers())
            peerPool.bindSurfacePeers(listOf(PeerBinding(owner, linkId, UUID.randomUUID().toString())))
            looper.idle()
            assertTrue(peerPool.hasActiveMediaPeers())

            // Simulate active projection.
            val gen = capture.generation()
            ReflectionHelpers.callInstanceMethod<Unit>(
                node,
                "captureState",
                ReflectionHelpers.ClassParameter.from(Long::class.javaObjectType, gen),
            )
            assertEquals(
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC or ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION,
                ReflectionHelpers.getField<Int>(keepAlive, "foregroundTypes"),
            )

            // Drop last WebRTC peer -> MediaProjection MUST stop & FGS drop to DATA_SYNC!
            peerPool.handleCommand(owner, json("op" to "drop", "link" to linkId)).get()
            looper.idle()
            assertTrue(factory.connections.single().closed)
            assertFalse(peerPool.hasActiveMediaPeers())
            assertNull(ReflectionHelpers.getField<Long?>(node, "authorizedProjection"))
            assertEquals(
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC,
                ReflectionHelpers.getField<Int>(keepAlive, "foregroundTypes"),
            )

            // New offer + EMERGENCY_STOP -> peer closed & projection released immediately!
            val linkId2 = UUID.randomUUID().toString()
            peerPool.handleCommand(owner, json(
                "op" to "offer", "link" to linkId2, "route" to "direct", "servers" to JSONArray(),
                "media" to "video", "surfaceId" to SCREEN_ID,
            )).get()
            assertFalse(peerPool.hasActiveMediaPeers())
            peerPool.bindSurfacePeers(listOf(PeerBinding(owner, linkId2, UUID.randomUUID().toString())))
            looper.idle()
            assertTrue(peerPool.hasActiveMediaPeers())
            val gen2 = capture.generation()
            ReflectionHelpers.callInstanceMethod<Unit>(
                node,
                "captureState",
                ReflectionHelpers.ClassParameter.from(Long::class.javaObjectType, gen2),
            )
            node.onStartCommand(Intent(node, AndroidNodeService::class.java).setAction(NodeIpc.EMERGENCY_STOP), 0, 2)
            looper.idle()
            assertTrue(factory.connections.last().closed)
            assertFalse(peerPool.hasActiveMediaPeers())
            assertNull(ReflectionHelpers.getField<Long?>(node, "authorizedProjection"))
            assertEquals(
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC,
                ReflectionHelpers.getField<Int>(keepAlive, "foregroundTypes"),
            )
            assertEquals(hostId, ReflectionHelpers.getField<String>(node, "hostId"))
        } finally {
            controller.destroy()
        }
    }

    @Test fun nodeServiceDispatchesTransferAndPeerPoolRpcs() {
        val factory = StubPeerFactory()
        val controller = ServiceController.of(
            AndroidNodeService(createPeerFactory = { _, _ -> factory }),
            null,
        ).create()
        val node = controller.get()
        val looper = shadowOf(Looper.getMainLooper())
        val workspaces: fogsong.yoke.runtime.AndroidWorkspaces = ReflectionHelpers.getField(node, "workspaces")
        val cwd = workspaces.cwd("~/").absolutePath
        val inboxDir = ".yoke/inbox/${UUID.randomUUID()}"

        fun callRpc(method: String, payload: JSONObject): Pair<Any?, String?> {
            var done = false
            var value: Any? = null
            var err: String? = null
            val replyFn = CenterResponder { v, e, _ ->
                value = v
                err = e
                done = true
            }
            ReflectionHelpers.callInstanceMethod<Unit>(
                node,
                "centerCall",
                ReflectionHelpers.ClassParameter.from(CenterCall::class.java, CenterCall(method, payload, UUID.randomUUID().toString())),
                ReflectionHelpers.ClassParameter.from(CenterResponder::class.java, replyFn),
            )
            val deadline = System.nanoTime() + 5_000_000_000L
            while (!done && System.nanoTime() < deadline) {
                looper.idle()
                Thread.sleep(10)
            }
            assertTrue("RPC $method timed out", done)
            return value to err
        }

        try {
            val (createdObj, createErr) = callRpc(
                "transfer",
                json(
                    "cwd" to cwd,
                    "request" to json("op" to "create", "dir" to inboxDir, "name" to "pack.zip", "size" to 5),
                ),
            )
            assertNull(createErr)
            val created = createdObj as JSONObject
            assertEquals("create", created.getString("op"))
            assertTrue(created.getBoolean("rtc"))
            val transferId = created.getString("id")

            val (writtenObj, writeErr) = callRpc(
                "transfer",
                json(
                    "cwd" to cwd,
                    "request" to json(
                        "op" to "write",
                        "id" to transferId,
                        "offset" to 0,
                        "data" to java.util.Base64.getEncoder().encodeToString("hello".toByteArray()),
                    ),
                ),
            )
            assertNull(writeErr)
            assertEquals(5, (writtenObj as JSONObject).getInt("offset"))

            val (commitObj, commitErr) = callRpc(
                "transfer",
                json(
                    "cwd" to cwd,
                    "request" to json("op" to "commit", "id" to transferId),
                ),
            )
            assertNull(commitErr)
            val committed = commitObj as JSONObject
            assertEquals("$inboxDir/pack.zip", committed.getString("path"))
            assertEquals(5, committed.getInt("size"))
            assertEquals("hello", java.io.File(cwd, "$inboxDir/pack.zip").readText())

            // peer_pool offer negotiates cleanly through AndroidNodeService too.
            val (poolObj, poolErr) = callRpc(
                "peer_pool",
                json(
                    "owner" to PeerOwner(PeerOwner.Kind.DEVICE, "e".repeat(64)).wire(),
                    "command" to json(
                        "op" to "offer",
                        "link" to UUID.randomUUID().toString(),
                        "route" to "direct",
                        "servers" to JSONArray(),
                    ),
                ),
            )
            assertNull(poolErr)
            assertEquals("description", (poolObj as JSONObject).getString("op"))
        } finally {
            controller.destroy()
        }
    }
}
