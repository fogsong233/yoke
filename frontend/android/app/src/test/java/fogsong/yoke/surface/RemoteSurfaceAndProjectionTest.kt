package fogsong.yoke.surface

import fogsong.yoke.AndroidNodeService
import fogsong.yoke.ArteamAccessibilityService
import fogsong.yoke.MainActivity
import fogsong.yoke.PagePipeMonitor
import fogsong.yoke.control.AndroidDriver
import fogsong.yoke.control.ControlLeases
import fogsong.yoke.control.EmergencyOverlay
import fogsong.yoke.control.PROMPT_TIMEOUT_MS
import fogsong.yoke.core.CenterCall
import fogsong.yoke.core.CenterConnection
import fogsong.yoke.core.KeepAliveController
import fogsong.yoke.core.NodeIpc
import fogsong.yoke.core.centerCapabilities
import fogsong.yoke.core.json
import fogsong.yoke.core.string
import fogsong.yoke.projectionDenied
import fogsong.yoke.runtime.CodexSelection

import android.accessibilityservice.AccessibilityService
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Handler
import android.os.Looper
import android.os.Message
import android.os.Messenger
import android.os.ParcelFileDescriptor
import android.view.accessibility.AccessibilityNodeInfo
import java.io.FileDescriptor
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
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
@Config(sdk = [34], manifest = Config.NONE, shadows = [RemoteSurfaceAndProjectionTest.A11yShadow::class])
@Suppress("DEPRECATION")
class RemoteSurfaceAndProjectionTest {
    @Implements(AccessibilityService::class)
    class A11yShadow : ShadowAccessibilityService() {
        var root: AccessibilityNodeInfo? = null

        @Implementation fun getRootInActiveWindow(): AccessibilityNodeInfo? =
            root?.let(AccessibilityNodeInfo::obtain)
    }

    private class TestPipeMonitor : PagePipeMonitor {
        @Volatile var writerOpen = true
        var onClosed: (() -> Unit)? = null
            private set

        override fun isOpen(descriptor: FileDescriptor) = writerOpen
        override fun watch(descriptor: FileDescriptor, onClosed: () -> Unit) { this.onClosed = onClosed }
        override fun unwatch(descriptor: FileDescriptor) { onClosed = null }
    }

    @Test fun leaseNotificationDelayExceedingTtlIsRejectedAndNeverExtended() {
        val context = RuntimeEnvironment.getApplication()
        val main = Handler(Looper.getMainLooper())
        var elapsedMs = 1_000L
        var wallMs = 50_000L
        val leases = ControlLeases({ elapsedMs }, { wallMs })
        val capture = ScreenCaptureManager(context, { _, _ -> }, { _, _ -> })
        val center = CenterConnection(main, { centerCapabilities(CodexSelection()) }, {}, { _, _ -> })
        val overlay = EmergencyOverlay(context) {}
        val driver = AndroidDriver(context, main, leases, capture, overlay, { false }, {})
        val dismissed = AtomicBoolean(false)
        val promptToken = AtomicReference<String>()
        var replyError: String? = null

        try {
            val remote = RemoteSurface(
                main = main,
                center = center,
                hostId = { "android-1" },
                screen = { screenSurface("android-1", ScreenBounds(0, 0, 1080, 2400), true, null, "") },
                geometry = { 1L },
                sharing = { true },
                foreground = { true },
                canOffer = { true },
                capture = capture,
                driver = driver,
                overlay = overlay,
                leases = leases,
                consentPrompt = { token, _ ->
                    promptToken.set(token)
                    // Simulate 350ms delay while displaying the consent notification for a 200ms lease.
                    elapsedMs += 350L
                    wallMs += 350L
                    true
                },
                dismissConsent = { dismissed.set(true) },
                frame = { _, _ -> error("unused") },
                elapsed = { elapsedMs },
                wallClock = { wallMs },
            )
            remote.connected()
            remote.handle(
                CenterCall("surface_watch", null, "watch-1"),
                json("hostId" to "android-1", "surfaceId" to SCREEN_ID, "tier" to "direct"),
            ) { _, _ -> }

            // 200ms lease delayed 350ms before notification returns -> MUST be rejected immediately!
            val expiredRequest = json(
                "hostId" to "android-1",
                "surfaceId" to SCREEN_ID,
                "holder" to "human",
                "ttlMs" to 200,
                "lease" to json(
                    "leaseId" to "lease-expired",
                    "holder" to "human",
                    "grantedAt" to wallMs,
                    "expiresAt" to wallMs + 200,
                ),
            )
            remote.handle(CenterCall("surface_lease_grant", expiredRequest, "req-1"), expiredRequest) { _, err ->
                replyError = err
            }

            assertNotNull("200ms lease after 350ms notification delay must be rejected", replyError)
            assertTrue("Consent notification must be dismissed when expired during display", dismissed.get())
            assertFalse("Expired offer must not remain pending", remote.waitingForConsent)
            assertNull("No lease may be granted", leases.current())

            // Even if a stale confirm arrives for that token, it must be ignored.
            remote.confirm(promptToken.get(), true)
            assertNull(leases.current())
        } finally {
            capture.close()
            center.close()
        }
    }

