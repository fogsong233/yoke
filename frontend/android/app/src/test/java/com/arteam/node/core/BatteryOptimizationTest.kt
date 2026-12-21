package com.arteam.node.core

import com.arteam.node.AndroidNodeService
import com.arteam.node.ArteamAccessibilityService
import com.arteam.node.control.AiControlCall
import com.arteam.node.control.AiControlCoordinator
import com.arteam.node.control.AiControlScope
import com.arteam.node.control.AiControlSession
import com.arteam.node.control.AiControlTurn
import com.arteam.node.control.ComputerUse
import com.arteam.node.control.ControlLeases
import com.arteam.node.control.LocalMcpServer
import com.arteam.node.control.PendingAiConsent
import com.arteam.node.control.TestAiOverlay
import com.arteam.node.runtime.CodexRuntime
import com.arteam.node.runtime.CodexSelection
import com.arteam.node.runtime.LocalProxy
import com.arteam.node.runtime.NodeSessions
import com.arteam.node.runtime.RuntimePaths
import com.arteam.node.runtime.WORKER_IDLE_SECONDS
import com.arteam.node.runtime.idleThreadPool
import com.arteam.node.surface.AndroidSnapshotOptions
import com.arteam.node.surface.ScreenAction
import com.arteam.node.surface.ScreenCaptureManager
import com.arteam.node.surface.SurfaceTier

import android.accessibilityservice.AccessibilityServiceInfo
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.os.Message
import android.os.Messenger
import android.os.PowerManager
import android.view.accessibility.AccessibilityEvent
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ServiceController
import org.robolectric.annotation.Config
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.util.ReflectionHelpers

@Implements(android.os.Environment::class)
class TestEnvironmentShadow : org.robolectric.shadows.ShadowEnvironment() {
    companion object {
        @JvmStatic @Implementation fun isExternalStorageManager(): Boolean = false
        @JvmStatic @Implementation fun isExternalStorageManager(path: File): Boolean = false
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], manifest = Config.NONE)
class BatteryOptimizationTest {
    @Test fun idleThreadPoolAllowsCoreThreadsToExpireAfterThirtySeconds() {
        val pool = idleThreadPool(2)
        try {
            assertEquals(WORKER_IDLE_SECONDS, pool.getKeepAliveTime(TimeUnit.SECONDS))
            assertTrue(pool.allowsCoreThreadTimeOut())
            assertEquals(2, pool.corePoolSize)
            assertEquals(2, pool.maximumPoolSize)
        } finally {
            pool.shutdownNow()
        }
    }

    @Test fun keepAliveControllerAcquiresWakeLockOnlyDuringActiveTaskAndDedupesNotifications() {
        val controller = ServiceController.of(AndroidNodeService(), null).create()
        val service = controller.get()
        val manager = service.getSystemService(NotificationManager::class.java)
        val shadowManager = shadowOf(manager)
        try {
            KeepAliveController(service).use { keepAlive ->
                assertNull("No WakeLock may be allocated while idle", ReflectionHelpers.getField<Any?>(keepAlive, "wake"))
                keepAlive.foreground(capturing = false)
                val afterForeground = shadowManager.allNotifications.size
                assertEquals(1, afterForeground)

                // Duplicate connection phase must not re-post notification.
                keepAlive.connection(CenterPhase.UNCONFIGURED)
                assertEquals(1, shadowManager.allNotifications.size)

                // Active task lazily acquires a WakeLock.
                keepAlive.task(true, "运行中")
                val wake = requireNotNull(ReflectionHelpers.getField<PowerManager.WakeLock?>(keepAlive, "wake"))
                assertTrue(wake.isHeld)

                // Duplicate task call is ignored.
                keepAlive.task(true, "运行中")
                assertSame(wake, ReflectionHelpers.getField<PowerManager.WakeLock?>(keepAlive, "wake"))

                // Completing the task releases and clears the WakeLock immediately.
                keepAlive.task(false, "等待本地任务")
                assertFalse(wake.isHeld)
                assertNull(ReflectionHelpers.getField<PowerManager.WakeLock?>(keepAlive, "wake"))

                // Re-acquiring creates a fresh lock and close() releases it.
                keepAlive.task(true, "第二个任务")
                val second = requireNotNull(ReflectionHelpers.getField<PowerManager.WakeLock?>(keepAlive, "wake"))
                assertTrue(second.isHeld)
                keepAlive.close()
                assertFalse(second.isHeld)
                assertNull(ReflectionHelpers.getField<PowerManager.WakeLock?>(keepAlive, "wake"))
            }
        } finally {
            controller.destroy()
        }
    }

