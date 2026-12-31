package fogsong.yoke.core

import fogsong.yoke.surface.PeerRoute
import fogsong.yoke.surface.SurfacePeerViewer

import fogsong.yoke.runtime.http
import fogsong.yoke.surface.PeerPacketCodec

import androidx.compose.ui.graphics.asAndroidPath
import fogsong.yoke.ui.components.BloomArtPaths
import android.content.ContentValues
import android.database.sqlite.SQLiteDatabase
import android.os.Handler
import android.os.Looper
import fogsong.yoke.logic.CenterClient
import fogsong.yoke.data.auth.CenterCookieJar
import fogsong.yoke.data.download.DownloadStatus
import fogsong.yoke.data.download.DownloadStore
import fogsong.yoke.data.media.ImageFetchPolicy
import fogsong.yoke.data.media.ImageLoader
import fogsong.yoke.logic.LoginResult
import fogsong.yoke.data.auth.SessionCipher
import fogsong.yoke.data.media.classifyImageUrl
import fogsong.yoke.data.media.readBoundedBytes
import fogsong.yoke.ui.screens.surface.isNormalizedOverlay
import fogsong.yoke.ui.screens.surface.mapCanvasToSurfacePoint
import fogsong.yoke.ui.screens.surface.mapOverlayCoord
import java.io.ByteArrayInputStream
import java.io.File
import java.io.IOException
import java.net.InetAddress
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.async
import kotlinx.coroutines.Dispatchers
import okhttp3.Cookie
import okhttp3.CookieJar
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.json.JSONArray
import fogsong.yoke.data.model.AccessAction
import fogsong.yoke.data.model.AccessDecision
import fogsong.yoke.data.model.AccessMode
import fogsong.yoke.data.model.AccessPreset
import fogsong.yoke.data.model.AccessRule
import fogsong.yoke.data.model.AccessScope
import fogsong.yoke.data.model.AgentPermissions
import fogsong.yoke.data.model.SurfaceGrant
import fogsong.yoke.data.model.RemoteSurfaceInfo
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.webrtc.VideoFrame
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], manifest = Config.NONE)
class AuditRegressionTest {
    private class FakeCipher : SessionCipher {
        override fun encrypt(plain: String): String = "enc:$plain"
        override fun decrypt(encoded: String): String? =
            if (encoded.startsWith("enc:")) encoded.removePrefix("enc:") else null
    }

    private fun awaitCondition(timeoutMs: Long = 5_000L, step: () -> Boolean) {
        val deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(timeoutMs)
        while (System.nanoTime() < deadline) {
            shadowOf(Looper.getMainLooper()).idle()
            if (step()) return
            Thread.sleep(15)
        }
        shadowOf(Looper.getMainLooper()).idle()
        assertTrue("Condition timed out after ${timeoutMs}ms", step())
    }

    private fun baseInitJson(workspaceId: String = "w1", sendAck: Boolean = true): String =
        JSONObject()
            .put("type", "init")
            .put(
                "config",
                JSONObject().put("capabilities", JSONObject().put("sendAck", sendAck)),
            )
            .put(
                "workspaces",
                JSONArray().put(
                    JSONObject()
                        .put("id", workspaceId)
                        .put("name", "Main")
                        .put("hostId", "h1"),
                ),
            )
            .put("hosts", JSONArray())
            .put("projects", JSONArray())
            .toString()

    @Test fun permissionPresetsRoundTripInEachScopeAndRejectUnknownActions() {
        assertEquals(emptyMap<AccessAction, AccessMode>(), AccessPreset.DEFAULT.modes())
        assertEquals(AccessAction.entries.toSet() - AccessAction.VIEW, AccessPreset.ASK_FIRST.modes().keys)
        assertTrue(AccessPreset.ASK_FIRST.modes().values.all { it == AccessMode.ASK })
        assertEquals(setOf(AccessAction.INPUT, AccessAction.TRANSFER, AccessAction.DISPATCH,
            AccessAction.MESSAGE, AccessAction.PROJECT), AccessPreset.READ_ONLY.modes().keys)
        assertEquals(8, AccessPreset.BLOCK_ALL.modes().size)
        assertTrue(AccessPreset.BLOCK_ALL.modes().values.all { it == AccessMode.DENY })
        for (scope in listOf(
            AccessScope(), AccessScope("target"), AccessScope(projectId = "project"),
            AccessScope("target", "project"), AccessScope(workspaceId = "w1"),
            AccessScope("target", workspaceId = "w1", agentId = "a1"),
        )) {
            for (preset in AccessPreset.entries) {
                val rule = AccessRule(scope, preset.modes())
                val msg = rule.request(7)
                assertEquals("permissions_set", msg.getString("type"))
                assertEquals(7, msg.getInt("revision"))
                assertEquals(rule, AccessRule.parse(msg.getJSONObject("rule")))
            }
        }
        assertTrue(runCatching { AccessScope(agentId = "orphan") }.isFailure)
        assertTrue(runCatching { AccessScope(projectId = "p", workspaceId = "w") }.isFailure)
        val future = JSONObject().put("modes", JSONObject().put("future", "deny"))
        val invalid = JSONObject().put("revision", 1).put("pending", JSONArray()).put("active", JSONArray())
            .put("rules", JSONArray().put(future))
        assertNull(AgentPermissions.parse(invalid))
    }

