package fogsong.yoke.core

import fogsong.yoke.AndroidNodeService
import fogsong.yoke.ArteamAccessibilityService
import fogsong.yoke.ProjectionPromptNotification
import fogsong.yoke.RemoteControlNotification
import fogsong.yoke.control.AiControlCoordinator
import fogsong.yoke.control.AiControlScope
import fogsong.yoke.control.AndroidDriver
import fogsong.yoke.control.LocalMcpServer
import fogsong.yoke.control.TestAiOverlay
import fogsong.yoke.runtime.AndroidWorkspaces
import fogsong.yoke.runtime.RemoteRuntime
import fogsong.yoke.runtime.RpcFrame
import fogsong.yoke.runtime.http
import fogsong.yoke.surface.ScreenCaptureManager
import fogsong.yoke.surface.ScreenFrame
import fogsong.yoke.surface.SurfaceTier
import fogsong.yoke.surface.displayMetrics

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
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ServiceController
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowSettings
import org.robolectric.util.ReflectionHelpers

// Real Channel, RemoteHost, Cloudflare Panel, SQLite store, Workspace and Android
// service. Substitute only the ARM executable and Android's media projection.
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], manifest = Config.NONE)
class AndroidCenterProbeTest {
    @Test fun centerRunsProjectsAndTemporaryConversations() {
        val root = System.getenv("YOKE_ANDROID_CENTER_PROBE")
        assumeNotNull(root)
        val process = ProcessBuilder("node", "--import", "tsx", "server/cloudflare/android-probe.test-worker.ts")
            .directory(File(requireNotNull(root))).redirectError(ProcessBuilder.Redirect.INHERIT).start()
        val output = process.inputStream.bufferedReader()
        val resumed = AtomicInteger()
        val stopped = AtomicInteger()
        val aiTools = AtomicInteger()
        val phone = TestAiOverlay()
        val phoneMessages = AtomicInteger()
        var shots = 0
        var controller: ServiceController<AndroidNodeService>? = null
        val accessibility = Robolectric.buildService(ArteamAccessibilityService::class.java).create()
        try {
            val port = output.readLine().toInt()
            val config = CenterConfig(CenterAddress.parse("http://127.0.0.1:$port"), "phone", "Phone", "x".repeat(43))
            val context = RuntimeEnvironment.getApplication()
            shadowOf(context).grantPermissions(android.Manifest.permission.POST_NOTIFICATIONS)
            NodeStore(context).use { store ->
                store.setCenterConfig(config)
                val storage = AndroidWorkspaces(context, store)
                assertTrue(storage.cwd("~/").isDirectory)
            }
            ShadowSettings.setCanDrawOverlays(true)
            lateinit var node: AndroidNodeService
            node = AndroidNodeService(openRemote = { launch ->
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
                                    "sandbox" to json("type" to "dangerFullAccess"))
                            }
                            "turn/start" -> {
                                val text = params.getJSONArray("input").getJSONObject(0).getString("text")
                                val current = json("id" to turn, "status" to "inProgress")
                                event("turn/started", json("turn" to current))
                                event("item/started", json("item" to json("id" to "input", "type" to "userMessage")))
                                if (text == "panel") {
                                    check(launch.taskHome == null)
                                    check(requireNotNull(launch.panel).invoke("list_objectives", json()).isNotEmpty())
                                    check(launch.scope.turn?.legacyPermit == null)
                                    val access: AiControlCoordinator = ReflectionHelpers.getField(node, "aiControl")
                                    val driver: AndroidDriver = ReflectionHelpers.getField(node, "driver")
                                    LocalMcpServer(driver, ScopedDocuments({ null }, { false }), launch.scope, control = access).use { mcp ->
                                        val result = mcp.respond(json("jsonrpc" to "2.0", "id" to 1, "method" to "tools/call",
                                            "params" to json("name" to "android_list_apps",
                                                "arguments" to json("intent" to "Find launchable apps on the phone"))))
                                            ?.getJSONObject("result")
                                        check(result != null && !result.optBoolean("isError")) { result.toString() }
                                        check(JSONObject(result.getJSONArray("content").getJSONObject(0).getString("text")).has("apps"))
                                        val answer = mcp.respond(json("jsonrpc" to "2.0", "id" to 2, "method" to "tools/call",
                                            "params" to json("name" to "android_ask_user",
                                                "arguments" to json("intent" to "Choose a time", "question" to "When?",
                                                    "choices" to org.json.JSONArray().put("Now").put("Later")))))!!
                                            .getJSONObject("result").getJSONArray("content").getJSONObject(0).getString("text")
                                        check(JSONObject(answer).getString("answer") == "Later")
                                        aiTools.incrementAndGet()
                                    }
                                } else check(launch.taskHome != null && launch.scope.turn?.legacyPermit == null)
                                delta(text)
                                if (text !in listOf("wait", "abort", "interrupt", "panel")) {
                                    delta(" reply")
                                    complete("completed")
                                }
                                return json("turn" to current)
                            }
                            "turn/steer" -> {
                                check(params.string("expectedTurnId") == turn)
                                if (params.getJSONArray("input").getJSONObject(0).getString("text") == "From overlay") {
                                    phoneMessages.incrementAndGet()
                                    delta(" reply")
                                    complete("completed")
                                    return json()
                                }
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
            }, createOverlay = { _, _ -> phone })
            controller = ServiceController.of(node, null).create()
            ReflectionHelpers.callInstanceMethod<Unit>(accessibility.get(), "onServiceConnected")
            node.onStartCommand(Intent(NodeIpc.START), 0, 1)
            val manager = context.getSystemService(NotificationManager::class.java)
            var promptAt: Long? = null
            var approved = false
            var aiApproved = false
            val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(50)
            while (process.isAlive && System.nanoTime() < deadline) {
                shadowOf(Looper.getMainLooper()).idle()
                phone.bound?.let { chat ->
                    chat.question?.let { question ->
                        assertEquals(listOf("Now", "Later"), question.choices)
                        assertTrue(chat.answer(question, "Later"))
                    }
                    if (!chat.sending && chat.lines.lastOrNull()?.let { !it.user && it.text == "panel" } == true) {
                        chat.draft = "From overlay"
                        chat.send()
                    }
                }
                val notifications = manager.activeNotifications
                val notice = notifications.firstOrNull { it.notification.channelId == ProjectionPromptNotification.CHANNEL }
                val control = notifications.firstOrNull { it.notification.channelId == RemoteControlNotification.CHANNEL }
                if (!aiApproved && control != null) {
                    assertEquals(0, aiTools.get())
                    assertEquals("Find launchable apps on the phone", control.notification.extras.getCharSequence("android.text"))
                    val token = shadowOf(control.notification.contentIntent).savedIntent.getStringExtra("token")
                    node.onStartCommand(Intent(NodeIpc.AI_CONTROL_DECISION).putExtra("token", token)
                        .putExtra("allowed", true).putExtra("scope", AiControlScope.THIS_SESSION.name), 0, 2)
                    aiApproved = true
                }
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
            // The portable project adds one worker turn and one executor cleanup.
            assertEquals(7, stopped.get())
            assertTrue(approved)
            assertTrue(aiApproved)
            assertEquals(1, aiTools.get())
            assertEquals(1, phoneMessages.get())
            assertEquals(1, shots)
            assertFalse(manager.activeNotifications.any { it.notification.channelId == ProjectionPromptNotification.CHANNEL })
        } finally {
            controller?.destroy()
            accessibility.destroy()
            ShadowSettings.setCanDrawOverlays(false)
            process.destroyForcibly()
        }
    }
}
