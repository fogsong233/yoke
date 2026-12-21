package fogsong.yoke.runtime

import fogsong.yoke.core.decodeUtf8
import fogsong.yoke.core.json

import java.io.ByteArrayInputStream
import java.io.File
import org.junit.Assert.*
import org.junit.Test

class CodexRuntimeTest {
    @Test fun shellCommandsSurviveStreamAndMarkdownFences() {
        val commands = mutableListOf<String>()
        val stream = CodexStream({ _, value ->
            val event = value as org.json.JSONObject
            commands.add(fogsong.yoke.logic.TimelineEngine.rawCommand(
                event.getString("content"), event.getString("toolName")))
        }, CodexLimits(), {})
        val script = "echo '\u0060\u0060\u0060'\npwd"
        for (item in listOf(json("id" to "a", "type" to "commandExecution", "command" to "pwd"),
            json("id" to "b", "type" to "mcpToolCall", "server" to "android", "tool" to "android_shell",
                "arguments" to json("command" to script)))) {
            stream.receive(RpcFrame.Notification("item/started", json("item" to item)), json())
        }
        assertEquals(listOf("pwd", script), commands)
    }

    @Test fun remoteCommandsKeepBothMcpGrantsPrivateAndConversationsIsolated() {
        val paths = RuntimePaths(File("libcodex.so"), File("home"), File("codex"), File("temp"), File("roots.pem"))
        val phone = McpEndpoint("http://127.0.0.1:1234/mcp", "phone-secret")
        val panel = McpEndpoint("http://127.0.0.1:5678/mcp", "panel-secret")
        val command = remoteCommand(paths, phone, panel, false)
        assertTrue(command.contains("mcp_servers.android.required=true"))
        assertTrue(command.contains("mcp_servers.panel.required=true"))
        assertFalse(command.any { "secret" in it })
        val env = runtimeEnvironment(paths, "loopback", phone, panel)
        assertEquals(panel.token, env["ARTEAM_PANEL_TOKEN"])
        assertEquals(phone.token, env["ARTEAM_MCP_TOKEN"])
        val task = remoteCommand(paths, phone, panel, true)
        assertTrue(task.contains("cli_auth_credentials_store=\"ephemeral\""))
        assertTrue(task.any { it.contains("mcp_servers.android") })
        val config = json("cli_auth_credentials_store" to "ephemeral")
        verifyPrivateConfig(config, null)
        val mcp = json("url" to panel.url, "bearer_token_env_var" to "ARTEAM_PANEL_TOKEN", "required" to true)
        val servers = json("panel" to mcp)
        config.put("mcp_servers", servers)
        verifyPrivateConfig(config, panel)
        assertThrows(IllegalStateException::class.java) { verifyPrivateConfig(config, null) }
        assertThrows(IllegalStateException::class.java) { verifyPrivateConfig(config, phone) }
        servers.put("android", mcp)
        assertThrows(IllegalStateException::class.java) { verifyPrivateConfig(config, panel, phone) }
        servers.put("android", json("url" to phone.url, "bearer_token_env_var" to "ARTEAM_MCP_TOKEN", "required" to true))
        verifyPrivateConfig(config, panel, phone)
        assertThrows(IllegalStateException::class.java) { verifyPrivateConfig(config, panel) }
    }

    @Test fun retriesAReconnectingWriterWithoutStartingANewThread() {
        var count = 0
        val id = openAndroidThread({ name, _ ->
            assertEquals("thread/resume", name)
            if (++count == 1) throw CodexRpcError(-32600, "thread old already has an active writer")
            threadResult("old")
        }, "/app/home", "old") { error("Must not reopen") }
        assertEquals("old", id)
        assertEquals(2, count)
    }

    @Test fun readsCodexJsonLinesIncludingUtf8AndStringRequestIds() {
        val stream = ByteArrayInputStream(
            ("{\"id\":1,\"result\":{\"userAgent\":\"codex-cli/0.177.3\"}}\r\n" +
                "{\"id\":\"req-2\",\"method\":\"item/commandExecution/requestApproval\",\"params\":{}}\n" +
                "{\"method\":\"item/completed\",\"params\":{\"item\":{\"type\":\"agentMessage\",\"text\":\"你好😀\"}}}\n" +
                "{\"jsonrpc\":\"2.0\",\"id\":2,\"error\":{\"message\":\"closed\"}}\n").toByteArray(),
        )
        fun next() = rpcFrame(requireNotNull(stream.line(4_096)).toByteArray(Charsets.ISO_8859_1).decodeUtf8())
        assertEquals("codex-cli/0.177.3", (next() as RpcFrame.Response).result?.getString("userAgent"))
        assertEquals("req-2", (next() as RpcFrame.Request).id)
        assertEquals("你好😀", (next() as RpcFrame.Notification).params.getJSONObject("item").getString("text"))
        assertEquals("closed", (next() as RpcFrame.Response).error?.getString("message"))
        assertNull(stream.line(4_096))
    }