    @Test fun cachedChatRefreshesAgentsAndIdleClearsItsPreviousActivity() {
        val server = MockWebServer()
        val received = CopyOnWriteArrayList<JSONObject>()
        lateinit var channel: WebSocket
        fun agent(model: String) = JSONObject().put("id", "a1").put("model", model)
        server.enqueue(MockResponse().withWebSocketUpgrade(object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                channel = webSocket
                val init = JSONObject(baseInitJson())
                val chats = init.getJSONArray("workspaces")
                chats.getJSONObject(0).put("portable", true).put("libraryHostId", "desktop")
                chats.getJSONObject(0).put("agents", JSONArray().put(
                    agent("Model A").put("busy", true).put("state", "working").put("activity", "Reading")
                ))
                chats.put(JSONObject().put("id", "w2").put("name", "Other").put("hostId", "h1")
                    .put("agents", JSONArray().put(agent("Model B"))))
                webSocket.send(init.toString())
            }
            override fun onMessage(webSocket: WebSocket, text: String) { received.add(JSONObject(text)) }
            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) { webSocket.close(code, reason) }
        }))
        server.start()
        val client = CenterClient(CenterCookieJar({ null }, {}, FakeCipher()), Handler(Looper.getMainLooper()))
        try {
            client.configure(CenterAddress.parse(server.url("/").toString().trimEnd('/')))
            awaitCondition { client.state.value.initialized }
            fun first() = client.state.value.workspaceById("w1")!!.agents.single()
            assertTrue(first().busy)
            client.setActiveWorkspace("w1")
            val page = JSONObject().put("type", "workspace_messages").put("workspaceId", "w1")
                .put("messages", JSONArray())
            channel.send(page.toString())
            awaitCondition { client.state.value.workspaceById("w1")?.messagesLoaded == true }
            client.setActiveWorkspace("w2")
            channel.send(JSONObject().put("type", "agent_idle").put("agentId", "a1").put("workspaceId", "w1").toString())
            awaitCondition { !first().busy }
            assertNull(first().activity)
            assertEquals(fogsong.yoke.data.model.RunState.IDLE, first().state)
            client.setActiveWorkspace("w1")
            client.setActiveWorkspace("w1")
            awaitCondition { received.any { it.optBoolean("includeAgents") } }
            assertEquals("w1", received.single { it.optString("type") == "load_messages" }.getString("workspaceId"))
            channel.send(page.put("agents", JSONArray().put(agent("Updated"))).toString())
            awaitCondition { first().model == "Updated" }
            assertEquals("Model B", client.state.value.workspaceById("w2")!!.agents.single().model)
            fun hosts(phone: Boolean, desktop: Boolean) = JSONObject().put("type", "hosts_update")
                .put("hosts", JSONArray().put(JSONObject().put("id", "h1").put("connected", phone))
                    .put(JSONObject().put("id", "desktop").put("connected", desktop)))
            channel.send(hosts(true, false).toString())
            awaitCondition { client.state.value.hostById("desktop")?.connected == false }
            channel.send(hosts(true, true).toString())
            awaitCondition { received.count { it.optString("type") == "load_messages" } == 2 }
            assertEquals("w1", received.last { it.optString("type") == "load_messages" }.getString("workspaceId"))
            channel.send(hosts(false, true).toString())
            awaitCondition { client.state.value.hostById("h1")?.connected == false }
            channel.send(hosts(true, true).toString())
            awaitCondition { client.state.value.hostById("h1")?.connected == true }
            assertEquals(2, received.count { it.optString("type") == "load_messages" })
        } finally {
            client.close()
            shadowOf(Looper.getMainLooper()).idle()
            server.shutdown()
        }
    }

    @Test fun permissionsSyncDecideRevokeAndClearOnDisconnect() {
        val server = MockWebServer()
        val received = CopyOnWriteArrayList<JSONObject>()
        lateinit var channel: WebSocket
        server.enqueue(MockResponse().withWebSocketUpgrade(object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                channel = webSocket
                val init = JSONObject(baseInitJson())
                init.getJSONObject("config").getJSONObject("capabilities").put("permissions", true)
                init.getJSONArray("workspaces").getJSONObject(0).put("agents", JSONArray().put(JSONObject().put("id", "a1")))
                webSocket.send(init.toString())
            }
            override fun onMessage(webSocket: WebSocket, text: String) { received.add(JSONObject(text)) }
            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) { webSocket.close(code, reason) }
        }))
        server.start()
        val client = CenterClient(CenterCookieJar({ null }, {}, FakeCipher()), Handler(Looper.getMainLooper()))
        try {
            client.configure(CenterAddress.parse(server.url("/").toString().trimEnd('/')))
            awaitCondition { received.any { it.optString("type") == "permissions_list" } }
            val ids = List(4) { java.util.UUID.randomUUID().toString() }
            fun entry(i: Int) = JSONObject().put("id", ids[i]).put("workspaceId", "w1")
                .put("agentId", "a1").put("agentName", "Analyst").put("hostId", "h1").put("action", "files")
                .put("target", "/docs").put("expiresAt", System.currentTimeMillis() + 60_000L)
            val initial = JSONObject().put("type", "permissions_state").put("revision", 3)
                .put("pending", JSONArray().put(entry(0)).put(entry(1)).put(entry(2)))
                .put("active", JSONArray().put(entry(3))).put("rules", JSONArray())
            channel.send(initial.toString())
            awaitCondition { client.state.value.permissions?.pending?.size == 3 }
            assertEquals("/docs", client.state.value.permissions!!.active.single().target)
            client.setActiveWorkspace("w1")
            val target = RemoteSurfaceInfo("screen", "h1", "desktop", "Desktop", 100, 100, true, "human",
                leaseHolder = "human", leaseId = "test-lease", agentControl = true)
            assertTrue(client.delegateSurface(target, "w1", "a1", SurfaceGrant.CONTROL))
            assertFalse(client.decidePermission(ids[3], AccessDecision.ONCE))
            assertFalse(client.revokePermission(ids[0]))
            AccessDecision.entries.forEachIndexed { i, decision ->
                assertTrue(client.decidePermission(ids[i], decision))
            }
            assertTrue(client.revokePermission(ids[3]))
            assertTrue(client.revokePermission("all"))
            val rule = AccessRule(AccessScope(hostId = "h1"), AccessPreset.READ_ONLY.modes())
            assertFalse(client.setPermissionRule(2L, rule))
            assertEquals(UiText.permissions_stale, client.state.value.permissionsError)
            assertTrue(client.setPermissionRule(3L, rule))
            awaitCondition { received.any { it.optString("type") == "permissions_set" } }
            assertEquals(listOf("once", "15m", "deny"),
                received.filter { it.optString("type") == "permissions_decide" }.map { it.getString("decision") })
            assertEquals(listOf(ids[3], "all"),
                received.filter { it.optString("type") == "permissions_revoke" }.map { it.getString("id") })
            assertEquals(3L, received.single { it.optString("type") == "permissions_set" }.getLong("revision"))
            channel.send(JSONObject().put("type", "permissions_error").put("message", "Changed").toString())
            channel.send(initial.put("revision", 4).put("pending", JSONArray())
                .put("rules", JSONArray().put(rule.request(3).getJSONObject("rule"))).toString())
            awaitCondition { client.state.value.permissions?.revision == 4L }
            assertEquals("Changed", client.state.value.permissionsError)
            assertEquals(rule, client.state.value.permissions!!.rules.single())
            assertFalse(client.decidePermission(ids[1], AccessDecision.ONCE))
            // The UI may still be showing the control button from the preceding revision.
            assertFalse(client.delegateSurface(target, "w1", "a1", SurfaceGrant.CONTROL))
            assertTrue(client.delegateSurface(target, "w1", "a1", SurfaceGrant.READ_ONLY))
            awaitCondition { received.count { it.optString("type") == "surface_delegate" } == 2 }
            val grants = received.filter { it.optString("type") == "surface_delegate" }
            assertFalse(grants.first().has("readOnly"))
            assertTrue(grants.last().getBoolean("readOnly"))
            assertEquals("test-lease", grants.last().getString("release"))
            assertEquals("a1", grants.last().getString("agentId"))
            assertEquals("w1", grants.last().getString("workspaceId"))
            assertEquals(300_000, grants.last().getInt("ttlMs"))
            client.configure(null)
            awaitCondition { !client.state.value.connected }
            assertNull(client.state.value.permissions)
            assertFalse(client.revokePermission("all"))
        } finally {
            client.close()
            shadowOf(Looper.getMainLooper()).idle()
            server.shutdown()
        }
    }

    @Test fun creatingAConversationSelectsOnlyItsNewWorkspaceAndRespectsManualSwitches() {
        val context = RuntimeEnvironment.getApplication()
        val client = CenterClient(CenterCookieJar({ null }, {}, FakeCipher()))
        val downloads = DownloadStore(context, { client.httpClient }, { null })
        val appearance = fogsong.yoke.data.auth.AppearanceStore.create(context)
        val previous = appearance.activeWorkspaceId
        try {
            val model = fogsong.yoke.ui.screens.main.MainViewModel(appearance, client, downloads)
            val target = fogsong.yoke.ui.screens.main.CreationTarget("weather", "phone", true)
            val created = fogsong.yoke.data.model.WorkspaceInfo("new", "weather", "", "phone", task = true)
            val state = client.state.value.copy(connected = true, initialized = true)
            model.selectWorkspace("old", markSeen = false)
            model.expectCreation(target, true)
            model.onCenterInitialized(state.copy(workspaces = listOf(created.copy(hostId = "other"))))
            assertEquals("old", model.uiState.value.activeWorkspaceId)
            model.onCenterInitialized(state.copy(workspaces = listOf(created)))
            assertEquals("new", model.uiState.value.activeWorkspaceId)
            assertEquals("new", appearance.activeWorkspaceId)
            model.expectCreation(target, true)
            model.selectWorkspace("manual", markSeen = false)
            model.onCenterInitialized(state.copy(workspaces = listOf(created)))
            assertEquals("manual", model.uiState.value.activeWorkspaceId)
        } finally {
            appearance.activeWorkspaceId = previous
            downloads.close()
            client.close()
            shadowOf(Looper.getMainLooper()).idle()
        }
    }

    @Test fun sentLandingAddsOnlyMissingSpaceAndRecomputesAfterImageOrPrepend() {
        fun position(top: Int, size: Int, first: Int?, end: Int?) =
            fogsong.yoke.ui.screens.chat.components.SentPortalMath.landing(1000, 600, top, size, first, end, 4, 80, 8)
        val last = position(820, 100, null, 920)
        assertEquals(220, last.bottom)
        assertEquals(220, last.delta)
        assertEquals(0, last.top)
        assertEquals(0, position(600, 320, null, 920).bottom)
        assertEquals(596, position(4, 100, 4, null).top)
        assertEquals(0, position(600, 100, -80, null).top)
        assertEquals(0, position(600, 100, null, null).bottom)
        assertEquals(108, position(600, 500, null, 1100).delta)
    }

    @Test
    fun sendMessageUsesSendMessageTypeAndSurfacesSendAckFailure() {
        val server = MockWebServer()
        val received = CopyOnWriteArrayList<JSONObject>()
        val openLatch = CountDownLatch(1)
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                if (request.getHeader("Upgrade")?.equals("websocket", ignoreCase = true) == true) {
                    return MockResponse().withWebSocketUpgrade(object : WebSocketListener() {
                        override fun onOpen(webSocket: WebSocket, response: Response) {
                            webSocket.send(baseInitJson())
                            openLatch.countDown()
                        }

                        override fun onMessage(webSocket: WebSocket, text: String) {
                            val json = JSONObject(text)
                            received.add(json)
                            if (json.optString("type") == "send_message") {
                                webSocket.send(
                                    JSONObject()
                                        .put("type", "send_ack")
                                        .put("workspaceId", json.optString("workspaceId"))
                                        .put("clientId", json.optString("clientId"))
                                        .put("ok", false)
                                        .put("error", "agent busy")
                                        .toString(),
                                )
                            }
                        }

                        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                            webSocket.close(code, reason)
                        }
                    })
                }
                return MockResponse().setResponseCode(404)
            }
        }
        server.start()
        var stored: String? = null
        val client = CenterClient(CenterCookieJar({ stored }, { stored = it }, FakeCipher()), Handler(Looper.getMainLooper()))
        try {
            val origin = server.url("/").toString().trimEnd('/')
            client.configure(CenterAddress.parse(origin))
            assertTrue(openLatch.await(5, TimeUnit.SECONDS))
            awaitCondition { client.state.value.initialized }

            assertTrue(client.sendMessage("w1", "hello world"))
            awaitCondition { received.any { it.optString("type") == "send_message" } }
            assertFalse(received.any { it.optString("type") == "send" })
            val sent = received.first { it.optString("type") == "send_message" }
            assertEquals("w1", sent.optString("workspaceId"))
            assertEquals("hello world", sent.optString("content"))
            assertTrue(sent.optString("clientId").isNotBlank())

            awaitCondition { client.state.value.lastError == "agent busy" }
        } finally {
            client.close()
            shadowOf(Looper.getMainLooper()).idle()
            server.shutdown()
        }
    }

    @Test fun lostReceiptRetryReusesTheSameClientIdAndUploadedReferences() = runBlocking {
        val server = MockWebServer()
        val frames = CopyOnWriteArrayList<JSONObject>()
        server.enqueue(MockResponse().withWebSocketUpgrade(object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                webSocket.send(baseInitJson())
            }
            override fun onMessage(webSocket: WebSocket, text: String) {
                val frame = JSONObject(text)
                if (frame.optString("type") != "send_message") return
                frames.add(frame)
                if (frames.size == 2) webSocket.send(json(
                    "type" to "send_ack", "clientId" to frame.getString("clientId"),
                    "workspaceId" to "w1", "ok" to true,
                ).toString())
            }
            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(code, reason)
            }
        }))
        server.start()
        val client = CenterClient(CenterCookieJar({ null }, {}, FakeCipher()))
        try {
            client.configure(CenterAddress.parse(server.url("/").toString().trimEnd('/')))
            awaitCondition { client.state.value.initialized }
            val id = java.util.UUID.randomUUID().toString()
            val image = fogsong.yoke.data.model.MessageImage("note.png", "/uploads/one")
            fun attempt() = async(Dispatchers.Unconfined) {
                client.sendDraft("w1", "once", stableId = id) { listOf(image) }
            }
            val lost = attempt()
            awaitCondition { frames.size == 1 }
            lost.cancel()
            lost.join()
            val retry = attempt()
            awaitCondition { retry.isCompleted }
            assertTrue(retry.await())
            assertEquals(2, frames.size)
            frames.forEach {
                assertEquals(id, it.getString("clientId"))
                assertEquals(image.url, it.getJSONArray("images").getJSONObject(0).getString("url"))
            }
        } finally {
            client.close()
            shadowOf(Looper.getMainLooper()).idle()
            server.shutdown()
        }
    }

    @Test fun draftWaitsForMatchingReceiptAndSurvivesRejectionOrDisconnect() = runBlocking {
        val server = MockWebServer()
        val sent = CopyOnWriteArrayList<JSONObject>()
        lateinit var channel: WebSocket
        server.enqueue(MockResponse().withWebSocketUpgrade(object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                channel = webSocket
                webSocket.send(baseInitJson())
            }
            override fun onMessage(webSocket: WebSocket, text: String) {
                val frame = JSONObject(text)
                if (frame.optString("type") in listOf("send_message", "plugin_command")) sent.add(frame)
            }
        }))
        server.start()
        val client = CenterClient(CenterCookieJar({ null }, {}, FakeCipher()))
        try {
            assertFalse(client.sendDraft("w1", "offline") { error("Must not upload offline") })
            client.configure(CenterAddress.parse(server.url("/").toString().trimEnd('/')))
            awaitCondition { client.state.value.initialized }
            fun send() = async(Dispatchers.Unconfined) { client.sendDraft("w1", "draft") }
            fun ack(id: String, ok: Boolean, workspace: String = "w1") {
                channel.send(json("type" to "send_ack", "clientId" to id, "workspaceId" to workspace,
                    "ok" to ok, "error" to "offline device").toString())
            }
            val rejected = send()
            awaitCondition { sent.size == 1 }
            assertFalse(rejected.isCompleted)
            val first = sent.single().getString("clientId")
            ack(first, true, "wrong")
            ack(first, false)
            awaitCondition { rejected.isCompleted }
            assertFalse(rejected.await())
            assertEquals("offline device", client.state.value.lastError)
            val accepted = send()
            awaitCondition { sent.size == 2 }
            ack(first, false)
            ack(sent.last().getString("clientId"), true)
            awaitCondition { accepted.isCompleted }
            assertTrue(accepted.await())

            channel.send(JSONObject(baseInitJson()).put("hosts", JSONArray().put(
                json("id" to "h1", "connected" to false))).toString())
            awaitCondition { client.state.value.hostById("h1")?.connected == false }
            assertFalse(client.sendDraft("w1", "not sent") { error("Must not upload to offline host") })
            val local = JSONObject(baseInitJson(sendAck = false))
            local.getJSONObject("config").getJSONObject("capabilities").put("projectPlugins", true)
            channel.send(local.toString())
            awaitCondition { client.state.value.hostById("h1") == null }
            val legacy = send()
            awaitCondition { sent.size == 3 }
            assertFalse(sent.last().has("clientId"))
            fun echo(id: String, text: String) {
                channel.send(json("type" to "new_message", "workspaceId" to "w1", "message" to
                    json("kind" to "user", "id" to id, "content" to text, "status" to "queued")).toString())
            }
            echo("m1", "other")
            awaitCondition { client.state.value.workspaceById("w1")?.messages?.lastOrNull()?.id == "m1" }
            assertFalse(legacy.isCompleted)
            echo("m2", "draft")
            awaitCondition { legacy.isCompleted }
            assertTrue(legacy.await())
            channel.send(json("type" to "plugin_state", "workspaceId" to "w1",
                "summary" to json("plugin" to json("commands" to JSONArray().put(json("id" to "check"))))).toString())
            awaitCondition { client.state.value.pluginStates["w1"]?.commands?.size == 1 }
            val plugin = async(Dispatchers.Unconfined) { client.sendDraft("w1", "/check") }
            awaitCondition { sent.size == 4 }
            assertEquals("plugin_command", sent.last().getString("type"))
            val request = sent.last().getString("requestId")
            channel.send(json("type" to "new_message", "workspaceId" to "w1", "message" to
                json("kind" to "system", "id" to "plugin:$request", "status" to "done")).toString())
            awaitCondition { plugin.isCompleted }
            assertTrue(plugin.await())
            val lost = send()
            awaitCondition { sent.size == 5 }
            echo("m2", "draft")
            channel.close(1000, "lost")
            awaitCondition { lost.isCompleted }
            assertFalse(lost.await())
        } finally {
            client.close()
            shadowOf(Looper.getMainLooper()).idle()
            server.shutdown()
        }
    }

    @Test
    fun workspaceCommandsAndAgentActionsMatchWebSocketProtocol() {
        val server = MockWebServer()
        val received = CopyOnWriteArrayList<JSONObject>()
        server.enqueue(MockResponse().withWebSocketUpgrade(object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                webSocket.send(baseInitJson())
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                received.add(JSONObject(text))
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(code, reason)
            }
        }))
        server.start()
        val client = CenterClient(CenterCookieJar({ null }, {}, FakeCipher()))
        try {
            assertFalse(client.createWorkspace("Worker", "/repo", "h"))
            assertTrue(!client.state.value.lastError.isNullOrBlank())
            client.configure(CenterAddress.parse(server.url("/").toString().trimEnd('/')))
            awaitCondition { client.state.value.initialized }
            client.createWorkspace("Worker", "/repo", "h")
            client.createTask("Task", "h", "model", "project", "high")
            client.createTask("Conversation", "h", "model")
            client.createProject("Project", "/repo", "h")
            client.listDirs("/repo/", "h")
            val commands = listOf("/model model", "/effort high", "/fast on", "/fast off")
            commands.forEach { client.sendMessage("w1", it, "agent") }
            client.cancelSubagent("w1", "agent", "job")
            client.renameProject("project", "new")
            client.archiveProject("project", true)
            client.archiveProject("project", false)
            client.deleteProject("project")
            client.archiveWorkspace("w1")
            client.unarchiveWorkspace("w1")
            client.deleteWorkspace("w1")
            client.promoteTask("w1", "Project")
            client.setReporting("w1", true)
            client.addAgent("w1", "Alice", "model", "a", "color", "high")
            client.removeAgent("w1", "agent")
            client.clearContext("w1", "agent")
            client.cancelWakeup("w1", "agent")
            client.interrupt("w1", "agent")
            client.abort("w1")
            client.cancelQueued("w1", "msg")
            client.forwardMessage("w1", "msg", "agent")
            client.loadMessages("w1")
            client.loadMessageDetails("w1", "msg")
            client.loadSubagentEvents("w1", "msg", "job")
            client.setDefaultAccount(null, "h")
            client.searchServer("needle")
            client.refreshModels("h")
            awaitCondition { received.any { it.optString("type") == "refresh_models" } }
            val frames = received.dropWhile { it.optString("type") != "create_workspace" }
            assertEquals(listOf(
                "create_workspace", "create_task", "create_task", "create_project", "list_dirs",
                "send_message", "send_message", "send_message", "send_message", "cancel_subagent",
                "rename_project", "archive_project", "archive_project", "delete_project",
                "archive_workspace", "unarchive_workspace", "delete_workspace", "promote_task",
                "set_reporting", "add_agent", "remove_agent", "clear_context", "cancel_wakeup",
                "interrupt", "abort", "cancel_queued", "forward_message", "load_messages",
                "load_message_details", "load_subagent_events", "set_default_account", "search", "refresh_models",
            ), frames.map { it.getString("type") })
            assertEquals("/repo", frames[0].getString("path"))
            assertEquals("h", frames[0].getString("hostId"))
            assertFalse(frames[0].has("projectId"))
            assertEquals("project", frames[1].getString("projectId"))
            assertEquals("high", frames[1].getString("effort"))
            assertFalse(frames[2].has("projectId"))
            assertEquals("/repo/", frames[4].getString("prefix"))
            assertEquals(commands, frames.subList(5, 9).map {
                assertEquals("agent", it.getString("target"))
                it.getString("content")
            })
            assertEquals("agent", frames[9].getString("agentId"))
            assertFalse(frames[12].getBoolean("archived"))
            assertEquals(25, frames[27].getInt("limit"))
        } finally {
            client.close()
            shadowOf(Looper.getMainLooper()).idle()
            server.shutdown()
        }
    }

    @Test
    fun createWorkspaceForExistingProjectIncludesProjectId() {
        val server = MockWebServer()
        val received = CopyOnWriteArrayList<JSONObject>()
        server.enqueue(MockResponse().withWebSocketUpgrade(object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                webSocket.send(baseInitJson())
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                received.add(JSONObject(text))
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(code, reason)
            }
        }))
        server.start()
        val client = CenterClient(CenterCookieJar({ null }, {}, FakeCipher()))
        try {
            client.configure(CenterAddress.parse(server.url("/").toString().trimEnd('/')))
            awaitCondition { client.state.value.initialized }
            assertTrue(client.createWorkspace("Sub", "/repo/sub", "h", projectId = "proj-1"))
            awaitCondition { received.any { it.optString("type") == "create_workspace" } }
            val frame = received.first { it.optString("type") == "create_workspace" }
            assertEquals("Sub", frame.getString("name"))
            assertEquals("/repo/sub", frame.getString("path"))
            assertEquals("h", frame.getString("hostId"))
            assertEquals("proj-1", frame.getString("projectId"))
            assertFalse(frame.has("projectName"))
        } finally {
            client.close()
            shadowOf(Looper.getMainLooper()).idle()
            server.shutdown()
        }
    }

    @Test
    fun bloomIconContoursStayInTheirRenderedViewBoxes() {
        fun checkPath(name: String, data: String, size: Float) {
            val samples = BloomArtPaths.path(data).asAndroidPath().approximate(0.1f)
            assertTrue(name, samples.size >= 6)
            for (i in samples.indices step 3) {
                val x = samples[i + 1]
                val rawY = samples[i + 2]
                val y = when {
                    size == 24f -> rawY
                    name == "changes" -> size + rawY
                    else -> size - rawY
                }
                assertTrue("$name ($x, $y)", x in -0.1f..(size + 0.1f) && y in -0.1f..(size + 0.1f))
            }
        }
        BloomArtPaths.symbols.forEach { (name, path) -> checkPath(name, path, 960f) }
        val custom = BloomArtPaths::class.java.declaredFields.filter { it.type == String::class.java }
        assertTrue(custom.size > 20)
        custom.forEach { checkPath(it.name, it.get(null) as String, 24f) }
    }

    @Test
    fun outOfOrderSearchAndDirectoryRepliesCannotOverwriteLatestResult() {
        val server = MockWebServer()
        val requests = CopyOnWriteArrayList<JSONObject>()
        server.enqueue(MockResponse().withWebSocketUpgrade(object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                webSocket.send(baseInitJson())
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                val frame = JSONObject(text)
                if (frame.optString("type") !in listOf("list_dirs", "search", "interrupt")) return
                requests.add(frame)
                if (requests.size == 7) {
                    webSocket.send("""{"type":"search_results","query":"new","hits":[{"workspaceId":"w","messageId":"match"}]}""")
                    webSocket.send("""{"type":"dirs","hostId":"new","prefix":"a","dirs":["actual"]}""")
                    webSocket.send("""{"type":"dirs","hostId":"new","prefix":"b","dirs":["wrong prefix"]}""")
                    webSocket.send("""{"type":"dirs","hostId":"old","prefix":"a","dirs":["wrong device"]}""")
                    webSocket.send("""{"type":"search_results","query":"old","hits":[]}""")
                    webSocket.send("""{"type":"error","message":"barrier"}""")
                }
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(code, reason)
            }
        }))
        server.start()
        val client = CenterClient(CenterCookieJar({ null }, {}, FakeCipher()))
        try {
            client.configure(CenterAddress.parse(server.url("/").toString().trimEnd('/')))
            awaitCondition { client.state.value.initialized }
            client.searchServer("old")
            client.searchServer("new")
            client.listDirs("a", "old")
            client.listDirs("b", "new")
            client.listDirs("a", "new")
            client.interrupt("w1", "a")
            client.interrupt("w1", null)
            awaitCondition { client.state.value.lastError == "barrier" }
            assertEquals("a", requests[5].getString("agentId"))
            assertFalse(requests[6].has("agentId"))
            val result = client.state.value
            assertEquals("match", result.searchResults.single().messageId)
            assertEquals("new", result.searchQuery)
            assertEquals("new", result.dirHostId)
            assertEquals("a", result.dirPrefix)
            assertEquals(listOf("actual"), result.dirSuggestions)
        } finally {
            client.close()
            shadowOf(Looper.getMainLooper()).idle()
            server.shutdown()
        }
    }

    @Test
    fun lateLookupRepliesCannotReachRetriesOnReplacementSocket() {
        exerciseLookupRotation(1, lateReplies = true)
    }

    @Test
    fun repeatedMissingLookupRepliesDoNotConsumeFirstValidRetry() {
        exerciseLookupRotation(3, lateReplies = false)
    }

    @Test
    fun foregroundProbeTimeoutClearsBothLookupsAndReconnectsBeforeTheirDeadline() {
        exerciseLookupRotation(1, lateReplies = false, foregroundProbe = true)
    }

    private fun exerciseLookupRotation(timeouts: Int, lateReplies: Boolean, foregroundProbe: Boolean = false) {
        val pings = CopyOnWriteArrayList<Int>()
        val server = MockWebServer()
        val sockets = CopyOnWriteArrayList<WebSocket>()
        val requests = CopyOnWriteArrayList<Pair<Int, String>>()
        val closing = CopyOnWriteArrayList<Int>()
        val release = java.util.concurrent.CountDownLatch(1)
        repeat(timeouts + 1) { index ->
            server.enqueue(MockResponse().withWebSocketUpgrade(object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    sockets.add(webSocket)
                    webSocket.send(baseInitJson())
                }
                override fun onMessage(webSocket: WebSocket, text: String) {
                    val type = JSONObject(text).optString("type")
                    if (type == "ping") pings.add(index)
                    if (type == "search" || type == "list_dirs") requests.add(index to type)
                }
                override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                    closing.add(index)
                    if (lateReplies && index == 0) release.await(10, TimeUnit.SECONDS)
                    webSocket.close(code, reason)
                }
            }))
        }
        server.start()
        val client = CenterClient(CenterCookieJar({ null }, {}, FakeCipher()))
        val looper = shadowOf(Looper.getMainLooper())
        fun lookup(index: Int) {
            if (index % 2 == 0) {
                client.searchServer("slow")
                client.listDirs("slow", "h")
            } else {
                client.listDirs("slow", "h")
                client.searchServer("slow")
            }
            awaitCondition { requests.count { it.first == index } == 2 }
        }
        fun replies(peer: WebSocket, label: String) {
            assertTrue(peer.send("""{"type":"dirs","hostId":"h","prefix":"slow","dirs":["$label"]}"""))
            assertTrue(peer.send("""{"type":"search_results","query":"slow","hits":[{"workspaceId":"w","messageId":"$label"}]}"""))
        }
        try {
            client.configure(CenterAddress.parse(server.url("/").toString().trimEnd('/')))
            awaitCondition { client.state.value.initialized }
            repeat(timeouts) { index ->
                if (foregroundProbe) {
                    client.setForeground(false)
                    client.setForeground(true)
                    awaitCondition { index in pings }
                }
                lookup(index)
                if (foregroundProbe) {
                    looper.idleFor(4_999, TimeUnit.MILLISECONDS)
                    assertTrue(client.state.value.connected)
                    assertTrue(client.state.value.searchLoading && client.state.value.dirLoading)
                    looper.idleFor(1, TimeUnit.MILLISECONDS)
                    assertFalse(client.state.value.connected)
                    assertFalse(client.state.value.searchLoading || client.state.value.dirLoading)
                    assertEquals("Disconnected", client.state.value.searchError)
                    assertEquals("Disconnected", client.state.value.dirError)
                    looper.idleFor(2, TimeUnit.SECONDS)
                } else {
                    if (!lateReplies) {
                        sockets[index].send("""{"type":"error","message":"Remote timeout $index"}""")
                        awaitCondition { client.state.value.lastError == "Remote timeout $index" }
                        assertTrue(client.state.value.searchLoading && client.state.value.dirLoading)
                    }
                    looper.idleFor(15, TimeUnit.SECONDS)
                }
                awaitCondition { index in closing && sockets.size == index + 2 &&
                    client.state.value.connected && client.state.value.initCount == index + 2 }
                assertFalse(client.state.value.searchLoading || client.state.value.dirLoading)
                if (!foregroundProbe) {
                    assertTrue(client.state.value.searchError!!.contains("timed out"))
                    assertTrue(client.state.value.dirError!!.contains("timed out"))
                }
            }
            lookup(timeouts)
            if (lateReplies) {
                replies(sockets.first(), "stale")
                sockets.first().send("""{"type":"error","message":"obsolete"}""")
                release.countDown()
            }
            replies(sockets.last(), "fresh")
            awaitCondition { !client.state.value.searchLoading && !client.state.value.dirLoading }
            assertEquals("fresh", client.state.value.searchResults.single().messageId)
            assertEquals(listOf("fresh"), client.state.value.dirSuggestions)
            assertFalse(client.state.value.lastError == "obsolete")
            assertNull(client.state.value.searchError)
            assertNull(client.state.value.dirError)
            looper.idleFor(16, TimeUnit.SECONDS)
            assertTrue(client.state.value.connected)
            assertEquals(timeouts + 1, sockets.size)
        } finally {
            release.countDown()
            client.close()
            looper.idle()
            server.shutdown()
        }
    }

    @Test
    fun repeatedLookupsSerializePerKeyAndSurviveUnrelatedErrorsAndReconnect() {
        val server = MockWebServer()
        val sockets = CopyOnWriteArrayList<WebSocket>()
        val frames = CopyOnWriteArrayList<JSONObject>()
        repeat(2) {
            server.enqueue(MockResponse().withWebSocketUpgrade(object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    sockets.add(webSocket)
                    webSocket.send(baseInitJson())
                }
                override fun onMessage(webSocket: WebSocket, text: String) {
                    val frame = JSONObject(text)
                    if (frame.optString("type") in listOf("list_dirs", "search")) frames.add(frame)
                }
                override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                    webSocket.close(code, reason)
                }
            }))
        }
        server.start()
        val client = CenterClient(CenterCookieJar({ null }, {}, FakeCipher()))
        val looper = shadowOf(Looper.getMainLooper())
        fun drawerQuery() = runBlocking {
            fogsong.yoke.ui.screens.drawer.submitDrawerSearch(" A ", client.state.value.connected) {
                client.searchServer(it)
            }
        }
        try {
            client.configure(CenterAddress.parse(server.url("/").toString().trimEnd('/')))
            awaitCondition { client.state.value.initialized }
            val peer = sockets.single()
            listOf("A", "B", "A").forEach { client.searchServer(it) }
            repeat(2) { client.listDirs("x", "h") }
            awaitCondition { frames.size == 3 }
            peer.send("""{"type":"search_results","query":"B","hits":[]}""")
            peer.send("""{"type":"search_results","query":"A","hits":[]}""")
            peer.send("""{"type":"dirs","hostId":"h","prefix":"x","dirs":["stale"]}""")
            awaitCondition { frames.size == 5 }
            assertTrue(client.state.value.searchLoading && client.state.value.dirLoading)
            assertTrue(client.state.value.dirSuggestions.isEmpty())
            val hit = """{"type":"search_results","query":"A","hits":[{"workspaceId":"w","messageId":"ok"}]}"""
            peer.send(hit)
            peer.send("""{"type":"dirs","hostId":"h","prefix":"x","dirs":["right"]}""")
            awaitCondition { !client.state.value.searchLoading && !client.state.value.dirLoading }
            assertEquals("ok", client.state.value.searchResults.single().messageId)
            assertEquals(listOf("right"), client.state.value.dirSuggestions)
            client.searchServer("error")
            client.listDirs("error", "h")
            awaitCondition { frames.size == 7 }
            peer.send("""{"type":"error","message":"Account change denied"}""")
            awaitCondition { client.state.value.lastError == "Account change denied" }
            assertTrue(client.state.value.searchLoading && client.state.value.dirLoading)
            peer.send(JSONObject(hit).put("query", "error").toString())
            peer.send("""{"type":"dirs","hostId":"h","prefix":"error","dirs":["ok"]}""")
            awaitCondition { !client.state.value.searchLoading && !client.state.value.dirLoading }
            assertEquals("ok", client.state.value.searchResults.single().messageId)
            assertEquals(listOf("ok"), client.state.value.dirSuggestions)
            drawerQuery()
            awaitCondition { frames.size == 8 }
            peer.close(1000, "retry")
            awaitCondition { !client.state.value.connected }
            assertFalse(client.state.value.searchLoading)
            drawerQuery()
            looper.idleFor(3, TimeUnit.SECONDS)
            awaitCondition { sockets.size == 2 && client.state.value.connected }
            drawerQuery()
            awaitCondition { frames.size == 9 }
            assertEquals("A", frames.last().getString("query"))
            sockets.last().send(hit)
            awaitCondition { client.state.value.searchResults.isNotEmpty() }
            assertNull(client.state.value.searchError)
        } finally {
            client.close()
            looper.idle()
            server.shutdown()
        }
    }

    @Test
    fun pdfStatusRetainsImagesForPreviewAndIgnoresOtherDestinations() {
        val data = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
        val pending = fogsong.yoke.data.model.TaskSearch("w", "a", 7L, emptyList(),
            state = "done", destination = "phone", pdf = "sending")
        val frame = pending.command("task_pdf_status").put("destination", "other").put("state", "done")
            .put("result", JSONObject().put("images", JSONArray(listOf(data, data))).put("partial", true))
        assertEquals(pending, pending.update(frame))
        val done = pending.update(frame.put("destination", "phone"))!!
        assertTrue(done.partial)
        assertEquals(listOf(data, data), done.images)
        val bitmap = fogsong.yoke.ui.screens.chat.components.decodeExtractedImage(done.images.first())
        assertEquals(1, bitmap?.width)
        assertEquals(1, bitmap?.height)
    }

    // 2. Exact Content-Type: application/json (no "; charset=utf-8")
    @Test
    fun settingsPatchAndRegisterNodeSendExactApplicationJsonHeader() = runBlocking {
        val server = MockWebServer()
        var patchReq: RecordedRequest? = null
        var registerReq: RecordedRequest? = null
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when {
                request.method == "PATCH" && request.path == "/api/settings?host=pc1" -> {
                    patchReq = request
                    MockResponse().setResponseCode(200).setBody("""{"version":"v2","groups":[]}""")
                }
                request.method == "POST" && request.path == "/api/registered-nodes" -> {
                    registerReq = request
                    MockResponse().setResponseCode(200).setBody(
                        """{"id":"n1","label":"Phone","token":"tok","createdAt":1234}""",
                    )
                }
                else -> MockResponse().setResponseCode(404)
            }
        }
        server.start()
        var stored: String? = null
        val client = CenterClient(CenterCookieJar({ stored }, { stored = it }, FakeCipher()), Handler(Looper.getMainLooper()))
        try {
            val origin = server.url("/").toString().trimEnd('/')
            client.configure(CenterAddress.parse(origin))
            shadowOf(Looper.getMainLooper()).idle()

            client.patchRemoteSettings("pc1", "v1", JSONArray()).getOrThrow()
            client.registerNode("n1", "Phone").getOrThrow()

            assertEquals("application/json", patchReq?.getHeader("Content-Type"))
            assertEquals("settings", patchReq?.getHeader("X-Agent-Team"))
            assertEquals(origin, patchReq?.getHeader("Origin"))
            assertEquals("application/json", registerReq?.getHeader("Content-Type"))
            assertEquals(origin, registerReq?.getHeader("Origin"))
        } finally {
            client.close()
            server.shutdown()
        }
    }

    // 3. Diff query params (against, old, untracked=1) and fetchFile kind parsing
    @Test
    fun diffQueriesPassRequiredParamsAndFetchFileParsesAllKinds() = runBlocking {
        val server = MockWebServer()
        val seenPaths = CopyOnWriteArrayList<String>()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.path.orEmpty()
                seenPaths.add(path)
                return when {
                    path == "/api/diff?ws=w1" -> MockResponse().setResponseCode(200).setBody(
                        """{
                            "against":"abc1234",
                            "truncated":false,
                            "files":[
                                {"path":"new.kt","oldPath":"old.kt","status":"renamed","added":5,"removed":2},
                                {"path":"tmp.txt","status":"untracked","added":null,"removed":null}
                            ]
                        }""",
                    )
                    path.startsWith("/api/diff/file?") -> MockResponse().setResponseCode(200).setBody("""{"diff":"@@ -1 +1 @@"}""")
                    path.contains("path=dir") -> MockResponse().setResponseCode(200).setBody(
                        """{"kind":"dir","path":"dir","entries":[{"name":"sub","dir":true,"size":0},{"name":"a.kt","dir":false,"size":10}]}""",
                    )
                    path.contains("path=pic.bin") -> MockResponse().setResponseCode(200).setBody(
                        """{"kind":"image","path":"pic.bin","size":2048}""",
                    )
                    path.contains("path=data.out") -> MockResponse().setResponseCode(200).setBody(
                        """{"kind":"binary","path":"data.out","size":4096}""",
                    )
                    path.contains("path=readme.txt") -> MockResponse().setResponseCode(200).setBody(
                        """{"kind":"text","path":"readme.txt","content":"hi","totalLines":1,"size":2,"truncated":false}""",
                    )
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }
        server.start()
        var stored: String? = null
        val client = CenterClient(CenterCookieJar({ stored }, { stored = it }, FakeCipher()), Handler(Looper.getMainLooper()))
        try {
            val origin = server.url("/").toString().trimEnd('/')
            client.configure(CenterAddress.parse(origin))
            shadowOf(Looper.getMainLooper()).idle()

            val changes = client.fetchDiffList("w1").getOrThrow()
            assertEquals("abc1234", changes.against)
            assertEquals(2, changes.files.size)
            val renamed = changes.files[0]
            val untracked = changes.files[1]
            assertEquals("R", renamed.statusLetter)
            assertEquals("old.kt", renamed.oldPath)
            assertEquals(5, renamed.added)
            assertEquals(2, renamed.removed)
            assertEquals("U", untracked.statusLetter)
            assertTrue(untracked.isUntracked)
            assertNull(untracked.added)
            assertNull(untracked.removed)

            client.fetchFileDiff("w1", renamed, changes.against).getOrThrow()
            client.fetchFileDiff("w1", untracked, changes.against).getOrThrow()
            assertTrue(client.fetchFileDiff("w1", renamed, "").isFailure)

            val renamedReq = seenPaths.first { it.startsWith("/api/diff/file?") && it.contains("path=new.kt") }
            assertTrue(renamedReq.contains("against=abc1234"))
            assertTrue(renamedReq.contains("old=old.kt"))
            assertFalse(renamedReq.contains("untracked=1"))

            val untrackedReq = seenPaths.first { it.startsWith("/api/diff/file?") && it.contains("path=tmp.txt") }
            assertTrue(untrackedReq.contains("against=abc1234"))
            assertTrue(untrackedReq.contains("untracked=1"))

            val dirView = client.fetchFile("w1", "dir")
            assertEquals("dir", dirView.kind)
            assertTrue(dirView.isDirectory)
            assertTrue(dirView.entries[0].isDir)
            assertFalse(dirView.entries[1].isDir)

            val imgView = client.fetchFile("w1", "pic.bin")
            assertEquals("image", imgView.kind)
            assertTrue(imgView.isImage)
            assertFalse(imgView.binary)

            val binView = client.fetchFile("w1", "data.out")
            assertEquals("binary", binView.kind)
            assertTrue(binView.binary)
            assertFalse(binView.isImage)

            val txtView = client.fetchFile("w1", "readme.txt")
            assertEquals("text", txtView.kind)
            assertEquals("hi", txtView.content)
        } finally {
            client.close()
            server.shutdown()
        }
    }

    // 4. Reconnect init resyncs active workspace via latest-page load_messages & mergeLatestPage
    @Test
    fun reconnectInitResyncsActiveWorkspaceAndMergesOfflineMessages() {
        val server = MockWebServer()
        val connIndex = AtomicInteger(0)
        val loadRequests = CopyOnWriteArrayList<Pair<Int, JSONObject>>()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                if (request.getHeader("Upgrade")?.equals("websocket", ignoreCase = true) == true) {
                    val idx = connIndex.incrementAndGet()
                    return MockResponse().withWebSocketUpgrade(object : WebSocketListener() {
                        override fun onOpen(webSocket: WebSocket, response: Response) {
                            webSocket.send(baseInitJson())
                        }

                        override fun onMessage(webSocket: WebSocket, text: String) {
                            val json = JSONObject(text)
                            if (json.optString("type") == "load_messages") {
                                loadRequests.add(idx to json)
                                val messages = JSONArray().put(
                                    JSONObject().put("id", "m1").put("role", "user").put("content", "first").put("timestamp", 100L),
                                )
                                if (idx >= 2) {
                                    messages.put(
                                        JSONObject().put("id", "m2").put("role", "assistant").put("content", "offline").put("timestamp", 200L),
                                    )
                                }
                                webSocket.send(
                                    JSONObject()
                                        .put("type", "workspace_messages")
                                        .put("workspaceId", "w1")
                                        .put("hasMore", false)
                                        .put("messages", messages)
                                        .toString(),
                                )
                            }
                        }

                        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                            webSocket.close(code, reason)
                        }
                    })
                }
                return MockResponse().setResponseCode(404)
            }
        }
        server.start()
        var stored: String? = null
        val client = CenterClient(CenterCookieJar({ stored }, { stored = it }, FakeCipher()), Handler(Looper.getMainLooper()))
        try {
            val origin = server.url("/").toString().trimEnd('/')
            client.setActiveWorkspace("w1")
            client.configure(CenterAddress.parse(origin))
            awaitCondition { client.state.value.initCount == 1 }

            client.loadMessages("w1")
            awaitCondition { client.state.value.workspaceById("w1")?.messagesLoaded == true }
            assertEquals(listOf("m1"), client.state.value.workspaceById("w1")?.messages?.map { it.id })

            client.retryConnect()
            awaitCondition { client.state.value.initCount == 2 }
            awaitCondition { loadRequests.any { it.first >= 2 && it.second.optString("workspaceId") == "w1" && !it.second.has("before") } }
            awaitCondition { client.state.value.workspaceById("w1")?.messages?.map { it.id } == listOf("m1", "m2") }
        } finally {
            client.close()
            shadowOf(Looper.getMainLooper()).idle()
            server.shutdown()
        }
    }

    // 5. Surface coordinate mapping, overlay mapping & geometryEpoch
    @Test
    fun surfaceSnapshotsPeerFramesAndGeometryStayOnTheSelectedTarget() {
        val (sx, sy) = mapCanvasToSurfacePoint(270f, 480f, 540, 960, 1080, 1920)
        assertEquals(540.0, sx, 0.01)
        assertEquals(960.0, sy, 0.01)
        val (cx, cy) = mapCanvasToSurfacePoint(9999f, -10f, 540, 960, 1080, 1920)
        assertEquals(1079.0, cx, 0.01)
        assertEquals(0.0, cy, 0.01)

        assertTrue(isNormalizedOverlay(0.1f, 0.2f, 0.5f, 0.8f))
        assertFalse(isNormalizedOverlay(540f, 960f))
        assertEquals(200f, mapOverlayCoord(0.5f, 1080, 400f, normalized = true), 0.01f)
        assertEquals(200f, mapOverlayCoord(540f, 1080, 400f, normalized = false), 0.01f)

        val server = MockWebServer()
        val received = CopyOnWriteArrayList<JSONObject>()
        val openLatch = CountDownLatch(1)
        lateinit var channel: WebSocket
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse =
                MockResponse().withWebSocketUpgrade(object : WebSocketListener() {
                    override fun onOpen(webSocket: WebSocket, response: Response) {
                        channel = webSocket
                        webSocket.send(baseInitJson())
                        openLatch.countDown()
                    }

                    override fun onMessage(webSocket: WebSocket, text: String) {
                        received.add(JSONObject(text))
                    }

                    override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                        webSocket.close(code, reason)
                    }
                })
        }
        server.start()
        var stored: String? = null
        val client = CenterClient(CenterCookieJar({ stored }, { stored = it }, FakeCipher()), Handler(Looper.getMainLooper()))
        try {
            val origin = server.url("/").toString().trimEnd('/')
            client.configure(CenterAddress.parse(origin))
            assertTrue(openLatch.await(5, TimeUnit.SECONDS))
            awaitCondition { client.state.value.initialized }
            client.watchSurface("h1", "s1")
            client.requestSurfaceSnapshot("h1", "s1")
            client.requestSurfaceSnapshot("h1", "s1")
            awaitCondition { received.any { it.optString("type") == "surface_snapshot" } }
            val query = received.single { it.optString("type") == "surface_snapshot" }
            channel.send(JSONObject(query.toString()).put("type", "surface_error").put("operation", "surface_snapshot")
                .put("message", "Projection pending").toString())
            awaitCondition { client.state.value.surfaceError == "Projection pending" }
            client.requestSurfaceSnapshot("h1", "s1")
            awaitCondition { received.count { it.optString("type") == "surface_snapshot" } == 2 }
            val meta = JSONObject().put("surfaceId", "s1").put("tier", "server").put("seq", 77).put("bytes", 3)
            val packet = JSONObject().put("type", "surface_frame").put("hostId", "h1").put("meta", meta)
                .put("geometryEpoch", 7L)
                .put("data", "AQID").put("requestId", received.last().getString("requestId"))
            channel.send(packet.toString())
            awaitCondition { client.state.value.surfaceFrameSeq == 77L }
            assertTrue(client.state.value.surfaceFrameBytes!!.contentEquals(byteArrayOf(1, 2, 3)))
            val viewer = SurfacePeerViewer(client, "h1", "s1", PeerRoute.DIRECT)
            client.bindSurface("h1", "s1", "direct", JSONObject().put("link", "test"), viewer)
            meta.put("tier", "direct").put("seq", 78)
            val binary = PeerPacketCodec.encode(packet, byteArrayOf(4, 5, 6))!!
            val decoded = PeerPacketCodec.decode(0, binary)
            client.receiveSurfacePacket("h1", "s1", JSONObject(decoded.header), decoded.payload)
            assertTrue(client.state.value.surfaceFrameBytes!!.contentEquals(byteArrayOf(4, 5, 6)))
            client.receiveSurfacePacket("h2", "s1", packet.put("hostId", "h2"), byteArrayOf(7, 8, 9))
            assertTrue(client.state.value.surfaceFrameBytes!!.contentEquals(byteArrayOf(4, 5, 6)))
            awaitCondition { received.any { it.string("type") == "surface_watch" && it.string("tier") == "direct" } }
            val direct = received.single { it.string("type") == "surface_watch" && it.string("tier") == "direct" }
            channel.send(JSONObject().put("type", "surface_error").put("operation", "surface_watch")
                .put("requestId", direct.getString("requestId"))
                .put("code", "media").put("hostId", "h1").put("surfaceId", "s1").toString())
            awaitCondition { received.count { it.optString("type") == "surface_snapshot" } == 3 }
            assertEquals("server", received.last { it.optString("type") == "surface_watch" }.getString("tier"))
            assertTrue(client.state.value.surfaceFrameBytes!!.contentEquals(byteArrayOf(4, 5, 6)))
            channel.send(JSONObject().put("type", "surface_error").put("operation", "surface_lease_grant")
                .put("hostId", "h1").put("surfaceId", "s1").toString())
            awaitCondition { client.state.value.surfaceError == UiText.takeover_denied }
            assertTrue(client.state.value.connected)
            assertFalse(client.sendHumanInput("h1", "s1", "lease-1", JSONObject(), geometryEpoch = 6L))
            assertTrue(client.sendHumanInput(
                "h1",
                "s1",
                "lease-1",
                JSONObject().put("type", "tap").put("x", 540).put("y", 960),
                geometryEpoch = 7L,
            ))
            awaitCondition { received.any { it.optString("type") == "surface_human_input" } }
            val inputMsg = received.first { it.optString("type") == "surface_human_input" }
            assertEquals(7L, inputMsg.getLong("geometryEpoch"))
            assertEquals(1L, inputMsg.getLong("inputSeq"))
            repeat(39) {
                assertTrue(client.sendHumanInput("h1", "s1", "lease-1",
                    JSONObject().put("type", "key").put("key", "Enter"), 7L))
            }
            fun sentInputs() = received.filter { it.optString("type") == "surface_human_input" }
            awaitCondition { sentInputs().size >= 32 }
            assertEquals(32, sentInputs().size)
            fun acknowledge(seq: Int, lease: String) = channel.send(JSONObject()
                .put("type", "surface_input_receipt").put("hostId", "h1").put("surfaceId", "s1")
                .put("leaseId", lease).put("inputSeq", seq).put("status", "applied").toString())
            acknowledge(32, "old-lease")
            acknowledge(1, "lease-1")
            awaitCondition { sentInputs().size >= 33 }
            assertEquals(33, sentInputs().size)
            acknowledge(32, "lease-1")
            awaitCondition { sentInputs().size == 40 }
            assertEquals((1L..40L).toList(), sentInputs().map { it.getLong("inputSeq") })
            channel.send(JSONObject().put("type", "surface_state").put("geometryEpoch", 8)
                .put("surface", JSONObject().put("hostId", "h1").put("id", "s1")
                    .put("width", 1920).put("height", 1080).put("geometryEpoch", 8)).toString())
            awaitCondition { client.state.value.surfaceGeometryEpoch == 8L }
            assertNull(client.state.value.surfaceFrameBytes)
            assertEquals(0, client.state.value.surfaceFrameWidth)
            assertEquals(0, client.state.value.surfaceFrameHeight)
            client.receiveSurfacePacket("h1", "s1", packet.put("hostId", "h1")
                .put("meta", meta.put("tier", "server")), byteArrayOf(1, 2, 3))
            assertNull(client.state.value.surfaceFrameBytes)
            client.receiveSurfacePacket("h1", "s1", packet.put("geometryEpoch", 8), byteArrayOf(3, 2, 1))
            assertTrue(client.state.value.surfaceFrameBytes!!.contentEquals(byteArrayOf(3, 2, 1)))
        } finally {
            client.close()
            shadowOf(Looper.getMainLooper()).idle()
            server.shutdown()
        }
    }

    @Test
    fun desktopSnapshotSurvivesRouteBindingUntilTheFirstDisplayableFrame() {
        val server = MockWebServer()
        val requests = CopyOnWriteArrayList<JSONObject>()
        lateinit var channel: WebSocket
        server.enqueue(MockResponse().withWebSocketUpgrade(object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                channel = webSocket
                webSocket.send(baseInitJson())
                webSocket.send(JSONObject().put("type", "surface_state").put("surface", JSONObject()
                    .put("hostId", "h1").put("id", "s1").put("available", true)
                    .put("width", 1920).put("height", 1080).put("geometryEpoch", 7)).toString())
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                val msg = JSONObject(text)
                if (msg.optString("type") == "surface_snapshot") requests.add(msg)
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(code, reason)
            }
        }))
        server.start()
        val client = CenterClient(CenterCookieJar({ null }, {}, FakeCipher()))
        try {
            client.configure(CenterAddress.parse(server.url("/").toString().trimEnd('/')))
            awaitCondition { client.state.value.surfaces.any { it.id == "s1" } }
            for (decoded in listOf(false, true)) {
                client.watchSurface("h1", "s1")
                client.requestSurfaceSnapshot("h1", "s1")
                awaitCondition { requests.size == if (decoded) 2 else 1 }
                val viewer = SurfacePeerViewer(client, "h1", "s1", PeerRoute.DIRECT, desktop = true)
                client.bindSurface("h1", "s1", "direct", JSONObject().put("link", "test"), viewer)
                viewer.video.onFrame(VideoFrame(object : VideoFrame.Buffer {
                    override fun getWidth() = 640
                    override fun getHeight() = if (decoded) 360 else 480
                    override fun retain() {}
                    override fun release() {}
                    override fun toI420(): VideoFrame.I420Buffer = error("unexpected conversion")
                    override fun cropAndScale(x: Int, y: Int, w: Int, h: Int, outW: Int, outH: Int): VideoFrame.Buffer =
                        error("unexpected resize")
                }, 0, 1L))
                assertEquals(decoded, viewer.video.receivedFrame())
                channel.send(JSONObject().put("type", "surface_frame").put("hostId", "h1")
                    .put("requestId", requests.last().getString("requestId")).put("data", "AQID")
                    .put("geometryEpoch", 7).put("meta", JSONObject().put("surfaceId", "s1")
                        .put("tier", "server").put("seq", 77).put("bytes", 3)).toString())
                val barrier = if (decoded) "video" else "still"
                channel.send(JSONObject().put("type", "surface_error").put("operation", "surface_lease_grant")
                    .put("message", barrier).toString())
                awaitCondition { client.state.value.surfaceError == barrier }
                if (decoded) assertNull(client.state.value.surfaceFrameBytes)
                else assertTrue(client.state.value.surfaceFrameBytes!!.contentEquals(byteArrayOf(1, 2, 3)))
                client.unwatchSurface("h1", "s1")
                viewer.video.close()
            }
        } finally {
            client.close()
            shadowOf(Looper.getMainLooper()).idle()
            server.shutdown()
        }
    }

    // 6. AuthStore purge/validation + stale-cookie HTTP 200 login guard + logout callback
    @Test
    fun authStorePurgesCorruptCookiesBlocksStale200LoginAndCallsLogoutHook() = runBlocking {
        // Corrupted ciphertext must be purged on restore()
        var rawStore: String? = "not-valid-ciphertext"
        CenterCookieJar({ rawStore }, { rawStore = it }, FakeCipher())
        assertNull(rawStore)

        // Mismatched origin & insecure __Host- cookie must be dropped during restore()
        val future = System.currentTimeMillis() + 600_000L
        val poisonedJson = JSONObject()
            .put(
                "https://a.example",
                JSONArray().put(
                    JSONObject()
                        .put("name", "agent_team_session")
                        .put("value", "evil")
                        .put("domain", "b.example")
                        .put("path", "/")
                        .put("expiresAt", future)
                        .put("secure", true)
                        .put("httpOnly", true)
                        .put("hostOnly", true),
                ),
            )
            .put(
                "http://c.example",
                JSONArray().put(
                    JSONObject()
                        .put("name", "__Host-agent_team_session")
                        .put("value", "bad")
                        .put("domain", "c.example")
                        .put("path", "/")
                        .put("expiresAt", future)
                        .put("secure", true)
                        .put("httpOnly", true)
                        .put("hostOnly", true),
                ),
            )
            .toString()
        rawStore = "enc:$poisonedJson"
        val validatedJar = CenterCookieJar({ rawStore }, { rawStore = it }, FakeCipher())
        assertFalse(validatedJar.hasSessionCookie("https://a.example"))
        assertFalse(validatedJar.hasSessionCookie("http://c.example"))
        assertEquals("enc:{}", rawStore)

        // Stale cookie + HTTP 200 without Set-Cookie must fail login
        val server = MockWebServer()
        var returnFreshCookie = false
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when (request.path) {
                "/login" -> {
                    val resp = MockResponse().setResponseCode(200).setBody("ok")
                    if (returnFreshCookie) {
                        resp.setHeader("Set-Cookie", "agent_team_local=fresh; Path=/; HttpOnly; Max-Age=3600")
                    }
                    resp
                }
                "/logout" -> MockResponse().setResponseCode(200)
                else -> MockResponse().setResponseCode(401)
            }
        }
        server.start()
        var stored: String? = null
        val jar = CenterCookieJar({ stored }, { stored = it }, FakeCipher())
        val loggedOutCount = AtomicInteger(0)
        val client = CenterClient(
            jar,
            Handler(Looper.getMainLooper()),
            onLoggedOut = { loggedOutCount.incrementAndGet() },
        )
        try {
            val origin = server.url("/").toString().trimEnd('/')
            val url = origin.toHttpUrl()
            jar.saveFromResponse(
                url,
                listOf(
                    Cookie.Builder()
                        .name("agent_team_local")
                        .value("stale-old")
                        .hostOnlyDomain(url.host)
                        .path("/")
                        .expiresAt(System.currentTimeMillis() + 60_000L)
                        .build(),
                ),
            )
            assertTrue(jar.hasSessionCookie(origin))
            client.configure(CenterAddress.parse(origin))
            shadowOf(Looper.getMainLooper()).idle()

            val passwords = fogsong.yoke.data.auth.PanelPasswords(
                org.robolectric.RuntimeEnvironment.getApplication(), origin, FakeCipher())
            assertTrue(passwords.save(null, "saved-pass"))
            val failed = client.login("wrong-pass", rememberIn = passwords)
            assertEquals("saved-pass", passwords.read()?.password)
            assertTrue(failed is LoginResult.Failure)
            assertFalse(jar.hasSessionCookie(origin))

            returnFreshCookie = true
            val ok = client.login("right-pass", rememberIn = passwords)
            assertEquals("right-pass", passwords.read()?.password)
            assertTrue(ok is LoginResult.Success)
            assertTrue(jar.hasSessionCookie(origin))

            client.logout()
            assertEquals("right-pass", passwords.read()?.password)
            assertEquals(1, loggedOutCount.get())
            assertFalse(jar.hasSessionCookie(origin))
        } finally {
            client.close()
            shadowOf(Looper.getMainLooper()).idle()
            server.shutdown()
        }
    }

    // 7. ImageLoader SSRF/cap/logout cache clear + DownloadStore cookie isolation & path traversal
    @Test
    fun imageLoaderBlocksSsrfCapsStreamsAndDownloadStoreIsolatesCookiesAndPaths() {
        val publicResolver: (String) -> Array<InetAddress> = { host ->
            when (host) {
                "cdn.example.com" -> arrayOf(InetAddress.getByName("93.184.216.34"))
                "rebind.example.com" -> arrayOf(InetAddress.getByName("127.0.0.1"))
                else -> emptyArray()
            }
        }
        val center = "http://127.0.0.1:9800"
        assertEquals(ImageFetchPolicy.CENTER_AUTH, classifyImageUrl("$center/uploads/a.png", center, publicResolver))
        assertEquals(ImageFetchPolicy.BLOCKED, classifyImageUrl("http://127.0.0.1:9999/secret", center, publicResolver))
        assertEquals(ImageFetchPolicy.BLOCKED, classifyImageUrl("http://192.168.1.5/a.png", center, publicResolver))
        assertEquals(ImageFetchPolicy.BLOCKED, classifyImageUrl("https://10.0.0.1/a.png", center, publicResolver))
        assertEquals(ImageFetchPolicy.BLOCKED, classifyImageUrl("https://169.254.169.254/meta", center, publicResolver))
        assertEquals(ImageFetchPolicy.BLOCKED, classifyImageUrl("https://localhost/a.png", center, publicResolver))
        assertEquals(ImageFetchPolicy.BLOCKED, classifyImageUrl("https://[::ffff:127.0.0.1]/a.png", center, publicResolver))
        assertEquals(ImageFetchPolicy.BLOCKED, classifyImageUrl("https://[fc00::1]/a.png", center, publicResolver))
        assertEquals(ImageFetchPolicy.BLOCKED, classifyImageUrl("http://cdn.example.com/a.png", center, publicResolver))
        assertEquals(ImageFetchPolicy.BLOCKED, classifyImageUrl("https://rebind.example.com/a.png", center, publicResolver))
        assertEquals(ImageFetchPolicy.PUBLIC_NO_COOKIE, classifyImageUrl("https://cdn.example.com/a.png", center, publicResolver))

        // Streaming byte cap
        assertEquals(4, readBoundedBytes(ByteArrayInputStream(byteArrayOf(1, 2, 3, 4)), 4).size)
        val overflowed = runCatching {
            readBoundedBytes(ByteArrayInputStream(byteArrayOf(1, 2, 3, 4, 5)), 4)
        }.exceptionOrNull()
        assertTrue(overflowed is IOException)

        // ImageLoader clearCache deletes cached files
        val ctx = RuntimeEnvironment.getApplication()
        val loader = ImageLoader(ctx, { OkHttpClient() }, { center }, resolver = publicResolver)
        val cacheDir = File(ctx.cacheDir, "arteam_images").apply { mkdirs() }
        val dummy = File(cacheDir, "deadbeef").apply { writeText("cached") }
        assertTrue(dummy.exists())
        loader.clearCache()
        assertFalse(dummy.exists())

        // DownloadStore cross-origin uses publicHttpClient (no Center CookieJar) + path traversal guard
        var stored: String? = null
        val jar = CenterCookieJar({ stored }, { stored = it }, FakeCipher())
        val centerUrl = center.toHttpUrl()
        jar.saveFromResponse(
            centerUrl,
            listOf(
                Cookie.Builder()
                    .name("agent_team_local")
                    .value("super-secret")
                    .hostOnlyDomain("127.0.0.1")
                    .path("/")
                    .expiresAt(System.currentTimeMillis() + 60_000L)
                    .build(),
            ),
        )
        val authCalls = AtomicInteger(0)
        val publicCalls = AtomicInteger(0)
        var publicSawCookieHeader: String? = null
        val authClient = OkHttpClient.Builder()
            .cookieJar(jar)
            .addInterceptor { chain ->
                authCalls.incrementAndGet()
                Response.Builder()
                    .request(chain.request())
                    .protocol(Protocol.HTTP_1_1)
                    .code(500)
                    .message("auth client must not be called")
                    .body("".toResponseBody("text/plain".toMediaType()))
                    .build()
            }
            .build()
        val publicClient = OkHttpClient.Builder()
            .cookieJar(CookieJar.NO_COOKIES)
            .addInterceptor { chain ->
                publicCalls.incrementAndGet()
                publicSawCookieHeader = chain.request().header("Cookie")
                Response.Builder()
                    .request(chain.request())
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .header("Content-Type", "text/plain")
                    .header("Set-Cookie", "agent_team_local=poisoned; Path=/")
                    .body("public payload".toResponseBody("text/plain".toMediaType()))
                    .build()
            }
            .build()

        val tempDir = File(ctx.cacheDir, "dl-sec-${System.nanoTime()}").apply { mkdirs() }
        val outsideFile = File(ctx.cacheDir, "outside-secret-${System.nanoTime()}.txt").apply { writeText("keep-me") }
        val store = DownloadStore(
            context = ctx,
            httpClient = { authClient },
            centerOrigin = { center },
            downloadDir = tempDir,
            exportToPublicDownloads = false,
            publicHttpClient = { publicClient },
        )
        try {
            assertNotNull(store.safeDownloadFile(File(tempDir, "ok.txt").absolutePath))
            assertNull(store.safeDownloadFile(File(tempDir, "../${outsideFile.name}").absolutePath))
            assertNull(store.safeDownloadFile(outsideFile.absolutePath))
            assertNull(store.safeDownloadFile(File(tempDir.parentFile, "${tempDir.name}_evil/a.txt").absolutePath))

            val entry = store.enqueue("https://files.example.com/report.txt", suggestedName = "report.txt")
            awaitCondition {
                val cur = store.entries.value.firstOrNull { it.id == entry.id }
                cur?.status == DownloadStatus.COMPLETED || cur?.status == DownloadStatus.FAILED
            }
            val done = store.entries.value.first { it.id == entry.id }
            assertEquals(DownloadStatus.COMPLETED, done.status)
            assertEquals(0, authCalls.get())
            assertEquals(1, publicCalls.get())
            assertNull(publicSawCookieHeader)
            assertEquals("agent_team_local=super-secret", jar.cookieHeader(center))
            store.delete(done.id, deleteFile = true)
        } finally {
            store.close()
            tempDir.deleteRecursively()
            outsideFile.delete()
        }

        // Verify SQLite row with traversal local_path is stripped on readAll() and never deleted
        val dbFile = ctx.getDatabasePath("arteam_downloads.db")
        val guardFile = File(ctx.cacheDir, "outside-db-${System.nanoTime()}.txt").apply { writeText("do-not-delete") }
        val dir2 = File(ctx.cacheDir, "dl-sec2-${System.nanoTime()}").apply { mkdirs() }
        val rowId = "traversal-row-${System.nanoTime()}"
        SQLiteDatabase.openOrCreateDatabase(dbFile, null).use { db ->
            val values = ContentValues().apply {
                put("id", rowId)
                put("file_name", "evil.txt")
                put("mime_type", "text/plain")
                put("url", "https://files.example.com/evil.txt")
                put("source_label", "")
                put("total_bytes", 13L)
                put("downloaded_bytes", 13L)
                put("status", DownloadStatus.COMPLETED.wire)
                put("local_path", File(dir2, "../${guardFile.name}").absolutePath)
                put("created_at", 1L)
                put("updated_at", 1L)
            }
            db.insert("downloads", null, values)
        }
        val reloaded = DownloadStore(
            context = ctx,
            httpClient = { authClient },
            centerOrigin = { center },
            downloadDir = dir2,
            exportToPublicDownloads = false,
            publicHttpClient = { publicClient },
        )
        try {
            val loadedRow = reloaded.entries.value.firstOrNull { it.id == rowId }
            assertNotNull(loadedRow)
            assertNull(loadedRow!!.localPath)
            reloaded.delete(rowId, deleteFile = true)
            assertTrue(guardFile.exists())
        } finally {
            reloaded.close()
            dir2.deleteRecursively()
            guardFile.delete()
        }
    }

    // 8. Configured secret fields (orig = true Boolean) cleared back to blank must not emit null in PATCH
    @Test
    fun configuredSecretClearedToBlankOmitsKeyFromPatchChanges() {
        val secretEdits = LinkedHashMap<String, Any?>()
        fogsong.yoke.ui.screens.settings.applyRemoteSettingEdit(secretEdits, "api_key", "sk-temp", orig = true)
        assertEquals("sk-temp", secretEdits["api_key"])

        // Backspacing back to blank removes the edit instead of sending null
        fogsong.yoke.ui.screens.settings.applyRemoteSettingEdit(secretEdits, "api_key", null, orig = true)
        assertTrue(secretEdits.isEmpty())
        val emptyChanges = fogsong.yoke.ui.screens.settings.buildRemoteSettingsChanges(
            edits = mapOf("cursor\u0000" to secretEdits),
            deletions = emptyMap(),
            additions = emptyMap(),
        )
        assertEquals(0, emptyChanges.length())

        // Non-secret string fields can still be cleared by sending JSON null
        val textEdits = LinkedHashMap<String, Any?>()
        fogsong.yoke.ui.screens.settings.applyRemoteSettingEdit(textEdits, "base_url", null, orig = "https://old.example")
        val textChanges = fogsong.yoke.ui.screens.settings.buildRemoteSettingsChanges(
            edits = mapOf("providers\u0000custom" to textEdits),
            deletions = emptyMap(),
            additions = emptyMap(),
        )
        assertEquals(1, textChanges.length())
        assertTrue(textChanges.getJSONObject(0).getJSONObject("values").isNull("base_url"))
    }
}
