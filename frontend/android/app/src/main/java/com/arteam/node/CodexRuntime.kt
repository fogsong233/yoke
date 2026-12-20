package com.arteam.node

import java.io.Closeable
import java.io.File
import java.io.IOException
import java.security.KeyStore
import java.security.cert.X509Certificate
import java.util.Base64
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import kotlin.concurrent.thread
import org.json.JSONObject

internal class McpEndpoint(val url: String, val token: String)

internal data class RuntimePaths(val binary: File, val home: File, val codexHome: File, val temp: File, val caBundle: File)

private const val ANDROID_PERMISSION_PROFILE = "arteam_android"
private const val FILE_CREDENTIALS = "cli_auth_credentials_store=\"file\""

internal fun writeAndroidCaBundle(file: File) {
    val store = KeyStore.getInstance("AndroidCAStore").apply { load(null) }
    val roots = store.aliases().toList().filter { it.startsWith("system:") }
        .mapNotNull { store.getCertificate(it) as? X509Certificate }
    check(roots.isNotEmpty()) { "Android system trust store is empty" }
    check(file.parentFile?.let { it.isDirectory || it.mkdirs() } == true)
    val base64 = Base64.getMimeEncoder(64, byteArrayOf(10))
    file.bufferedWriter(Charsets.US_ASCII).use { bundle ->
        for (root in roots) {
            bundle.appendLine("-----BEGIN CERTIFICATE-----")
            bundle.appendLine(base64.encodeToString(root.encoded))
            bundle.appendLine("-----END CERTIFICATE-----")
        }
    }
}

internal fun runtimeEnvironment(paths: RuntimePaths, proxyUrl: String, endpoint: McpEndpoint?, panel: McpEndpoint? = null): Map<String, String> =
    mapOf(
        "HOME" to paths.home.absolutePath,
        "CODEX_HOME" to paths.codexHome.absolutePath,
        "TMPDIR" to paths.temp.absolutePath,
        "PATH" to "/system/bin:/system/xbin",
        "SHELL" to "/system/bin/sh",
        "HTTP_PROXY" to proxyUrl,
        "HTTPS_PROXY" to proxyUrl,
        "NO_PROXY" to "127.0.0.1,localhost",
        "CODEX_CA_CERTIFICATE" to paths.caBundle.absolutePath,
        "SSL_CERT_FILE" to paths.caBundle.absolutePath,
    ) + (endpoint?.let { mapOf("ARTEAM_MCP_TOKEN" to it.token) } ?: emptyMap()) +
        (panel?.let { mapOf("ARTEAM_PANEL_TOKEN" to it.token) } ?: emptyMap())

internal fun runtimeCommand(paths: RuntimePaths, endpoint: McpEndpoint?, task: Boolean = false): List<String> =
    listOf(paths.binary.absolutePath, "app-server", "--listen", "stdio://") +
        listOf("shell_tool", "shell_snapshot", "unified_exec", "unified_exec_tty")
            .flatMap { listOf("--disable", it) } +
        listOf(
            if (task) "--disable" else "--enable", "memories",
            if (task) "--disable" else "--enable", "multi_agent_v2",
            "-c", "permissions={$ANDROID_PERMISSION_PROFILE={filesystem={\":root\"=\"deny\"},network={enabled=false}}}",
            "-c", "default_permissions=\"$ANDROID_PERMISSION_PROFILE\"",
            "-c", "approval_policy=\"never\"",
            "-c", if (task) "cli_auth_credentials_store=\"ephemeral\"" else FILE_CREDENTIALS,
            "-c", if (task) "web_search=\"disabled\"" else "web_search=\"live\"",
            "-c", "project_doc_max_bytes=0",
            "-c", "features.skip_host_skill_discovery=true",
            "-c", "features.code_mode=false",
        ) + if (endpoint == null) emptyList() else listOf(
            "-c", "mcp_servers.android.url=\"${endpoint.url}\"",
            "-c", "mcp_servers.android.bearer_token_env_var=\"ARTEAM_MCP_TOKEN\"",
            "-c", "mcp_servers.android.required=true",
            "-c", "mcp_servers.android.default_tools_approval_mode=\"approve\"",
            "-c", "mcp_servers.android.enabled_tools=[\"android_snapshot\",\"android_act\",\"android_files_list\",\"android_files_read\"]",
        )

