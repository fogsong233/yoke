package com.arteam.node

import java.io.ByteArrayInputStream
import java.net.Socket
import java.net.URI
import java.util.concurrent.CompletableFuture
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class LocalMcpServerTest {
    private class Tree : DocumentTree {
        val folder = GrantedDocument("opaque/folder-id", "docs", "vnd.android.document/directory", null)
        val file = GrantedDocument("opaque:file:1", "note.txt", "text/plain", null)
        override val root = GrantedDocument("tree", "", "vnd.android.document/directory", null)
        var bytes = "hello tree".toByteArray()
        var granted = true
        var revokeOnOpen = false
        var duplicate = false
        var opened = 0
        override fun checkGrant() = check(granted) { "Read grant revoked" }
        override fun <T> children(parent: GrantedDocument, read: (Sequence<GrantedDocument>) -> T): T =
            read(when (parent) {
                root -> sequenceOf(folder)
                folder -> if (duplicate) sequenceOf(file, file.copy(id = "other")) else sequenceOf(file)
                else -> emptySequence()
            })
        override fun open(document: GrantedDocument): ByteArrayInputStream {
            assertEquals(file, document)
            opened++
            if (revokeOnOpen) granted = false
            return ByteArrayInputStream(bytes)
        }
    }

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

    @Test fun onlyResolvesDocumentIdsThroughTheGrantedTree() {
        val tree = Tree()
        val documents = ScopedDocuments { tree }
        assertEquals("docs", documents.list("").getJSONArray("entries").getJSONObject(0).getString("name"))
        assertEquals("hello tree", documents.read("docs/note.txt").getString("data"))
        for (path in listOf("/docs/note.txt", "../note.txt", "docs/../note.txt", "docs//note.txt",
            "docs\\note.txt", "%2e%2e/note.txt", "content://provider/note.txt", "docs/.", "docs/")) {
            assertThrows(path, IllegalArgumentException::class.java) { documents.read(path) }
        }
        assertEquals(1, tree.opened)
        tree.duplicate = true
        assertThrows(IllegalArgumentException::class.java) { documents.read("docs/note.txt") }
        tree.duplicate = false
        tree.revokeOnOpen = true
        assertThrows(IllegalStateException::class.java) { documents.read("docs/note.txt") }
        assertThrows(IllegalStateException::class.java) { documents.list("") }
    }

    @Test fun boundsFileContentWhenProviderOmitsSizeAndSupportsBinary() {
        val tree = Tree()
        val documents = ScopedDocuments { tree }
        tree.bytes = byteArrayOf(0, 0xff.toByte())
        assertEquals("base64", documents.read("docs/note.txt").getString("encoding"))
        tree.bytes = ByteArray(ScopedDocuments.MAX_BYTES + 1)
        assertThrows(IllegalArgumentException::class.java) { documents.read("docs/note.txt") }
    }

    @Test fun toolsAuthenticateAndKeepFileAccessSeparateFromAiControl() {
        var now = 10L
        var active = true
        val leases = ControlLeases({ now })
        val driver = Driver(leases)
        val documents = ScopedDocuments { Tree() }
        val action = json("action" to "tap", "x" to 10, "y" to 20)
        LocalMcpServer(driver, documents, ToolScope(null) { active }).use { mcp ->
            assertTrue(call(mcp, "android_act", action).getBoolean("isError"))
            assertEquals(0, driver.attempts)
            assertFalse(call(mcp, "android_files_list", json()).optBoolean("isError"))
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

    @Test fun mcpHttpRequiresBearerAndRejectsBrowserOrigins() {
        val leases = ControlLeases({ 0 })
        LocalMcpServer(Driver(leases), ScopedDocuments { null }, ToolScope(null) { true }).use { mcp ->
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
        LocalMcpServer(driver, ScopedDocuments { null }, ToolScope(permit) { true }, callTimeoutMs = 25).use { mcp ->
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