    @Test fun confirmedRemoteLeaseDeductsWaitTimeAndRejectsStaleInput() {
        val a11yController = Robolectric.buildService(ArteamAccessibilityService::class.java).create()
        val a11y = a11yController.get()
        ReflectionHelpers.callInstanceMethod<Unit>(a11y, "onServiceConnected")
        Shadow.extract<A11yShadow>(a11y).root = AccessibilityNodeInfo.obtain().apply { packageName = "com.example.app" }

        val main = Handler(Looper.getMainLooper())
        var elapsedMs = 2_000L
        var wallMs = 80_000L
        val leases = ControlLeases({ elapsedMs }, { wallMs })
        val capture = ScreenCaptureManager(a11y, { _, _ -> }, { _, _ -> })
        val center = CenterConnection(main, { centerCapabilities(CodexSelection()) }, {}, { _, _ -> })
        val overlay = EmergencyOverlay(a11y) {}
        val driver = AndroidDriver(a11y, main, leases, capture, overlay, { false }, {})
        val promptToken = AtomicReference<String>()

        try {
            val remote = RemoteSurface(
                main = main,
                center = center,
                hostId = { "android-1" },
                screen = { screenSurface("android-1", ScreenBounds(0, 0, 1080, 2400), true, null, "") },
                geometry = { 1L },
                sharing = { true },
                foreground = { true },
                canOffer = { true },
                capture = capture,
                driver = driver,
                overlay = overlay,
                leases = leases,
                consentPrompt = { token, _ ->
                    promptToken.set(token)
                    elapsedMs += 120L
                    wallMs += 120L
                    true
                },
                dismissConsent = {},
                frame = { _, _ -> error("unused") },
                elapsed = { elapsedMs },
                wallClock = { wallMs },
            )
            remote.connected()
            remote.handle(
                CenterCall("surface_watch", null, "w1"),
                json("hostId" to "android-1", "surfaceId" to SCREEN_ID, "tier" to "direct"),
            ) { _, _ -> }

            val request = json(
                "hostId" to "android-1",
                "surfaceId" to SCREEN_ID,
                "holder" to "human",
                "ttlMs" to 200,
                "lease" to json(
                    "leaseId" to "lease-short",
                    "holder" to "human",
                    "grantedAt" to wallMs,
                    "expiresAt" to wallMs + 200,
                ),
            )
            var grantError: String? = "pending"
            remote.handle(CenterCall("surface_lease_grant", request, "g1"), request) { _, err -> grantError = err }
            assertTrue(remote.waitingForConsent)

            // User confirms 30ms later -> total elapsed is 150ms, remaining TTL must be exactly 50ms.
            elapsedMs += 30L
            wallMs += 30L
            remote.confirm(promptToken.get(), true)
            assertNull(grantError)
            val granted = requireNotNull(leases.current())
            assertEquals("Remaining TTL must deduct pre-display + user wait time", 50L, requireNotNull(granted.deadline) - elapsedMs)

            val input = json(
                "hostId" to "android-1", "surfaceId" to SCREEN_ID, "leaseId" to "lease-short",
                "input" to json("type" to "tap", "x" to 10, "y" to 20),
            )
            for ((index, epoch) in listOf(0, 2).withIndex()) {
                input.put("geometryEpoch", epoch).put("inputSeq", index + 1)
                var error: String? = null
                remote.handle(CenterCall("surface_human_input", input, "input"), input) { _, reason -> error = reason }
                assertEquals("Surface geometry changed", error)
            }
            for (epoch in listOf(1.5, "1", JSONObject.NULL)) {
                input.put("geometryEpoch", epoch)
                val rejection = assertThrows(IllegalArgumentException::class.java) {
                    remote.handle(CenterCall("surface_human_input", input, "input"), input) { _, _ -> fail() }
                }
                assertEquals("Surface geometry changed", rejection.message)
            }
            assertEquals(granted, leases.current())
        } finally {
            capture.close()
            center.close()
            a11yController.destroy()
        }
    }