internal fun remoteCommand(paths: RuntimePaths, android: McpEndpoint?, panel: McpEndpoint?, task: Boolean): List<String> {
    require(!task || android == null)
    val command = runtimeCommand(paths, android, task).toMutableList()
    // Only this process may exercise the turn's tool grant. Do not pass it to child agents.
    command.addAll(listOf("-c", "agents.max_depth=0", "-c", "agents.max_threads=1"))
    if (task) {
        for (name in listOf("view_image", "hooks", "plugins", "remote_plugin", "apps", "image_generation",
            "goals", "skill_mcp_dependency_install", "multi_agent")) {
            command.addAll(listOf("-c", "features.$name=false"))
        }
    }
    if (panel != null) command.addAll(listOf(
        "-c", "mcp_servers.panel.url=\"${panel.url}\"",
        "-c", "mcp_servers.panel.bearer_token_env_var=\"ARTEAM_PANEL_TOKEN\"",
        "-c", "mcp_servers.panel.required=true",
        "-c", "mcp_servers.panel.default_tools_approval_mode=\"approve\"",
        "-c", "mcp_servers.panel.tool_timeout_sec=65",
    ))
    return command
}

internal fun RuntimePaths.startCodex(
    proxy: LocalProxy, endpoint: McpEndpoint?, command: List<String>, mergeError: Boolean = false, panel: McpEndpoint? = null,
): Process {
    require(binary.isFile && binary.canExecute()) { "Codex ARM64 runtime is missing" }
    listOf(home, codexHome, temp).forEach {
        check(it.isDirectory || it.mkdirs()) { "Could not create a private Codex directory" }
    }
    return ProcessBuilder(command).directory(home).redirectErrorStream(mergeError).apply {
        environment().clear()
        environment().putAll(runtimeEnvironment(this@startCodex, proxy.url, endpoint, panel))
    }.start()
}

internal fun RuntimePaths.startDeviceLogin(proxy: LocalProxy): Process =
    startCodex(proxy, null, listOf(binary.absolutePath, "login", "--device-auth", "-c", FILE_CREDENTIALS), mergeError = true)

internal class CodexRpcError(val code: Int, message: String) : IOException(message)

internal fun openAndroidThread(
    rpc: (String, JSONObject) -> JSONObject,
    cwd: String,
    savedThread: String?,
    model: String? = null,
    task: Boolean = false,
    fast: Boolean = false,
    missingRollout: () -> Unit,
): String {
    fun params() = json(
        "cwd" to cwd, "approvalPolicy" to "never", "permissions" to ANDROID_PERMISSION_PROFILE,
        "developerInstructions" to if (task)
            "Work in this conversation only. No terminal, filesystem or subagents. Use only authorized panel tools."
        else "Use the Android MCP tools for authorized Android access. Request an Android snapshot before referencing node IDs.",
        "serviceTier" to if (fast) "priority" else "default",
    ).apply {
        model?.let { put("model", it.removeSuffix("[1m]")) }
        if (model?.endsWith("[1m]") == true) put("config", json("model_context_window" to 872000))
        if (task) put("runtimeWorkspaceRoots", jsonArray(emptyList()))
    }
    fun verify(reply: JSONObject): String {
        val sandbox = reply.optJSONObject("sandbox")
        check(reply.string("approvalPolicy") == "never" &&
            reply.optJSONObject("activePermissionProfile")?.string("id") == ANDROID_PERMISSION_PROFILE &&
            reply.getJSONObject("activePermissionProfile").isNull("extends") &&
            sandbox?.string("type") == "readOnly" && sandbox.opt("networkAccess") == false
        ) { "Codex did not confirm the Android permissions profile" }
        return requireNotNull(reply.optJSONObject("thread")?.string("id")) { "Codex returned no thread ID" }
    }
    // A fast reconnect can beat the previous process releasing its rollout lock.
    fun resume(id: String): JSONObject {
        val delays = listOf(100L, 250L, 500L, 1000L).iterator()
        while (true) {
            try {
                return rpc("thread/resume", params().put("threadId", id).put("excludeTurns", true))
            } catch (error: CodexRpcError) {
                if (error.code != -32600 || error.message != "thread $id already has an active writer" || !delays.hasNext()) throw error
                Thread.sleep(delays.next())
            }
        }
    }
    if (savedThread != null) {
        val reply = try {
            resume(savedThread)
        } catch (error: CodexRpcError) {
            if (error.code != -32600 || error.message != "no rollout found for thread id $savedThread") throw error
            missingRollout()
            null
        }
        if (reply != null) {
            check(verify(reply) == savedThread) { "Codex resumed another thread" }
            return savedThread
        }
    }
    return verify(rpc("thread/start", params().put("environments", jsonArray(emptyList()))))
}

