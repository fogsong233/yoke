package com.arteam.node

import java.io.File
import java.net.Socket
import java.net.URI
import java.nio.file.Files
import java.util.concurrent.CompletableFuture
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class LocalMcpServerTest {
    @get:Rule
    val temp = TemporaryFolder()

    private class Driver(private val leases: ControlLeases) : ComputerUse {
        var attempts = 0
        var dispatched = 0
        override fun snapshot(screenshot: Boolean, allowed: () -> Boolean) =
            CompletableFuture.completedFuture(AndroidSnapshot(json("nodes" to jsonArray(emptyList()))))

        override fun act(permit: LeasePermit, action: ScreenAction, allowed: () -> Boolean): CompletableFuture<Boolean> {
            attempts++
            val executable = leases.permits(permit) && allowed()
            if (executable) dispatched++
            return CompletableFuture.completedFuture(executable)
        }
    }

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
        val driver = Driver(leases)
        val documents = ScopedDocuments({ storageRoot }, { true })
        val action = json("action" to "tap", "x" to 10, "y" to 20)
        LocalMcpServer(driver, documents, ToolScope(null) { active }).use { mcp ->
            assertTrue(call(mcp, "android_act", action).getBoolean("isError"))
            assertEquals(0, driver.attempts)
            assertFalse(call(mcp, "android_files_list", json()).optBoolean("isError"))
            val write = json("path" to "script.py", "text" to "print(42)")
            assertFalse(call(mcp, "android_files_write", write).optBoolean("isError"))
            assertEquals("print(42)", File(storageRoot, "script.py").readText())
            assertTrue(call(mcp, "android_files_write", write.put("path", "../script.py")).getBoolean("isError"))
            assertFalse(call(mcp, "android_snapshot", json()).optBoolean("isError"))
        }
        val permit = leases.grant("doc", LeaseHolder.AI, "workspace", 10L).permit
        LocalMcpServer(driver, documents, ToolScope(permit) { active }).use { mcp ->
            assertFalse(call(mcp, "android_act", action).optBoolean("isError"))
            assertEquals(1, driver.dispatched)
            now = 20L
            assertTrue(call(mcp, "android_act", action).getBoolean("isError"))
            leases.grant("doc", LeaseHolder.AI, "workspace", 10L)
            assertTrue(call(mcp, "android_act", action).getBoolean("isError"))
            active = false
            assertTrue(call(mcp, "android_files_list", json()).getBoolean("isError"))
            assertEquals(1, driver.dispatched)
            assertEquals(3, driver.attempts)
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
        val driver = Driver(leases)
        val permit = leases.grant("center", LeaseHolder.AI, "workspace", 1000).permit
        var active = true
        val scope = ToolScope(permit) { active }
        val documents = ScopedDocuments({ null }, { false })
        val tools = json("tools" to jsonArray(listOf(json("name" to "current_task", "schema" to json("type" to "object")))))
        var calls = 0
        val grant = PanelGrant("agent", tools, false, { active }) { method, payload, valid ->
            check(method == "tool" && valid() && payload.string("id") == "agent")
            calls++
            CompletableFuture.completedFuture("task")
        }
        LocalMcpServer(driver, documents, scope, liveLease = leases::live).use { android ->
            LocalMcpServer(driver, documents, scope, panel = grant).use { panel ->
                assertNotEquals(android.endpoint.token, panel.endpoint.token)
                assertTrue(call(panel, "android_snapshot", json()).getBoolean("isError"))
                assertTrue(call(android, "current_task", json()).getBoolean("isError"))
                assertFalse(call(android, "android_snapshot", json()).optBoolean("isError"))
                leases.revoke()
                assertTrue(call(android, "android_snapshot", json()).getBoolean("isError"))
                assertFalse(call(panel, "current_task", json()).optBoolean("isError"))
                active = false
                assertTrue(call(panel, "current_task", json()).getBoolean("isError"))
                assertEquals(1, calls)
            }
        }
    }

    @Test fun mcpHttpRequiresBearerAndRejectsBrowserOrigins() {
        val leases = ControlLeases({ 0 })
        LocalMcpServer(Driver(leases), ScopedDocuments({ null }, { false }), ToolScope(null) { true }).use { mcp ->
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
        val driver = object : ComputerUse {
            override fun snapshot(screenshot: Boolean, allowed: () -> Boolean) =
                CompletableFuture.completedFuture(AndroidSnapshot(json()))

            override fun act(permit: LeasePermit, action: ScreenAction, allowed: () -> Boolean): CompletableFuture<Boolean> {
                gate = allowed
                return pendingAction
            }
        }
        val permit = LeasePermit("page", "id", LeaseHolder.AI)
        LocalMcpServer(driver, ScopedDocuments({ null }, { false }), ToolScope(permit) { true }, callTimeoutMs = 25).use { mcp ->
            assertTrue(call(mcp, "android_act", json("action" to "tap", "x" to 1, "y" to 1)).getBoolean("isError"))
            assertFalse(requireNotNull(gate).invoke())
            assertTrue(pendingAction.isCancelled)
        }
    }

    private fun call(mcp: LocalMcpServer, tool: String, args: JSONObject) = requireNotNull(mcp.respond(
        json("jsonrpc" to "2.0", "id" to 2, "method" to "tools/call", "params" to json("name" to tool, "arguments" to args))
    )).getJSONObject("result")

    private fun http(server: LocalMcpServer, json: String, headers: String): String {
        val endpoint = URI(server.endpoint.url)
        return Socket("127.0.0.1", endpoint.port).use {
            it.soTimeout = 3_000
            it.getOutputStream().write(("POST /mcp HTTP/1.1\r\nHost: ${endpoint.rawAuthority}\r\n" +
                "${headers}Content-Type: application/json\r\nContent-Length: ${json.toByteArray().size}\r\n\r\n$json").toByteArray())
            it.getInputStream().readBytes().toString(Charsets.UTF_8)
        }
    }
}