    @Test fun switchingCenterNeverLeaksNewHostIdToReconnectingOldPage() {
        val monitor = TestPipeMonitor()
        val controller = ServiceController.of(AndroidNodeService(monitor), null).create()
        val node = controller.get()
        val endpoint = Messenger(node.onBind(Intent(node, AndroidNodeService::class.java)))
        val receivedPackets = mutableListOf<JSONObject>()
        val receivedReady = mutableListOf<String>()
        val receivedDisconnects = mutableListOf<String>()
        val reply = Messenger(Handler(Looper.getMainLooper()) { msg ->
            when (msg.what) {
                NodeIpc.PACKET -> receivedPackets.add(JSONObject(requireNotNull(msg.data.getString("text"))))
                NodeIpc.READY -> msg.data.getString("hostId")?.let(receivedReady::add)
                NodeIpc.DISCONNECT -> msg.data.getString("page")?.let(receivedDisconnects::add)
            }
            true
        })
        val (read1, write1) = ParcelFileDescriptor.createPipe()
        val (read2, write2) = ParcelFileDescriptor.createPipe()
        try {
            // Configure Center A (hostId = android-A)
            endpoint.send(Message.obtain(null, NodeIpc.SETTINGS_SAVE_CENTER).apply {
                replyTo = reply
                data.putString("text", json(
                    "url" to "https://center-a.example/",
                    "id" to "android-A",
                    "name" to "Phone",
                    "token" to "a".repeat(43),
                ).toString())
            })
            shadowOf(Looper.getMainLooper()).idle()

            // Connect old page belonging to Center A
            endpoint.send(Message.obtain(null, NodeIpc.CONNECT).apply {
                replyTo = reply
                data.putString("page", "page-a-1")
                data.putBoolean("visible", true)
                data.putParcelable(NodeIpc.LIFETIME, read1)
                data.putString("hostId", "android-A")
                data.putString("origin", "https://center-a.example")
            })
            shadowOf(Looper.getMainLooper()).idle()
            assertEquals("android-A", receivedPackets.last().getJSONObject("surface").getString("hostId"))

            // Switch Center to Center B (hostId = android-B)
            receivedPackets.clear()
            receivedReady.clear()
            receivedDisconnects.clear()
            endpoint.send(Message.obtain(null, NodeIpc.SETTINGS_SAVE_CENTER).apply {
                replyTo = reply
                data.putString("text", json(
                    "url" to "https://center-b.example/",
                    "id" to "android-B",
                    "name" to "Phone",
                    "token" to "b".repeat(43),
                ).toString())
            })
            shadowOf(Looper.getMainLooper()).idle()
            assertTrue("Old page must be notified of disconnect", "page-a-1" in receivedDisconnects)

            // Before old page processes new DESCRIBE/READY, it tries to reconnect with old Center A identity.
            receivedPackets.clear()
            receivedDisconnects.clear()
            endpoint.send(Message.obtain(null, NodeIpc.CONNECT).apply {
                replyTo = reply
                data.putString("page", "page-a-2")
                data.putBoolean("visible", true)
                data.putParcelable(NodeIpc.LIFETIME, read2)
                data.putString("hostId", "android-A")
                data.putString("origin", "https://center-a.example")
            })
            shadowOf(Looper.getMainLooper()).idle()

            assertTrue("Stale page reconnect must never receive surface_state with new hostId", receivedPackets.isEmpty())
            assertTrue("Stale page must be immediately disconnected", "page-a-2" in receivedDisconnects)
            assertTrue("Service must send fresh READY so MainActivity switches Center", "android-B" in receivedReady)
        } finally {
            controller.destroy()
            runCatching { read1.close() }
            runCatching { write1.close() }
            runCatching { read2.close() }
            runCatching { write2.close() }
        }
    }

