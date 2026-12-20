package com.arteam.node

import android.app.NotificationManager
import android.content.Intent
import android.os.Looper
import java.io.File
import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Assume.assumeNotNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ServiceController
import org.robolectric.annotation.Config

// Real Channel, RemoteHost, Cloudflare Panel, SQLite store, Workspace and Android
// service. Substitute only the ARM executable and Android's media projection.
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], manifest = Config.NONE)
class AndroidCenterProbeTest {
    @Test fun centerRunsProjectsAndTemporaryConversations() {
        val root = System.getenv("ARTEAM_ANDROID_CENTER_PROBE")
        assumeNotNull(root)
        val process = ProcessBuilder("node", "--import", "tsx", "server/cloudflare/android-probe.ts")
            .directory(File(requireNotNull(root))).redirectError(ProcessBuilder.Redirect.INHERIT).start()
        val output = process.inputStream.bufferedReader()
        val resumed = AtomicInteger()
        val stopped = AtomicInteger()
        var shots = 0
        var controller: ServiceController<AndroidNodeService>? = null
        try {
            val port = output.readLine().toInt()
            val config = CenterConfig(CenterAddress.parse("http://127.0.0.1:$port"), "phone", "Phone", "x".repeat(43))
            val context = RuntimeEnvironment.getApplication()
            NodeStore(context).use { store ->
                store.setCenterConfig(config)
                val storage = AndroidWorkspaces(context, store)
                assertTrue(storage.cwd("~/").isDirectory)
            }
            val node = AndroidNodeService(openRemote = { launch ->
                object : RemoteRuntime {
                    private var thread = UUID.randomUUID().toString()
                    private val turn = UUID.randomUUID().toString()
                    private var closed = false
                    private fun event(method: String, params: JSONObject) {
                        launch.notify(RpcFrame.Notification(method, params.put("threadId", thread).put("turnId", turn)))
                    }
                    private fun delta(text: String) = event("item/agentMessage/delta", json("itemId" to turn, "delta" to text))
                    private fun complete(status: String) = event("turn/completed", json("turn" to json("id" to turn, "status" to status)))
                    override fun initialize() {}
                    override fun close() { if (!closed) stopped.incrementAndGet(); closed = true }
                    override fun awaitStop() {}
                    override fun request(method: String, params: JSONObject): JSONObject {
                        when (method) {
                            "thread/start", "thread/resume" -> {
                                if (method == "thread/resume") {
                                    thread = params.requiredString("threadId")
                                    resumed.incrementAndGet()
                                }
                                if (launch.taskHome == null) File(params.getString("cwd"), "probe.txt").writeText("from phone")
                                return json("thread" to json("id" to thread), "approvalPolicy" to "never",
                                    "activePermissionProfile" to json("id" to "arteam_android"),
                                    "sandbox" to json("type" to "readOnly", "networkAccess" to false))
                            }
                            "turn/start" -> {
                                val text = params.getJSONArray("input").getJSONObject(0).getString("text")
                                val current = json("id" to turn, "status" to "inProgress")
                                event("turn/started", json("turn" to current))
                                event("item/started", json("item" to json("id" to "input", "type" to "userMessage")))
                                if (text == "panel") {
                                    check(launch.taskHome == null)
                                    check(requireNotNull(launch.panel).invoke("list_objectives", json()).isNotEmpty())
                                } else check(launch.taskHome != null && launch.scope.permit == null)
                                delta(text)
                                if (text !in listOf("wait", "abort", "interrupt")) {
                                    delta(" reply")
                                    complete("completed")
                                }
                                return json("turn" to current)
                            }
                            "turn/steer" -> {
                                check(params.string("expectedTurnId") == turn)
                                event("item/started", json("item" to json("id" to "second", "type" to "userMessage",
                                    "clientId" to params.getString("clientUserMessageId"))))
                                delta("steered reply")
                                complete("completed")
                            }
                            "turn/interrupt" -> {
                                check(params.string("turnId") == turn)
                                complete("interrupted")
                            }
                            else -> error(method)
                        }
                        return json()
                    }
                }
            }, createCapture = { phone, onFrame, onPermission ->
                object : ScreenCaptureManager(phone, onFrame, onPermission) {
                    override fun authorize(data: Intent) {
                        check(data.action == "probe-consent")
                        onPermission(generation(), true)
                    }

                    override fun snapshot(tier: SurfaceTier, allowed: () -> Boolean): CompletableFuture<ScreenFrame?> {
                        check(tier == SurfaceTier.SERVER && allowed())
                        val screen = displayMetrics(phone)
                        val jpeg = byteArrayOf(-1, -40, -1, -64, 0, 11, 8, 0, 1, 0, 1, 1, 1, 17, 0, -1, -39)
                        return CompletableFuture.completedFuture(ScreenFrame((++shots).toLong(), tier,
                            System.currentTimeMillis(), 1, 1, jpeg, 1, screen.widthPixels, screen.heightPixels))
                    }
                }
            })
            controller = ServiceController.of(node, null).create()
            node.onStartCommand(Intent(NodeIpc.START), 0, 1)
            val manager = context.getSystemService(NotificationManager::class.java)
            var promptAt: Long? = null
            var approved = false
            val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(50)
            while (process.isAlive && System.nanoTime() < deadline) {
                shadowOf(Looper.getMainLooper()).idle()
                val notice = manager.activeNotifications.firstOrNull { it.notification.channelId == "arteam-projection" }
                if (notice != null && !approved) {
                    val now = System.nanoTime()
                    val start = promptAt ?: now.also { promptAt = it }
                    if (now - start >= TimeUnit.MILLISECONDS.toNanos(300)) {
                        assertEquals(0, shots)
                        val token = shadowOf(notice.notification.contentIntent).savedIntent.getStringExtra("token")
                        node.onStartCommand(Intent(NodeIpc.PROJECTION).putExtra("token", token)
                            .putExtra("projection", Intent("probe-consent")), 0, 2)
                        approved = true
                    }
                }
                Thread.sleep(8)
            }
            assertFalse("Center probe timed out", process.isAlive)
            assertEquals(0, process.exitValue())
            assertEquals("PASS", output.readLine())
            assertEquals(4, resumed.get())
            assertEquals(6, stopped.get())
            assertTrue(approved)
            assertEquals(1, shots)
            assertFalse(manager.activeNotifications.any { it.notification.channelId == "arteam-projection" })
        } finally {
            controller?.destroy()
            process.destroyForcibly()
        }
    }
}