    @Test fun nodeSessionsStopsRuntimeOnTurnFinish() {
        val context = RuntimeEnvironment.getApplication()
        val store = NodeStore(context, "s.db")
        val root = File(context.cacheDir, "c").apply { mkdirs() }
        val binary = File(root, "libcodex.so").apply { writeText("stub"); setExecutable(true) }
        val paths = RuntimePaths(binary, File(root, "home"), File(root, "codex"), File(root, "tmp"), File(root, "roots.pem"))
        val main = Handler(Looper.getMainLooper())
        val looper = shadowOf(Looper.getMainLooper())
        val events = mutableListOf<Pair<Boolean, String>>()
        val stopped = CountDownLatch(1)
        val destroyed = AtomicInteger()
        val failAwait = AtomicReference(false)
        val driver = object : ComputerUse {
            override fun snapshot(options: AndroidSnapshotOptions, call: AiControlCall) = error("unused")
            override fun act(action: ScreenAction, call: AiControlCall) = error("unused")
            override fun listApps(query: String?, call: AiControlCall) =
                java.util.concurrent.CompletableFuture.completedFuture(json("apps" to jsonArray(emptyList())))
            override fun launchApp(packageName: String?, appName: String?, call: AiControlCall) = error("unused")
        }
        var prompt: PendingAiConsent? = null
        val overlay = TestAiOverlay()
        val leases = ControlLeases(android.os.SystemClock::elapsedRealtime)
        val aiControl = AiControlCoordinator(main, leases, overlay, AiControlScope.THIS_TURN, {},
            { null }, { false }, { request, _, _ -> prompt = request }, { prompt = null })
        val toolResult = AtomicReference<JSONObject?>()

        class FakeCodexProcess : Process() {
            private val input = ByteArrayOutputStream()
            private val output = ByteArrayInputStream(ByteArray(0))
            private val err = ByteArrayInputStream(ByteArray(0))
            @Volatile private var alive = true
            override fun getOutputStream(): OutputStream = input
            override fun getInputStream(): InputStream = output
            override fun getErrorStream(): InputStream = err
            override fun waitFor(): Int = 0
            override fun waitFor(timeout: Long, unit: TimeUnit): Boolean = !failAwait.get() && !alive
            override fun exitValue(): Int = if (alive) throw IllegalThreadStateException() else 0
            override fun isAlive(): Boolean = alive
            override fun destroy() {
                destroyed.incrementAndGet()
                if (!failAwait.get()) alive = false
                stopped.countDown()
            }
        }

        val createdRuntime = AtomicReference<CodexRuntime?>()
        val sessions = NodeSessions(
            main, store, paths, driver, ScopedDocuments({ root }, { false }),
            progress = { busy, status -> events.add(busy to status) },
            message = {},
            aiControl = aiControl,
            startRuntime = { scope, _, _ ->
                LocalMcpServer(driver, ScopedDocuments({ root }, { false }), scope, control = aiControl).use { mcp ->
                    toolResult.set(mcp.respond(json("jsonrpc" to "2.0", "id" to 1, "method" to "tools/call",
                        "params" to json("name" to "android_list_apps", "arguments" to json("intent" to "Find a local app"))))
                        ?.getJSONObject("result"))
                }
                val proxy = LocalProxy(emptySet(), {})
                CodexRuntime(proxy, null, {}, {}, {}, { FakeCodexProcess() }).also { createdRuntime.set(it) }
            },
            accountChanged = {},
        )
        try {
            val reply = AtomicReference<JSONObject>()
            val turn = AiControlTurn(AiControlSession("local", "ws-1", "ws-1"), null)
            sessions.submit("ws-1", "req-1", "hello", turn, { true }, CodexSelection(), reply::set)
            // Wait until the turn fails (FakeCodexProcess returns EOF on initialize) and finish() runs.
            val deadline = System.nanoTime() + 5_000_000_000L
            while (events.none { !it.first } && System.nanoTime() < deadline) {
                looper.idle()
                prompt?.let {
                    assertNull(toolResult.get())
                    assertEquals("ws-1", it.workspaceId)
                    aiControl.decide(it.requestId, AiControlScope.THIS_TURN)
                }
                Thread.sleep(10)
            }
            assertFalse(requireNotNull(toolResult.get()).optBoolean("isError"))
            assertNull(leases.current())
            assertNotNull("startRuntime must have been invoked", createdRuntime.get())
            assertTrue("Runtime must be destroyed immediately on turn finish", stopped.await(2, TimeUnit.SECONDS))
            assertTrue("destroy() should have been called", destroyed.get() >= 1)
            assertNull("Runtime reference must be cleared after successful stop", ReflectionHelpers.getField<java.util.concurrent.atomic.AtomicReference<CodexRuntime?>>(sessions, "runtime").get())
            assertFalse("progress(false, ...) must be emitted when turn finishes", events.last().first)

            // Verify progress(false) still emits even if awaitStop() throws, while retaining runtime ref for retry.
            val secondStopped = CountDownLatch(1)
            val stuckSessions = NodeSessions(
                main, store, paths, driver, ScopedDocuments({ root }, { false }),
                progress = { busy, _ -> if (!busy) secondStopped.countDown() },
                message = {},
                startRuntime = { _, _, _ ->
                    failAwait.set(true)
                    val proxy = LocalProxy(emptySet(), {})
                    CodexRuntime(proxy, null, {}, {}, {}, { FakeCodexProcess() })
                },
                accountChanged = {},
            )
            try {
                stuckSessions.submit("ws-2", "req-2", "hello", null, { true }, CodexSelection(), {})
                val deadline2 = System.nanoTime() + 5_000_000_000L
                while (secondStopped.count > 0 && System.nanoTime() < deadline2) {
                    looper.idle()
                    Thread.sleep(10)
                }
                assertEquals(0L, secondStopped.count)
                assertNotNull(
                    "Runtime ref must stay non-null if awaitStop() failed so next open retries stop",
                    ReflectionHelpers.getField<java.util.concurrent.atomic.AtomicReference<CodexRuntime?>>(stuckSessions, "runtime").get(),
                )
            } finally {
                failAwait.set(false)
                stuckSessions.close()
            }
        } finally {
            sessions.close()
            store.close()
            root.deleteRecursively()
        }
    }