    @Test fun mediaProjectionIsNeverHeldAtStartupAndReleasesImmediatelyOnUnwatchAndEmergency() {
        val monitor = TestPipeMonitor()
        val controller = ServiceController.of(AndroidNodeService(monitor), null).create()
        val node = controller.get()
        val endpoint = Messenger(node.onBind(Intent(node, AndroidNodeService::class.java)))
        val reply = Messenger(Handler(Looper.getMainLooper()) { true })
        val (readEnd, writeEnd) = ParcelFileDescriptor.createPipe()
        try {
            // Start foreground normally -> MUST NOT hold MediaProjection or MEDIA_PROJECTION FGS type.
            node.onStartCommand(Intent(node, AndroidNodeService::class.java).setAction(NodeIpc.START), 0, 1)
            val keepAlive: KeepAliveController = ReflectionHelpers.getField(node, "keepAlive")
            val initialTypes: Int = ReflectionHelpers.getField(keepAlive, "foregroundTypes")
            assertEquals(ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC, initialTypes)
            assertNull(ReflectionHelpers.getField<Long?>(node, "authorizedProjection"))

            // Late PROJECTION intent when nobody is watching must be ignored and keep FGS DATA_SYNC only.
            node.onStartCommand(
                Intent(node, AndroidNodeService::class.java)
                    .setAction(NodeIpc.PROJECTION)
                    .putExtra("projection", Intent("fake-projection")),
                0,
                2,
            )
            assertEquals(
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC,
                ReflectionHelpers.getField<Int>(keepAlive, "foregroundTypes"),
            )

            // Connect a visible client and start watching -> simulate active projection.
            endpoint.send(Message.obtain(null, NodeIpc.CONNECT).apply {
                replyTo = reply
                data.putString("page", "viewer-1")
                data.putBoolean("visible", true)
                data.putParcelable(NodeIpc.LIFETIME, readEnd)
            })
            shadowOf(Looper.getMainLooper()).idle()
            val hostId: String = ReflectionHelpers.getField(node, "hostId")
            endpoint.send(Message.obtain(null, NodeIpc.PACKET).apply {
                replyTo = reply
                data.putString("page", "viewer-1")
                data.putString("text", json(
                    "type" to "surface_watch",
                    "hostId" to hostId,
                    "surfaceId" to SCREEN_ID,
                    "tier" to "direct",
                ).toString())
            })
            shadowOf(Looper.getMainLooper()).idle()

            // Simulate active projection generation.
            val capture: ScreenCaptureManager = ReflectionHelpers.getField(node, "capture")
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

            // Unwatch -> projection MUST stop immediately and drop MEDIA_PROJECTION FGS type!
            endpoint.send(Message.obtain(null, NodeIpc.PACKET).apply {
                replyTo = reply
                data.putString("page", "viewer-1")
                data.putString("text", json(
                    "type" to "surface_unwatch",
                    "hostId" to hostId,
                    "surfaceId" to SCREEN_ID,
                ).toString())
            })
            shadowOf(Looper.getMainLooper()).idle()

            assertNull("authorizedProjection must be cleared immediately on unwatch", ReflectionHelpers.getField<Long?>(node, "authorizedProjection"))
            assertEquals(
                "Foreground type must drop MEDIA_PROJECTION immediately on unwatch",
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC,
                ReflectionHelpers.getField<Int>(keepAlive, "foregroundTypes"),
            )

            // Re-enable watch + projection, then trigger EMERGENCY_STOP -> MUST immediately release projection!
            endpoint.send(Message.obtain(null, NodeIpc.PACKET).apply {
                replyTo = reply
                data.putString("page", "viewer-1")
                data.putString("text", json(
                    "type" to "surface_watch",
                    "hostId" to hostId,
                    "surfaceId" to SCREEN_ID,
                    "tier" to "direct",
                ).toString())
            })
            shadowOf(Looper.getMainLooper()).idle()
            val gen2 = capture.generation()
            ReflectionHelpers.callInstanceMethod<Unit>(
                node,
                "captureState",
                ReflectionHelpers.ClassParameter.from(Long::class.javaObjectType, gen2),
            )
            node.onStartCommand(Intent(node, AndroidNodeService::class.java).setAction(NodeIpc.EMERGENCY_STOP), 0, 3)
            shadowOf(Looper.getMainLooper()).idle()

            assertNull("EMERGENCY_STOP must immediately release projection", ReflectionHelpers.getField<Long?>(node, "authorizedProjection"))
            assertEquals(
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC,
                ReflectionHelpers.getField<Int>(keepAlive, "foregroundTypes"),
            )
        } finally {
            controller.destroy()
            runCatching { readEnd.close() }
            runCatching { writeEnd.close() }
        }
    }