internal sealed interface RpcFrame {
    data class Notification(val method: String, val params: JSONObject) : RpcFrame
    data class Request(val id: Any, val method: String, val params: JSONObject) : RpcFrame
    data class Response(val id: Any, val result: JSONObject?, val error: JSONObject?) : RpcFrame
}

internal fun rpcFrame(line: String): RpcFrame? {
    val message = runCatching { JSONObject(line) }.getOrNull() ?: return null
    if (message.has("jsonrpc") && message.string("jsonrpc") != "2.0") return null
    val id = message.opt("id")?.takeIf { it is Number || it is String }
    val method = message.string("method")
    val params = message.optJSONObject("params") ?: json()
    if (method != null) return if (id == null) RpcFrame.Notification(method, params) else RpcFrame.Request(id, method, params)
    if (id == null || (!message.has("result") && !message.has("error"))) return null
    return RpcFrame.Response(id, message.optJSONObject("result"), message.optJSONObject("error"))
}

internal interface RemoteRuntime : Closeable {
    fun initialize()
    fun request(method: String, params: JSONObject): JSONObject
    fun awaitStop()
}

internal class CodexRuntime(
    private val proxy: LocalProxy,
    private val mcp: LocalMcpServer?,
    private val event: (RpcFrame.Notification) -> Unit,
    private val exited: () -> Unit,
    private val onStderr: (String) -> Unit = {},
    private val panel: LocalMcpServer? = null,
    private val restricted: Boolean = false,
    private val refreshLogin: ((String?) -> JSONObject)? = null,
    startProcess: () -> Process,
) : RemoteRuntime {
    constructor(
        paths: RuntimePaths,
        proxy: LocalProxy,
        mcp: LocalMcpServer?,
        event: (RpcFrame.Notification) -> Unit,
        exited: () -> Unit,
        onStderr: (String) -> Unit = {},
        panel: LocalMcpServer? = null,
        restricted: Boolean = false,
        remote: Boolean = false,
        refreshLogin: ((String?) -> JSONObject)? = null,
    ) : this(proxy, mcp, event, exited, onStderr, panel, restricted, refreshLogin, {
        val command = if (remote) remoteCommand(paths, mcp?.endpoint, panel?.endpoint, restricted)
            else runtimeCommand(paths, mcp?.endpoint)
        paths.startCodex(proxy, mcp?.endpoint, command, panel = panel?.endpoint)
    })

    constructor(
        proxy: LocalProxy,
        mcp: LocalMcpServer?,
        event: (RpcFrame.Notification) -> Unit,
        exited: () -> Unit,
        onStderr: (String) -> Unit = {},
        startProcess: () -> Process,
    ) : this(proxy, mcp, event, exited, onStderr, null, false, null, startProcess)
    private val process: Process
    private val shuttingDown = AtomicBoolean()
    private val ids = AtomicLong()
    private val pending = ConcurrentHashMap<Long, CompletableFuture<JSONObject>>()
    private val writer: java.io.BufferedWriter
    private val stderrLines = ArrayDeque<String>()
    private val stderrReader: Thread
    private val rpcReader: Thread

    init {
        try {
            process = startProcess()
            writer = process.outputStream.bufferedWriter(Charsets.UTF_8)
        } catch (error: Exception) {
            panel?.close()
            mcp?.close()
            proxy.close()
            throw error
        }
        stderrReader = thread(name = "codex-stderr", isDaemon = true) {
            runCatching {
                process.errorStream.bufferedReader(Charsets.UTF_8).use { reader ->
                    while (true) {
                        val line = reader.readLine() ?: break
                        val cleaned = sanitizeDiagnostic(line)
                        if (cleaned.isNotEmpty()) {
                            synchronized(stderrLines) {
                                if (stderrLines.size >= 30) stderrLines.removeFirst()
                                stderrLines.addLast(cleaned)
                            }
                            onStderr(cleaned)
                        }
                    }
                }
            }
        }
        rpcReader = thread(name = "codex-json-rpc", isDaemon = true) {
            try {
                process.inputStream.buffered().use { stream ->
                    while (true) {
                        val line = stream.line(4 * 1024 * 1024) ?: break
                        val utf8 = line.toByteArray(Charsets.ISO_8859_1).decodeUtf8()
                        rpcFrame(utf8)?.let(::dispatch)
                    }
                }
            } catch (error: Exception) {
                val msg = sanitizeDiagnostic(error.message ?: error.javaClass.simpleName)
                if (msg.isNotEmpty() && !shuttingDown.get()) onStderr("rpc stream error: $msg")
            } finally {
                val unexpected = !shuttingDown.get()
                close()
                if (unexpected) exited()
            }
        }
    }

    fun recentStderr(): List<String> = synchronized(stderrLines) { stderrLines.toList() }

    private fun dispatch(frame: RpcFrame) {
        when (frame) {
            is RpcFrame.Notification -> event(frame)
            is RpcFrame.Request -> {
                val refresh = refreshLogin
                if (restricted && refresh != null && frame.method == "account/chatgptAuthTokens/refresh") {
                    val response = runCatching { refresh(frame.params.string("previousAccountId")) }
                    write(json("id" to frame.id).apply {
                        response.onSuccess { put("result", it) }.onFailure {
                            put("error", json("code" to -32603, "message" to "Check your Codex login on Android"))
                        }
                    })
                } else write(json("id" to frame.id, "error" to
                    json("code" to -32601, "message" to "This Android client does not accept server requests")))
            }
            is RpcFrame.Response -> {
                val id = (frame.id as? Number)?.toLong() ?: return
                val response = pending.remove(id) ?: return
                val error = frame.error
                if (error != null) response.completeExceptionally(
                    CodexRpcError(error.optInt("code", -32603), error.string("message") ?: "Codex request failed"),
                )
                else response.complete(frame.result ?: json())
            }
        }
    }

    override fun initialize() {
        request("initialize", json(
            "clientInfo" to json("name" to "arteam-android", "version" to "0.2.0"),
            "capabilities" to json("experimentalApi" to true, "requestAttestation" to false),
        ))
        write(json("method" to "initialized"))
    }

    override fun request(method: String, params: JSONObject): JSONObject = request(method, params, 45)

    fun request(method: String, params: JSONObject, timeoutSeconds: Long): JSONObject {
        val id = ids.incrementAndGet()
        val response = CompletableFuture<JSONObject>()
        pending[id] = response
        try {
            write(json("id" to id, "method" to method, "params" to params))
            return response.get(timeoutSeconds, TimeUnit.SECONDS)
        } catch (error: java.util.concurrent.ExecutionException) {
            throw error.cause ?: error
        } finally {
            pending.remove(id)
        }
    }

    private fun write(payload: JSONObject) = synchronized(writer) {
        check(!shuttingDown.get()) { "Codex is closed" }
        writer.write(payload.toString())
        writer.newLine()
        writer.flush()
    }

    override fun awaitStop() {
        if (!process.waitFor(2, TimeUnit.SECONDS)) {
            process.destroyForcibly()
            check(process.waitFor(2, TimeUnit.SECONDS)) { "Previous Codex runtime is still stopping" }
        }
        rpcReader.join(500)
        stderrReader.join(500)
    }

    override fun close() {
        if (!shuttingDown.compareAndSet(false, true)) return
        runCatching { panel?.close() }
        runCatching { mcp?.close() }
        runCatching { proxy.close() }
        pending.values.forEach { it.completeExceptionally(IOException("Codex runtime closed")) }
        // A blocked pipe write can also block close(). Keep the deadline independent.
        thread(name = "codex-stdin-close", isDaemon = true) { runCatching { process.outputStream.close() } }
        thread(name = "codex-stop", isDaemon = true) {
            if (!process.waitFor(500, TimeUnit.MILLISECONDS)) {
                process.destroy()
                if (!process.waitFor(500, TimeUnit.MILLISECONDS)) process.destroyForcibly()
            }
        }
    }
}