    @Test fun accessibilityServiceSubscribesToEventsOnlyWhileObservingControl() {
        val info = AccessibilityServiceInfo().apply {
            eventTypes = AccessibilityEvent.TYPES_ALL_MASK
            notificationTimeout = 50
        }
        ArteamAccessibilityService.applyControlSubscription(info, observing = false)
        assertEquals(0, info.eventTypes)
        assertEquals(0L, info.notificationTimeout)

        ArteamAccessibilityService.applyControlSubscription(info, observing = true)
        assertEquals(
            AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED or AccessibilityEvent.TYPE_WINDOWS_CHANGED,
            info.eventTypes,
        )
        assertEquals(50L, info.notificationTimeout)

        ArteamAccessibilityService.applyControlSubscription(info, observing = false)
        assertEquals(0, info.eventTypes)
        assertEquals(0L, info.notificationTimeout)
    }

    @Test fun screenCaptureManagerSpawnsNoThreadUntilAuthorized() {
        val context = RuntimeEnvironment.getApplication()
        val before = Thread.getAllStackTraces().keys.count { it.name == "android-surface-capture" }
        val manager = ScreenCaptureManager(context, { _, _ -> }, { _, _ -> })
        manager.use {
            manager.watch("viewer", SurfaceTier.SERVER)
            manager.humanControl(true)
            manager.screenChanged(2)
            assertNull(manager.snapshot(SurfaceTier.SERVER) { true }.get(1, TimeUnit.SECONDS))
            val during = Thread.getAllStackTraces().keys.count { it.name == "android-surface-capture" }
            assertEquals("Idle ScreenCaptureManager must not spawn capture threads", before, during)
        }
    }