    @Test fun localProjectionDenialAndExpiryPublishIdleAndRejectPreviousResults() {
        val controller = ServiceController.of(AndroidNodeService(TestPipeMonitor()), null).create()
        val node = controller.get()
        val endpoint = Messenger(node.onBind(Intent(node, AndroidNodeService::class.java)))
        val tokens = mutableListOf<String>()
        val states = mutableListOf<String>()
        val errors = mutableListOf<JSONObject>()
        val reply = Messenger(Handler(Looper.getMainLooper()) { message ->
            when (message.what) {
                NodeIpc.REQUEST_PROJECTION -> tokens += requireNotNull(message.data.getString("token"))
                NodeIpc.PACKET -> {
                    val packet = JSONObject(requireNotNull(message.data.getString("text")))
                    when (packet.string("type")) {
                        "surface_state" -> states += packet.getJSONObject("surface").getString("projection")
                        "surface_error" -> errors += packet
                    }
                }
            }
            true
        })
        val (read, write) = ParcelFileDescriptor.createPipe()
        val looper = shadowOf(Looper.getMainLooper())
        val hostId: String = ReflectionHelpers.getField(node, "hostId")
        fun packet(type: String) {
            endpoint.send(Message.obtain(null, NodeIpc.PACKET).apply {
                replyTo = reply
                data.putString("page", "reviewer")
                data.putString("text", json("type" to type, "hostId" to hostId,
                    "surfaceId" to SCREEN_ID, "tier" to "direct", "holder" to "human", "ttlMs" to 60_000).toString())
            })
            looper.idle()
        }
        try {
            node.onStartCommand(Intent(node, AndroidNodeService::class.java).setAction(NodeIpc.START), 0, 1)
            endpoint.send(Message.obtain(null, NodeIpc.CONNECT).apply {
                replyTo = reply
                data.putString("page", "reviewer")
                data.putBoolean("visible", true)
                data.putParcelable(NodeIpc.LIFETIME, read)
            })
            looper.idle()
            assertEquals("idle", states.last())
            packet("surface_watch")
            packet("surface_watch")
            val first = tokens.single()
            assertEquals("requesting", states.last())
            packet("surface_unwatch")
            assertEquals("idle", states.last())
            packet("surface_watch")
            val second = tokens.last()
            assertNotEquals(first, second)
            node.onStartCommand(projectionDenied(node, first), 0, 2)
            node.onStartCommand(Intent(node, AndroidNodeService::class.java)
                .setAction(NodeIpc.PROJECTION).putExtra("token", first).putExtra("projection", Intent("stale")), 0, 3)
            looper.idle()
            assertEquals("requesting", states.last())
            assertFalse(ReflectionHelpers.getField<Boolean>(node, "authorizingProjection"))
            assertNull(ReflectionHelpers.getField<Long?>(node, "authorizedProjection"))
            node.onStartCommand(projectionDenied(node, second), 0, 4)
            looper.idle()
            assertEquals("idle", states.last())
            packet("surface_watch")
            looper.idleFor(PROMPT_TIMEOUT_MS, java.util.concurrent.TimeUnit.MILLISECONDS)
            assertEquals("idle", states.last())
            packet("surface_lease_grant")
            val error = errors.single()
            assertEquals("surface_lease_grant", error.string("operation"))
            assertEquals(hostId, error.string("hostId"))
            assertEquals(SCREEN_ID, error.string("surfaceId"))
            assertFalse(error.has("error"))
        } finally {
            controller.destroy()
            runCatching { read.close() }
            write.close()
        }
    }

