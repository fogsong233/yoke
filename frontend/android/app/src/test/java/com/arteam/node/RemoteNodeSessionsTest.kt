package com.arteam.node

import java.io.File
import java.nio.file.Files
import java.nio.file.attribute.PosixFilePermissions
import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class RemoteNodeSessionsTest {
    @get:Rule val temp = TemporaryFolder()
    private val queue = LinkedBlockingQueue<() -> Unit>()
    private val events = mutableListOf<JSONObject>()
    private val servers = LinkedBlockingQueue<Server>()
    private val granted = LeasePermit("center", "permit", LeaseHolder.AI)
    @Volatile private var approved = true
    private var online = true
    private val calls = mutableListOf<JSONObject>()
    private val quota = mutableListOf<JSONObject>()
    private val sessions by lazy {
        val storage = AndroidWorkspaces(temp.root, { temp.root }, { false }, { CodexSelection() }, { it(CodexSelection()) })
        RemoteNodeSessions(storage, temp.root, { queue.add(it) }, { launch ->
            Server(launch).also { servers.add(it) }
        }, events::add, { method, payload, valid ->
            check(method == "tool" && valid())
            calls.add(payload)
            CompletableFuture.completedFuture("ok")
        }, { online }, { granted.takeIf { _ -> approved && it == "permitted" } }, { CodexSelection("gpt-6.3-astra", "medium") },
            {}, quota::add)
    }

    @After fun close() = sessions.disconnect()

    private class Server(val launch: RemoteLaunch) : RemoteRuntime {
        @Volatile var closed = false
        @Volatile var thread = "thread"
        val requests = LinkedBlockingQueue<Pair<String, JSONObject>>()
        override fun initialize() {}
        override fun close() { closed = true }
        override fun awaitStop() {}
        override fun request(method: String, params: JSONObject): JSONObject {
            requests.add(method to params)
            if (method == "thread/resume") thread = params.getString("threadId")
            if (method.startsWith("thread/")) return json("thread" to json("id" to thread),
                "approvalPolicy" to "never", "sandbox" to json("type" to "dangerFullAccess"))
            return json("turn" to json("id" to "turn"))
        }

        fun take(method: String): JSONObject {
            val request = requireNotNull(requests.poll(3, TimeUnit.SECONDS))
            assertEquals(method, request.first)
            return request.second
        }

        fun event(method: String, params: JSONObject = json()) {
            if (!params.has("threadId")) params.put("threadId", thread)
            launch.notify(RpcFrame.Notification(method, params))
        }

        fun complete(status: String = "completed") = event("turn/completed",
            json("turn" to json("status" to status, "id" to "turn")))
    }

    private fun receive() = requireNotNull(queue.poll(4, TimeUnit.SECONDS)).invoke()
    private fun drain() { while (queue.isNotEmpty()) receive() }
    private fun waitIdle() {
        while (sessions.busy) receive()
        drain()
    }
    private fun restore(id: String, task: Boolean = false, method: String = if (task) "restore_task" else "restore") {
        val state = json("sessionId" to null, "config" to json("task" to task, "cwd" to "~/", "providerEnv" to json("key" to "secret")),
            "usage" to json())
        sessions.handle(method, json("id" to id, "workspaceId" to id, "state" to state)) { _, error -> assertNull(error) }
    }

    private fun action(id: String, name: String, vararg args: Any?): Any? {
        val payload = json("id" to id, "action" to name, "args" to JSONArray().apply { args.forEach { put(it ?: JSONObject.NULL) } })
        var answer: Any? = null
        var called = false
        sessions.handle("action", payload) { value, error -> assertNull(error); answer = value; called = true }
        while (!called) receive()
        return answer
    }

    private fun send(id: String, text: String = "hello", files: JSONObject = json()): Server {
        action(id, "send", text, files, 7)
        return requireNotNull(servers.poll(3, TimeUnit.SECONDS))
    }

    private fun streamEvents() = events.filter { it.string("name") == "event" }.map { it.getJSONArray("args").getJSONObject(0) }

    @Test fun malformedSendNeverReservesAnExecutionSlot() {
        restore("bad")
        assertThrows(IllegalArgumentException::class.java) { action("bad", "send", null, null, 1) }
        assertFalse(sessions.busy)
        assertTrue(events.isEmpty())
        val server = send("bad")
        val params = server.take("thread/start")
        assertEquals(server.launch.directory.absolutePath, params.getString("cwd"))
        action("bad", "abort")
    }

    @Test fun sessionsAreIsolatedAndAbortDestroyAndDisconnectInvalidateEvenLateEvents() {
        restore("permitted")
        restore("other")
        restore("restricted", true)
        val one = send("permitted")
        val two = send("other")
        val three = send("restricted")
        one.take("thread/start")
        two.take("thread/start")
        three.take("thread/start")
        assertEquals(granted, one.launch.scope.turn?.legacyPermit)
        assertNull(two.launch.scope.turn?.legacyPermit)
        assertNull(three.launch.scope.turn?.legacyPermit)
        assertEquals("restricted", three.launch.scope.turn?.session?.workspaceId)
        assertNotNull(three.launch.taskHome)
        action("permitted", "abort", "restart")
        assertTrue(one.closed)
        assertFalse(one.launch.scope.active())
        one.complete()
        sessions.handle("destroy", json("id" to "other")) { _, _ -> }
        assertTrue(two.closed)
        assertThrows(IllegalArgumentException::class.java) { action("other", "send") }
        assertTrue(sessions.busy)
        online = false
        assertFalse(three.launch.scope.active())
        sessions.disconnect()
        assertTrue(three.closed)
        assertFalse(sessions.busy)
        three.complete()
        drain()
        assertTrue(streamEvents().isEmpty())
    }

    @Test fun activeTaskSeesApprovalAndRevocationWithoutStartingANewTurn() {
        approved = false
        restore("permitted", true)
        val runtime = send("permitted")
        runtime.take("thread/start")
        val scope = runtime.launch.scope
        assertNull(scope.permit)
        approved = true
        assertEquals(granted, scope.permit)
        approved = false
        assertNull(scope.permit)
        sessions.disconnect()
        approved = true
        assertNull(scope.permit)
    }

    @Test fun taskUsesTheWorkspaceControlPermit() {
        restore("permitted", true)
        val runtime = send("permitted")
        runtime.take("thread/start")
        assertEquals(granted, runtime.launch.scope.turn?.legacyPermit)
        assertNotEquals(runtime.launch.taskHome, runtime.launch.directory)
        sessions.disconnect()
    }

    @Test fun restrictedSessionsRejectWorkspaceRestoreAndCrossScopeTools() {
        assertThrows(IllegalArgumentException::class.java) { restore("chat", true, "restore") }
        assertThrows(IllegalArgumentException::class.java) { restore("lead", false, "restore_task") }
        restore("chat", true)
        val tools = json("tools" to jsonArray(listOf("start_session", "list_tasks").map { json("name" to it, "schema" to json()) }))
        action("chat", "tools", tools)
        val server = send("chat")
        val panel = requireNotNull(server.launch.panel)
        assertEquals(1, panel.schema.length())
        assertThrows(IllegalStateException::class.java) { panel.invoke("start_session", json()) }
        assertEquals("ok", panel.invoke("list_tasks", json()))
        assertEquals("chat", calls.single().string("id"))
        action("chat", "tools", null)
        action("chat", "tools", JSONObject(tools.toString()))
        assertThrows(IllegalStateException::class.java) { panel.invoke("list_tasks", json()) }
    }

    @Test fun attachmentsAreTurnScopedAndCannotOverwriteAnExistingFile() {
        val name = "123-test.png"
        val source = "D:\\uploads\\$name"
        val original = temp.newFile(name).apply { writeText("original") }
        restore("one")
        val server = send("one", "$source\n$source", json(source to "aGk="))
        server.take("thread/start")
        val input = server.take("turn/start").getJSONArray("input")
        val dest = File(input.getJSONObject(1).getString("path"))
        assertEquals("hi", dest.readText())
        assertEquals("original", original.readText())
        assertEquals("${dest.path}\n${dest.path}", input.getJSONObject(0).string("text"))
        if (File.separatorChar == '/') assertEquals("rw-------", PosixFilePermissions.toString(Files.getPosixFilePermissions(dest.toPath())))
        server.complete()
        waitIdle()
        repeat(100) { if (dest.exists()) Thread.sleep(5) }
        assertFalse(dest.exists())
        assertThrows(IllegalArgumentException::class.java) { TurnUploads(temp.root).prompt("", json("../auth.json" to "aGk=")) }
    }

    @Test fun mapsTextThinkingToolsUsageAndLimitsAndPublishesFinalIdleStateOnce() {
        restore("one")
        action("one", "sessionId", "existing")
        action("one", "usage", json("turns" to 9))
        action("one", "model", "gpt-6.3-astra[1m]", "high", false)
        action("one", "fast", true)
        action("one", "goal", "review")
        action("one", "effort", "medium")
        val server = send("one")
        val resume = server.take("thread/resume")
        assertEquals("existing", resume.string("threadId"))
        assertEquals(872000, resume.getJSONObject("config").getInt("model_context_window"))
        val turn = server.take("turn/start")
        assertEquals("gpt-6.3-astra", turn.string("model"))
        assertEquals("medium", turn.string("effort"))
        assertEquals("priority", turn.string("serviceTier"))
        server.event("turn/started", json("turn" to json("id" to "turn")))
        server.event("item/agentMessage/delta", json("threadId" to "other", "delta" to "wrong"))
        server.event("item/agentMessage/delta", json("turnId" to "other", "delta" to "wrong"))
        server.event("item/reasoning/summaryTextDelta", json("delta" to "plan"))
        server.event("item/completed", json("item" to json("id" to "r", "type" to "reasoning", "summary" to JSONArray().put("plan"))))
        val tool = json("id" to "m", "type" to "mcpToolCall", "server" to "panel", "tool" to "current_task")
        server.event("item/started", json("item" to tool))
        server.event("item/completed", json("item" to JSONObject(tool.toString()).put("status", "completed")))
        server.event("item/agentMessage/delta", json("itemId" to "msg", "delta" to "hello"))
        server.event("item/completed", json("item" to json("id" to "msg", "type" to "agentMessage", "text" to "hello world")))
        server.event("thread/tokenUsage/updated", json("tokenUsage" to json("modelContextWindow" to 1000, "last" to json(
            "inputTokens" to 100, "cachedInputTokens" to 50, "totalTokens" to 200, "reasoningOutputTokens" to 20))))
        server.event("account/rateLimits/updated", json("rateLimits" to json(
            "primary" to json("usedPercent" to 50, "windowDurationMins" to 300, "resetsAt" to 3000))))
        server.complete()
        server.complete()
        waitIdle()
        assertFalse(sessions.busy)
        assertEquals(listOf("thinking_delta", "thinking", "tool_use", "tool_result", "text_delta", "text_delta", "result"),
            streamEvents().map { it.string("kind") })
        assertEquals(" world", streamEvents()[5].string("content"))
        val packet = events.last { it.string("name") == "event" }
        assertEquals(7L, packet.integer("turn"))
        assertFalse(packet.toString().contains("secret"))
        val status = packet.getJSONObject("status")
        assertFalse(status.getBoolean("running"))
        val state = status.getJSONObject("state")
        assertEquals(10, state.getJSONObject("usage").getInt("turns"))
        assertEquals(50, state.getJSONObject("usage").getInt("input_tokens"))
        assertEquals("review", state.getJSONObject("config").string("goal"))
        assertEquals(180, (action("one", "context") as JSONObject).getInt("totalTokens"))
        assertTrue(action("one", "info").toString().contains("five_hour"))
        assertEquals(0.5, quota.single().getJSONObject("fiveHour").getDouble("utilization"), 0.01)
    }

    @Test fun steerIsSettledOnConsumptionAndUnreadSteersAreReturnedBeforeTerminal() {
        restore("one")
        val server = send("one")
        server.take("thread/start")
        server.take("turn/start")
        assertEquals(true, action("one", "steer", "text", "a", json()))
        assertEquals("turn", server.take("turn/steer").string("expectedTurnId"))
        server.event("item/started", json("item" to json("id" to "x", "type" to "userMessage", "clientId" to "a")))
        assertEquals(true, action("one", "steer", "text", "b", json()))
        server.take("turn/steer")
        assertEquals(true, action("one", "interrupt"))
        server.take("turn/interrupt")
        assertEquals(false, action("one", "steer", "late", "c", json()))
        server.complete("interrupted")
        waitIdle()
        assertEquals("a", events.single { it.string("name") == "steered" }.getJSONArray("args").getString(0))
        assertEquals("b", events.single { it.string("name") == "unread" }.getJSONArray("args").getJSONArray(0).getString(0))
        assertTrue(streamEvents().last().getBoolean("interrupted"))
    }

    @Test fun staleAndRetryErrorsCannotEndAnotherTurn() {
        restore("one")
        val server = send("one")
        server.take("thread/start")
        server.take("turn/start")
        server.event("error", json("error" to json("message" to "retry"), "willRetry" to true))
        server.event("error", json("error" to json("message" to "Bearer private", "codexErrorInfo" to "usageLimitExceeded")))
        server.complete("failed")
        waitIdle()
        assertEquals(listOf("retry", "error"), streamEvents().map { it.string("kind") })
        assertTrue(events.any { it.string("name") == "rateLimit" })
        assertFalse(streamEvents().last().toString().contains("private"))
        val next = send("one")
        server.launch.exited()
        drain()
        assertTrue(sessions.busy)
        next.launch.exited()
        waitIdle()
        assertFalse(sessions.busy)
    }

    @Test fun registrationDefersRestoresAndToolGrantsAndKeepsRpcTypes() {
        val channel = CenterChannel()
        channel.open()
        fun cap() = centerCapabilities(CodexSelection())
        assertTrue(cap().getBoolean("taskChat"))
        channel.receive(json("epoch" to UUID.randomUUID().toString(), "received" to 0), ::cap)
        channel.receive(json("seq" to 1, "method" to "restore_task", "payload" to json()), ::cap)
        channel.receive(json("seq" to 2, "method" to "action", "payload" to json("action" to "tools")), ::cap)
        channel.receive(json("seq" to 3, "method" to "surface_watch"), ::cap)
        assertEquals(listOf("restore_task", "action"), channel.receive(json("ack" to 1), ::cap).restores.map { it.method })
        val id = UUID.randomUUID().toString()
        assertTrue(channel.reply(id, true, null).getBoolean("payload"))
        assertEquals(0, channel.reply(id, JSONArray(), null).getJSONArray("payload").length())
        val response = json("seq" to 4, "id" to id, "payload" to "ok")
        assertEquals("ok", channel.receive(response, ::cap).response?.string("payload"))
        assertNull(channel.receive(response, ::cap).response)
    }
}