    @Test fun rejectsInvalidFramesAndBoundsLineMemory() {
        assertNull(rpcFrame("unstructured log"))
        assertNull(rpcFrame("{\"jsonrpc\":\"1.0\",\"method\":\"ping\"}"))
        assertNull(rpcFrame("{\"id\":1}"))
        assertThrows(IllegalArgumentException::class.java) {
            ByteArrayInputStream("123456789\n".toByteArray()).line(4)
        }
    }

    @Test fun injectsPrivateDirectoriesAuthenticatedProxyAndMcpConfiguration() {
        val paths = RuntimePaths(File("archives/libcodex.so"), File("home"), File("codex"), File("temp"), File("roots.pem"))
        val python = File("python-home").absoluteFile
        val pythonEnv = runtimeEnvironment(paths.copy(python = lazy { python }), "proxy", null)
        assertEquals(python.path, pythonEnv["PYTHONHOME"])
        assertTrue(pythonEnv.getValue("PATH").startsWith("$python/bin:"))
        assertTrue(pythonEnv.getValue("PYTHONPATH").contains("lib-dynload"))
        assertEquals(paths.caBundle.absolutePath, pythonEnv["SSL_CERT_FILE"])
        assertFalse(pythonEnv.containsKey("ARTEAM_MCP_TOKEN"))
        val endpoint = McpEndpoint("http://127.0.0.1:1234/mcp", "private-bearer")
        val proxy = "http://codex:secret@127.0.0.1:3456"
        val env = runtimeEnvironment(paths, proxy, endpoint)
        assertEquals(paths.home.absolutePath, env["HOME"])
        assertEquals(paths.codexHome.absolutePath, env["CODEX_HOME"])
        assertEquals(paths.temp.absolutePath, env["TMPDIR"])
        assertEquals(proxy, env["HTTP_PROXY"])
        assertEquals(proxy, env["HTTPS_PROXY"])
        assertEquals("127.0.0.1,localhost", env["NO_PROXY"])
        assertEquals(paths.caBundle.absolutePath, env["CODEX_CA_CERTIFICATE"])
        assertEquals("private-bearer", env["ARTEAM_MCP_TOKEN"])
        val command = runtimeCommand(paths, endpoint)
        assertEquals(listOf(paths.binary.absolutePath, "app-server", "--listen", "stdio://"), command.take(4))
        assertTrue(command.any { it.contains("android_shell") })
        assertFalse(command.any { it.contains("default_permissions") })
        val disabled = command.zipWithNext().filter { it.first == "--disable" }.map { it.second }.toSet()
        assertEquals(setOf("shell_tool", "shell_snapshot", "unified_exec", "unified_exec_tty"), disabled)
        val enabled = command.zipWithNext().filter { it.first == "--enable" }.map { it.second }.toSet()
        assertEquals(setOf("memories", "multi_agent_v2"), enabled)
        assertTrue(command.contains("web_search=\"live\""))
        assertTrue(command.contains("approval_policy=\"never\""))
        assertTrue(command.contains("features.code_mode=false"))
        assertTrue(command.contains("mcp_servers.android.url=\"${endpoint.url}\""))
        assertTrue(command.contains("mcp_servers.android.bearer_token_env_var=\"ARTEAM_MCP_TOKEN\""))
        assertFalse(command.any { "private-bearer" in it || "secret" in it })
    }

    @Test fun onlyExactMissingRolloutAllowsANewThread() {
        val calls = mutableListOf<String>()
        var notices = 0
        val thread = openAndroidThread({ method, params ->
            calls.add(method)
            assertEquals("danger-full-access", params.getString("sandbox"))
            assertFalse(params.has("model"))
            if (method == "thread/resume") throw CodexRpcError(-32600, "no rollout found for thread id old")
            assertFalse(params.has("environments"))
            threadResult("new")
        }, "/app/home", "old") { notices++ }
        assertEquals("new", thread)
        assertEquals(listOf("thread/resume", "thread/start"), calls)
        assertEquals(1, notices)
        assertThrows(CodexRpcError::class.java) {
            openAndroidThread({ _, _ -> throw CodexRpcError(-32001, "no rollout found for thread id old") },
                "/app/home", "old") { error("Must not reopen") }
        }
    }

    @Test fun requiresVerifiedProfileAndTheExpectedResumedThread() {
        assertEquals("old", openAndroidThread({ _, params ->
            assertEquals("selected-model", params.getString("model"))
            threadResult("old")
        }, "/app/home", "old", "selected-model") {})
        assertThrows(IllegalStateException::class.java) {
            openAndroidThread({ _, _ -> threadResult("wrong") }, "/app/home", "old") {}
        }
        assertThrows(IllegalStateException::class.java) {
            openAndroidThread({ _, _ -> threadResult("new").put("sandbox", json("type" to "readOnly")) },
                "/app/home", null) {}
        }
    }

    private fun threadResult(id: String) = json(
        "thread" to json("id" to id), "approvalPolicy" to "never",
        "sandbox" to json("type" to "dangerFullAccess"),
    )
}