    @Test fun asyncProjectionAuthorizationRaceReleasesImmediatelyWhenLastWatcherLeaves() {
        val monitor = TestPipeMonitor()
        val controller = ServiceController.of(AndroidNodeService(monitor), null).create()
        val node = controller.get()
        val endpoint = Messenger(node.onBind(Intent(node, AndroidNodeService::class.java)))
        val reply = Messenger(Handler(Looper.getMainLooper()) { true })
        val (readEnd, writeEnd) = ParcelFileDescriptor.createPipe()
        try {
            node.onStartCommand(Intent(node, AndroidNodeService::class.java).setAction(NodeIpc.START), 0, 1)
            val keepAlive: KeepAliveController = ReflectionHelpers.getField(node, "keepAlive")
            val capture: ScreenCaptureManager = ReflectionHelpers.getField(node, "capture")

            // Connect visible viewer and start watching.
            endpoint.send(Message.obtain(null, NodeIpc.CONNECT).apply {
                replyTo = reply
                data.putString("page", "race-viewer")
                data.putBoolean("visible", true)
                data.putParcelable(NodeIpc.LIFETIME, readEnd)
            })
            shadowOf(Looper.getMainLooper()).idle()
            val hostId: String = ReflectionHelpers.getField(node, "hostId")
            endpoint.send(Message.obtain(null, NodeIpc.PACKET).apply {
                replyTo = reply
                data.putString("page", "race-viewer")
                data.putString("text", json(
                    "type" to "surface_watch",
                    "hostId" to hostId,
                    "surfaceId" to SCREEN_ID,
                    "tier" to "direct",
                ).toString())
            })
            shadowOf(Looper.getMainLooper()).idle()

            // Case 1: Projection is mid-async-authorization (authorizingProjection=true, authorizedProjection=null,
            // FGS already elevated to MEDIA_PROJECTION) when the last watcher unwatches.
            val genBeforeUnwatch = capture.generation()
            ReflectionHelpers.setField(node, "authorizingProjection", true)
            keepAlive.foreground(capturing = true)
            assertEquals(
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC or ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION,
                ReflectionHelpers.getField<Int>(keepAlive, "foregroundTypes"),
            )

            endpoint.send(Message.obtain(null, NodeIpc.PACKET).apply {
                replyTo = reply
                data.putString("page", "race-viewer")
                data.putString("text", json(
                    "type" to "surface_unwatch",
                    "hostId" to hostId,
                    "surfaceId" to SCREEN_ID,
                ).toString())
            })
            shadowOf(Looper.getMainLooper()).idle()

            assertFalse("authorizingProjection must be cleared on unwatch", ReflectionHelpers.getField(node, "authorizingProjection"))
            assertNotEquals("capture.stop() must bump generation to cancel in-flight authorize()", genBeforeUnwatch, capture.generation())
            assertEquals(
                "FGS must immediately drop MEDIA_PROJECTION when last watcher leaves during async authorize",
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC,
                ReflectionHelpers.getField<Int>(keepAlive, "foregroundTypes"),
            )

            // Case 2: Stale/late captureState(generation) arrives on main when hasCaptureDemand() is false.
            val staleGen = capture.generation()
            keepAlive.foreground(capturing = true)
            ReflectionHelpers.callInstanceMethod<Unit>(
                node,
                "captureState",
                ReflectionHelpers.ClassParameter.from(Long::class.javaObjectType, staleGen),
            )

            assertNull("captureState must reject and stop projection when demand is gone", ReflectionHelpers.getField<Long?>(node, "authorizedProjection"))
            assertFalse("Stale generation must be invalidated by stopCapture()", capture.isCurrent(staleGen))
            assertEquals(
                "FGS must stay DATA_SYNC only after idle captureState callback",
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC,
                ReflectionHelpers.getField<Int>(keepAlive, "foregroundTypes"),
            )
        } finally {
            controller.destroy()
            runCatching { readEnd.close() }
            runCatching { writeEnd.close() }
        }
    }
}
