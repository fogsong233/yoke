package com.arteam.node

import java.io.File
import java.net.Socket
import java.net.URI
import java.nio.file.Files
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class LocalMcpServerTest {
    @get:Rule
    val temp = TemporaryFolder()

    private open class Driver : ComputerUse {
        var dispatched = 0
        var options: AndroidSnapshotOptions? = null
        override fun snapshot(options: AndroidSnapshotOptions, call: AiControlCall): CompletableFuture<AndroidSnapshot> {
            check(call.allowed())
            this.options = options
            return CompletableFuture.completedFuture(AndroidSnapshot(json("nodes" to jsonArray(emptyList())),
                byteArrayOf(1, 2, 3).takeIf { options.screenshot }))
        }

        override fun act(action: ScreenAction, call: AiControlCall): CompletableFuture<Boolean> {
            val executable = call.allowed()
            if (executable) dispatched++
            return CompletableFuture.completedFuture(executable)
        }

        override fun listApps(query: String?, call: AiControlCall) = CompletableFuture.completedFuture(json("query" to query))

        override fun launchApp(packageName: String?, appName: String?, call: AiControlCall) =
            CompletableFuture.completedFuture(json("packageName" to packageName, "appName" to appName))
    }

    private class Access(private val live: (LeasePermit) -> Boolean) : AiToolAccess {
        var lastTool: AiToolIntent? = null
        override fun <T> run(
            turn: AiControlTurn, tool: AiToolIntent, active: () -> Boolean, execute: (AiControlCall) -> CompletableFuture<T>,
        ): CompletableFuture<T> {
            lastTool = tool
            val permit = checkNotNull(turn.legacyPermit) { "No lease in this test" }
            return execute(AiControlCall(permit, { active() && live(permit) }) { _, _ -> })
        }
    }

    private fun turn(permit: LeasePermit) = AiControlTurn(AiControlSession(permit.owner, "session", "workspace"), permit)

    @Test fun readsSharedStorageStrictlyWithinCanonicalRootAndChecksAllFilesAccess() {
        val storageRoot = temp.newFolder("shared-storage")
        val docs = File(storageRoot, "Documents").apply { mkdirs() }
        val note = File(docs, "note.txt").apply { writeText("hello storage") }
        val privateSecret = temp.newFile("auth.json").apply { writeText("top-secret-token") }

        var granted = true
        val documents = ScopedDocuments({ storageRoot }, { granted })

        val rootEntries = documents.list("").getJSONArray("entries")
        assertEquals("Documents", rootEntries.getJSONObject(0).getString("name"))
        assertTrue(rootEntries.getJSONObject(0).getBoolean("directory"))
        assertEquals("hello storage", documents.read("Documents/note.txt").getString("data"))
        assertEquals("utf-8", documents.read("Documents/note.txt").getString("encoding"))

        for (path in listOf(
            "/Documents/note.txt", "../auth.json", "Documents/../../auth.json", "Documents//note.txt",
            "Documents\\note.txt", "%2e%2e/auth.json", "content://provider/note.txt", "Documents/.", "Documents/",
        )) {
            assertThrows(path, IllegalArgumentException::class.java) { documents.read(path) }
        }

        // Symlink pointing outside shared storage root (e.g. to app private auth.json) must be rejected if OS supports symlinks.
        val linkFile = File(docs, "escape.json")
        val linkCreated = runCatching { Files.createSymbolicLink(linkFile.toPath(), privateSecret.toPath()) }.isSuccess
        if (linkCreated) {
            assertThrows(IllegalArgumentException::class.java) { documents.read("Documents/escape.json") }
            val listedNames = (0 until documents.list("Documents").getJSONArray("entries").length())
                .map { documents.list("Documents").getJSONArray("entries").getJSONObject(it).getString("name") }
            assertFalse("Escaping symlink must not appear in list", "escape.json" in listedNames)
        }

        granted = false
        assertThrows(IllegalStateException::class.java) { documents.read("Documents/note.txt") }
        assertThrows(IllegalStateException::class.java) { documents.list("") }
        assertTrue(note.exists())
    }

    @Test fun enforcesReadSizeLimitAndSupportsBinaryFiles() {
        val storageRoot = temp.newFolder("shared-bin")
        val bin = File(storageRoot, "data.bin").apply { writeBytes(byteArrayOf(0, 0xff.toByte(), 1)) }
        val huge = File(storageRoot, "huge.bin").apply { writeBytes(ByteArray(ScopedDocuments.MAX_BYTES + 1)) }
        val documents = ScopedDocuments({ storageRoot }, { true })

        val result = documents.read(bin.name)
        assertEquals("base64", result.getString("encoding"))
        assertEquals(3, result.getInt("size"))
        assertThrows(IllegalArgumentException::class.java) { documents.read(huge.name) }
    }

    @Test fun shellRunsInsideTheSelectedWorkspaceAndReturnsExitStatus() {
        val root = temp.newFolder("command")
        val windows = File.separatorChar == '\\'
        val runner = AndroidShell(root, System.getenv() + ("WORKSPACE_TEST" to "ok"),
            if (windows) "sh.exe" else "/bin/sh")
        val result = runner.run("printf %s \"${'$'}WORKSPACE_TEST\" > result.txt; printf output; exit 7") { true }
        assertEquals(7, result.getInt("exitCode"))
        assertEquals("output", result.getString("output"))
        assertEquals("ok", File(root, "result.txt").readText())
        assertThrows(IllegalStateException::class.java) { runner.run("exit 0") { false } }
    }

    @Test fun toolsAuthenticateAndKeepFileAccessSeparateFromAiControl() {
        val storageRoot = temp.newFolder("mcp-storage")
        File(storageRoot, "readme.txt").writeText("ok")
        var now = 10L
        var active = true
        val leases = ControlLeases({ now })
        val driver = Driver()
        val documents = ScopedDocuments({ storageRoot }, { true })
        val action = json("action" to "tap", "x" to 10, "y" to 20, "intent" to "Tap a button")
        LocalMcpServer(driver, documents, ToolScope(null) { active }).use { mcp ->
            assertTrue(call(mcp, "android_act", action).getBoolean("isError"))
            assertEquals(0, driver.dispatched)
            assertFalse(call(mcp, "android_files_list", json()).optBoolean("isError"))
            val write = json("path" to "script.py", "text" to "print(42)")
            assertFalse(call(mcp, "android_files_write", write).optBoolean("isError"))
            assertEquals("print(42)", File(storageRoot, "script.py").readText())
            assertTrue(call(mcp, "android_files_write", write.put("path", "../script.py")).getBoolean("isError"))
            assertTrue(call(mcp, "android_snapshot", json("intent" to "See the screen")).optBoolean("isError"))
        }
        val permit = leases.grant("doc", LeaseHolder.AI, "workspace", 10L).permit
        LocalMcpServer(driver, documents, ToolScope(turn(permit)) { active }, control = Access(leases::live)).use { mcp ->
            assertFalse(call(mcp, "android_act", action).optBoolean("isError"))
            assertEquals(1, driver.dispatched)
            now = 20L
            assertTrue(call(mcp, "android_act", action).getBoolean("isError"))
            leases.grant("doc", LeaseHolder.AI, "workspace", 10L)
            assertTrue(call(mcp, "android_act", action).getBoolean("isError"))
            active = false
            assertTrue(call(mcp, "android_files_list", json()).getBoolean("isError"))
            assertEquals(1, driver.dispatched)
        }
    }

    @Test fun phoneApprovalCanArriveAfterTheTurnStartsAndIsCheckedOnEveryCall() {
        var now = 10L
        val leases = ControlLeases({ now })
        val driver = Driver(leases)
        val scope = ToolScope({ leases.forTurn("center", "weather") }) { true }
        val action = json("action" to "tap", "x" to 10, "y" to 20)
        LocalMcpServer(driver, ScopedDocuments({ null }, { false }), scope, liveLease = leases::live).use { mcp ->
            fun denied() = call(mcp, "android_snapshot", json()).optBoolean("isError")
            assertTrue(denied())
            leases.grant("center", LeaseHolder.AI, "different", 1000)
            assertTrue(denied())
            leases.revoke()
            leases.grant("center", LeaseHolder.AI, "weather", 1000)
            assertFalse(denied())
            assertFalse(call(mcp, "android_act", action).optBoolean("isError"))
            now += 1000
            assertTrue(denied())
            leases.grant("center", LeaseHolder.HUMAN, null, 1000)
            assertTrue(denied())
            leases.revoke()
            assertTrue(call(mcp, "android_act", action).optBoolean("isError"))
            assertEquals(1, driver.dispatched)
        }
    }

    @Test fun remoteMcpCannotReadAScreenAfterRevocationOrInvokeToolsAcrossGrants() {
        val leases = ControlLeases({ 1L })
        val driver = Driver()
        val permit = leases.grant("center", LeaseHolder.AI, "workspace", 1000).permit
        var active = true
        val scope = ToolScope(turn(permit)) { active }
        val documents = ScopedDocuments({ null }, { false })
        val tools = json("tools" to jsonArray(listOf(json("name" to "current_task", "schema" to json("type" to "object")))))
        var calls = 0
        val grant = PanelGrant("agent", tools, false, { active }) { method, payload, valid ->
            check(method == "tool" && valid() && payload.string("id") == "agent")
            calls++
            CompletableFuture.completedFuture("task")
        }
        val observe = json("intent" to "Read the current screen")
        LocalMcpServer(driver, documents, scope, control = Access(leases::live)).use { android ->
            LocalMcpServer(driver, documents, scope, panel = grant).use { panel ->
                assertNotEquals(android.endpoint.token, panel.endpoint.token)
                assertTrue(call(panel, "android_snapshot", observe).getBoolean("isError"))
                assertTrue(call(android, "current_task", json()).getBoolean("isError"))
                assertFalse(call(android, "android_snapshot", observe).optBoolean("isError"))
                leases.revoke()
                assertTrue(call(android, "android_snapshot", observe).getBoolean("isError"))
                assertFalse(call(panel, "current_task", json()).optBoolean("isError"))
                active = false
                assertTrue(call(panel, "current_task", json()).getBoolean("isError"))
                assertEquals(1, calls)
            }
        }
    }

    @Test fun mcpHttpRequiresBearerAndRejectsBrowserOrigins() {
        LocalMcpServer(Driver(), ScopedDocuments({ null }, { false }), ToolScope(null) { true }).use { mcp ->
            val request = json("jsonrpc" to "2.0", "id" to 1, "method" to "initialize",
                "params" to json("protocolVersion" to "2025-03-26")).toString()
            assertTrue(http(mcp, request, "").contains("401 Unauthorized"))
            val authorization = "Authorization: Bearer ${mcp.endpoint.token}\r\n"
            assertTrue(http(mcp, request, authorization + "Origin: https://foreign.test\r\n").contains("403 Forbidden"))
            val accepted = http(mcp, request, authorization)
            assertTrue(accepted.startsWith("HTTP/1.1 200 OK"))
            val response = JSONObject(accepted.substringAfter("\r\n\r\n"))
            assertEquals("2025-03-26", response.getJSONObject("result").getString("protocolVersion"))
            assertEquals(1, response.getInt("id"))
            val notification = json("jsonrpc" to "2.0", "method" to "notifications/initialized")
            assertTrue(http(mcp, notification.toString(), authorization).contains("202 Accepted"))
        }
    }

    @Test fun timedOutActionLosesPermissionEvenIfItsTurnIsStillActive() {
        var gate: (() -> Boolean)? = null
        val pendingAction = CompletableFuture<Boolean>()
        val driver = object : Driver() {
            override fun act(action: ScreenAction, call: AiControlCall): CompletableFuture<Boolean> {
                gate = call.allowed
                return pendingAction
            }
        }
        val permit = LeasePermit("page", "id", LeaseHolder.AI)
        LocalMcpServer(driver, ScopedDocuments({ null }, { false }), ToolScope(turn(permit)) { true },
            callTimeoutMs = 25, control = Access { true }).use { mcp ->
            assertTrue(call(mcp, "android_act", json("intent" to "Tap", "action" to "tap", "x" to 1, "y" to 1)).getBoolean("isError"))
            assertFalse(requireNotNull(gate).invoke())
            assertTrue(pendingAction.isCancelled)
        }
    }

    @Test fun controlSchemaRequiresIntentAndSnapshotsDefaultToAnImageAndTree() {
        val driver = Driver()
        val access = Access { true }
        val permit = LeasePermit("page", "id", LeaseHolder.AI)
        LocalMcpServer(driver, ScopedDocuments({ null }, { false }), ToolScope(turn(permit)) { true }, control = access).use { mcp ->
            val schemas = mcp.respond(json("jsonrpc" to "2.0", "id" to 1, "method" to "tools/list"))!!
                .getJSONObject("result").getJSONArray("tools")
            val args = mapOf(
                "android_snapshot" to json(), "android_act" to json("action" to "wait", "durationMs" to 1),
                "android_list_apps" to json("query" to "Maps"), "android_launch_app" to json("appName" to "Maps"),
            )
            for ((tool, input) in args) {
                val schema = (0 until schemas.length()).map(schemas::getJSONObject).single { it.string("name") == tool }
                assertTrue(schema.getJSONObject("inputSchema").getJSONArray("required").toString().contains("\"intent\""))
                assertTrue(call(mcp, tool, input).getJSONArray("content").getJSONObject(0).getString("text").contains("intent"))
            }
            assertNull(access.lastTool)
            val intent = "Find Maps"
            for ((tool, input) in args) assertFalse(call(mcp, tool, input.put("intent", intent)).optBoolean("isError"))
            assertEquals(intent, access.lastTool?.intent)
            val image = call(mcp, "android_snapshot", args.getValue("android_snapshot")).getJSONArray("content")
            assertEquals("image/jpeg", image.getJSONObject(1).string("mimeType"))
            assertEquals("AQID", image.getJSONObject(1).string("data"))
            assertEquals(AndroidSnapshotOptions(), driver.options)
            val textOnly = call(mcp, "android_snapshot", json(
                "intent" to intent, "screenshot" to false, "includeTree" to false, "maxWidth" to 480,
            ))
            assertEquals(1, textOnly.getJSONArray("content").length())
            assertEquals(AndroidSnapshotOptions(false, false, false, 480), driver.options)
        }
    }

    @Test fun cancelledMcpRequestReleasesTheBlockedToolFromAnotherConnection() {
        val entered = CountDownLatch(1)
        val pending = CompletableFuture<Boolean>()
        val driver = object : Driver() {
            override fun act(action: ScreenAction, call: AiControlCall): CompletableFuture<Boolean> {
                entered.countDown()
                return pending
            }
        }
        val permit = LeasePermit("page", "id", LeaseHolder.AI)
        LocalMcpServer(driver, ScopedDocuments({ null }, { false }), ToolScope(turn(permit)) { true },
            control = Access { true }).use { mcp ->
            val auth = "Authorization: Bearer ${mcp.endpoint.token}\r\n"
            val payload = json("jsonrpc" to "2.0", "id" to 7, "method" to "tools/call",
                "params" to json("name" to "android_act", "arguments" to json("intent" to "Wait", "action" to "wait", "durationMs" to 1)))
            val waiting = CompletableFuture.supplyAsync { http(mcp, payload.toString(), auth) }
            assertTrue(entered.await(2, TimeUnit.SECONDS))
            val cancel = json("jsonrpc" to "2.0", "method" to "notifications/cancelled",
                "params" to json("requestId" to 7))
            assertTrue(http(mcp, cancel.toString(), auth).contains("202 Accepted"))
            assertTrue(waiting.get(2, TimeUnit.SECONDS).contains("was cancelled"))
            assertTrue(pending.isCancelled)
        }
    }

    @Test fun aClosedMcpSocketCancelsThePhoneRequest() {
        val entered = CountDownLatch(1)
        val cancelled = CountDownLatch(1)
        val pending = CompletableFuture<Boolean>().apply { whenComplete { _, _ -> cancelled.countDown() } }
        val driver = object : Driver() {
            override fun act(action: ScreenAction, call: AiControlCall): CompletableFuture<Boolean> {
                entered.countDown()
                return pending
            }
        }
        val permit = LeasePermit("page", "id", LeaseHolder.AI)
        LocalMcpServer(driver, ScopedDocuments({ null }, { false }), ToolScope(turn(permit)) { true },
            control = Access { true }).use { mcp ->
            val endpoint = URI(mcp.endpoint.url)
            Socket("127.0.0.1", endpoint.port).use { socket ->
                val body = json("jsonrpc" to "2.0", "id" to 1, "method" to "tools/call",
                    "params" to json("name" to "android_act", "arguments" to json("intent" to "Wait", "action" to "wait", "durationMs" to 1)))
                    .toString()
                sendHttp(socket, endpoint.rawAuthority, body, "Authorization: Bearer ${mcp.endpoint.token}\r\n")
                assertTrue(entered.await(2, TimeUnit.SECONDS))
            }
            assertTrue(cancelled.await(2, TimeUnit.SECONDS))
            assertTrue(pending.isCancelled)
        }
    }

    private fun call(mcp: LocalMcpServer, tool: String, args: JSONObject) = requireNotNull(mcp.respond(
        json("jsonrpc" to "2.0", "id" to 2, "method" to "tools/call", "params" to json("name" to tool, "arguments" to args))
    )).getJSONObject("result")

    private fun http(server: LocalMcpServer, json: String, headers: String): String {
        val endpoint = URI(server.endpoint.url)
        return Socket("127.0.0.1", endpoint.port).use {
            it.soTimeout = 3_000
            sendHttp(it, endpoint.rawAuthority, json, headers)
            it.getInputStream().readBytes().toString(Charsets.UTF_8)
        }
    }

    private fun sendHttp(socket: Socket, authority: String, body: String, headers: String) {
        socket.getOutputStream().write(("POST /mcp HTTP/1.1\r\nHost: $authority\r\n" +
            "${headers}Content-Type: application/json\r\nContent-Length: ${body.toByteArray().size}\r\n\r\n$body").toByteArray())
    }
}