    @Test fun nodeStoreSkipsNoOpSettingAndThreadWrites() {
        val context = RuntimeEnvironment.getApplication()
        val store = NodeStore(context, "battery-store-${System.nanoTime()}.db")
        try {
            val firstHost = store.hostId()
            assertEquals(firstHost, store.hostId())

            store.setThreadId("ws-1", "thread-a")
            val changes0 = totalChanges(store)
            store.setThreadId("ws-1", "thread-a")
            assertEquals("Identical threadId must skip write", changes0, totalChanges(store))
            assertEquals("thread-a", store.threadId("ws-1"))

            store.setThreadId("ws-1", "thread-b")
            assertEquals("thread-b", store.threadId("ws-1"))

            val cfg = CenterConfig(CenterAddress.parse("https://center.example"), "dev-1", "Phone", "x".repeat(43))
            store.setCenterConfig(cfg)
            val changes1 = totalChanges(store)
            store.setCenterConfig(cfg)
            assertEquals("Identical CenterConfig must skip write", changes1, totalChanges(store))
        } finally {
            store.close()
        }
    }

    @Config(sdk = [34], manifest = Config.NONE, shadows = [TestEnvironmentShadow::class])
    @Suppress("DEPRECATION")
    @Test fun androidNodeServiceSwitchesPowerProfilesAndResendsSettingsOnResubscribe() {
        val controller = ServiceController.of(AndroidNodeService(), null).create()
        val service = controller.get()
        val looper = shadowOf(Looper.getMainLooper())
        val endpoint = Messenger(service.onBind(Intent(service, AndroidNodeService::class.java)))
        val received = mutableListOf<Int>()
        val reply = Messenger(Handler(Looper.getMainLooper()) {
            received.add(it.what)
            true
        })
        try {
            // Fresh background service with screen off should be QUIET (Robolectric default interactive=true -> test SCREEN_OFF).
            service.sendBroadcast(Intent(Intent.ACTION_SCREEN_OFF))
            looper.idle()
            val center: CenterConnection = ReflectionHelpers.getField(service, "center")
            assertEquals(CenterPowerProfile.QUIET, ReflectionHelpers.getField(center, "profile"))

            // Screen on + visible UI observer moves to ACTIVE.
            shadowOf(service.getSystemService(PowerManager::class.java)).setIsInteractive(true)
            service.sendBroadcast(Intent(Intent.ACTION_SCREEN_ON))
            looper.idle()
            assertEquals(CenterPowerProfile.BACKGROUND, ReflectionHelpers.getField(center, "profile"))

            endpoint.send(Message.obtain(null, NodeIpc.VISIBILITY).apply {
                replyTo = reply
                data.putBoolean("visible", true)
            })
            looper.idle()
            assertEquals(CenterPowerProfile.ACTIVE, ReflectionHelpers.getField(center, "profile"))
            assertFalse("DisplayListener should stay unregistered without a visible client/watch/projection",
                ReflectionHelpers.getField<Boolean>(service, "displayTracked"))

            // Explicit SETTINGS_SUBSCRIBE always pushes a snapshot even if already subscribed and unchanged.
            endpoint.send(Message.obtain(null, NodeIpc.SETTINGS_SUBSCRIBE).apply { replyTo = reply })
            looper.idle()
            val firstCount = received.count { it == NodeIpc.SETTINGS_STATE }
            assertTrue("Expected SETTINGS_STATE on subscribe, got $received", firstCount >= 1)
            endpoint.send(Message.obtain(null, NodeIpc.SETTINGS_SUBSCRIBE).apply { replyTo = reply })
            looper.idle()
            assertTrue("Expected SETTINGS_STATE on re-subscribe, got $received", received.count { it == NodeIpc.SETTINGS_STATE } > firstCount)

            // Hiding + unsubscribing drops Center back to BACKGROUND without dropping connection.
            endpoint.send(Message.obtain(null, NodeIpc.SETTINGS_UNSUBSCRIBE).apply { replyTo = reply })
            endpoint.send(Message.obtain(null, NodeIpc.VISIBILITY).apply {
                replyTo = reply
                data.putBoolean("visible", false)
            })
            looper.idle()
            assertEquals(CenterPowerProfile.BACKGROUND, ReflectionHelpers.getField(center, "profile"))
        } finally {
            controller.destroy()
        }
    }

    private fun totalChanges(store: NodeStore): Long =
        store.writableDatabase.rawQuery("SELECT total_changes()", null).use {
            it.moveToFirst()
            it.getLong(0)
        }
}
