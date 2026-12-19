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

internal fun runtimeEnvironment(paths: RuntimePaths, proxyUrl: String, endpoint: McpEndpoint?): Map<String, String> =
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
    ) + (endpoint?.let { mapOf("ARTEAM_MCP_TOKEN" to it.token) } ?: emptyMap())

internal fun runtimeCommand(paths: RuntimePaths, endpoint: McpEndpoint?): List<String> =
    listOf(paths.binary.absolutePath, "app-server", "--listen", "stdio://") +
        listOf("shell_tool", "shell_snapshot", "unified_exec", "unified_exec_tty")
            .flatMap { listOf("--disable", it) } +
        listOf(
            "--enable", "memories",
            "--enable", "multi_agent_v2",
            "-c", "permissions={$ANDROID_PERMISSION_PROFILE={filesystem={\":root\"=\"deny\"},network={enabled=false}}}",
            "-c", "default_permissions=\"$ANDROID_PERMISSION_PROFILE\"",
            "-c", "approval_policy=\"never\"",
            "-c", FILE_CREDENTIALS,
            "-c", "web_search=\"live\"",
            "-c", "project_doc_max_bytes=0",
            "-c", "features.skip_host_skill_discovery=true",
        ) + if (endpoint == null) emptyList() else listOf(
            "-c", "mcp_servers.android.url=\"${endpoint.url}\"",
            "-c", "mcp_servers.android.bearer_token_env_var=\"ARTEAM_MCP_TOKEN\"",
            "-c", "mcp_servers.android.required=true",
            "-c", "mcp_servers.android.default_tools_approval_mode=\"approve\"",
            "-c", "mcp_servers.android.enabled_tools=[\"android_snapshot\",\"android_act\",\"android_files_list\",\"android_files_read\"]",
        )

internal fun RuntimePaths.startCodex(
    proxy: LocalProxy, endpoint: McpEndpoint?, command: List<String>, mergeError: Boolean = false,
): Process {
    require(binary.isFile && binary.canExecute()) { "Codex ARM64 runtime is missing" }
    listOf(home, codexHome, temp).forEach {
        check(it.isDirectory || it.mkdirs()) { "Could not create a private Codex directory" }
    }
    return ProcessBuilder(command).directory(home).redirectErrorStream(mergeError).apply {
        environment().clear()
        environment().putAll(runtimeEnvironment(this@startCodex, proxy.url, endpoint))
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
    missingRollout: () -> Unit,
): String {
    fun params() = json(
        "cwd" to cwd, "approvalPolicy" to "never", "permissions" to ANDROID_PERMISSION_PROFILE,
        "developerInstructions" to "Use the Android MCP tools for authorized Android access. Request an Android snapshot before referencing node IDs.",
    ).apply { model?.let { put("model", it) } }
    fun verify(reply: JSONObject): String {
        val sandbox = reply.optJSONObject("sandbox")
        check(reply.string("approvalPolicy") == "never" &&
            reply.optJSONObject("activePermissionProfile")?.string("id") == ANDROID_PERMISSION_PROFILE &&
            sandbox?.string("type") == "readOnly" && sandbox.opt("networkAccess") == false
        ) { "Codex did not confirm the Android permissions profile" }
        return requireNotNull(reply.optJSONObject("thread")?.string("id")) { "Codex returned no thread ID" }
    }
    if (savedThread != null) {
        val reply = try {
            rpc("thread/resume", params().put("threadId", savedThread).put("excludeTurns", true))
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
    data class Request(val id: Any, val method: String) : RpcFrame
    data class Response(val id: Any, val result: JSONObject?, val error: JSONObject?) : RpcFrame
}

internal fun rpcFrame(line: String): RpcFrame? {
    val message = runCatching { JSONObject(line) }.getOrNull() ?: return null
    if (message.has("jsonrpc") && message.string("jsonrpc") != "2.0") return null
    val id = message.opt("id")?.takeIf { it is Number || it is String }
    val method = message.string("method")
    val params = message.optJSONObject("params") ?: json()
    if (method != null) return if (id == null) RpcFrame.Notification(method, params) else RpcFrame.Request(id, method)
    if (id == null || (!message.has("result") && !message.has("error"))) return null
    return RpcFrame.Response(id, message.optJSONObject("result"), message.optJSONObject("error"))
}

internal class CodexRuntime(
    private val proxy: LocalProxy,
    private val mcp: LocalMcpServer?,
    private val event: (RpcFrame.Notification) -> Unit,
    private val exited: () -> Unit,
    private val onStderr: (String) -> Unit = {},
    startProcess: () -> Process,
) : Closeable {
    constructor(
        paths: RuntimePaths,
        proxy: LocalProxy,
        mcp: LocalMcpServer?,
        event: (RpcFrame.Notification) -> Unit,
        exited: () -> Unit,
        onStderr: (String) -> Unit = {},
    ) : this(proxy, mcp, event, exited, onStderr, {
        paths.startCodex(proxy, mcp?.endpoint, runtimeCommand(paths, mcp?.endpoint))
    })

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
            is RpcFrame.Request -> write(json("id" to frame.id, "error" to
                json("code" to -32601, "message" to "This Android client does not accept server requests")))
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

    fun initialize() {
        request("initialize", json(
            "clientInfo" to json("name" to "arteam-android", "version" to "0.2.0"),
            "capabilities" to json("experimentalApi" to true, "requestAttestation" to false),
        ))
        write(json("method" to "initialized"))
    }

    fun request(method: String, params: JSONObject): JSONObject = request(method, params, 45)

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

    fun awaitStop() {
        if (!process.waitFor(2, TimeUnit.SECONDS)) {
            process.destroyForcibly()
            check(process.waitFor(2, TimeUnit.SECONDS)) { "Previous Codex runtime is still stopping" }
        }
        rpcReader.join(500)
        stderrReader.join(500)
    }

    override fun close() {
        if (!shuttingDown.compareAndSet(false, true)) return
        runCatching { mcp?.close() }
        runCatching { proxy.close() }
        pending.values.forEach { it.completeExceptionally(IOException("Codex runtime closed")) }
        thread(name = "codex-stop", isDaemon = true) {
            runCatching { process.outputStream.close() }
            if (!process.waitFor(500, TimeUnit.MILLISECONDS)) {
                process.destroy()
                if (!process.waitFor(500, TimeUnit.MILLISECONDS)) process.destroyForcibly()
            }
        }
    }
}
