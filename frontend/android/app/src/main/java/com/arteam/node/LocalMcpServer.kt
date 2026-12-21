package com.arteam.node

import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.Closeable
import java.io.File
import java.net.Socket
import java.util.Base64
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import org.json.JSONObject

internal class ToolScope(private val resolve: () -> LeasePermit?, val active: () -> Boolean) {
    constructor(permit: LeasePermit?, active: () -> Boolean) : this({ permit }, active)
    val permit: LeasePermit? get() = if (active()) resolve() else null
}

private const val CONTROL_HELP = "AI screen control is not authorized for this chat. Ask the user to open " +
    "the drawer's Devices page, allow AI control for this chat, and approve the notification on the phone. " +
    "Retry after approval. Human takeover and screen viewing do not grant AI access."

internal data class AndroidSnapshot(val tree: JSONObject, val frame: ScreenFrame? = null)

internal interface ComputerUse {
    fun snapshot(screenshot: Boolean, allowed: () -> Boolean): CompletableFuture<AndroidSnapshot>
    fun act(permit: LeasePermit, action: ScreenAction, allowed: () -> Boolean): CompletableFuture<Boolean>
}

internal class LocalMcpServer(
    private val driver: ComputerUse,
    private val documents: ScopedDocuments,
    private val scope: ToolScope,
    private val callTimeoutMs: Long = 4_000,
    private val panel: PanelGrant? = null,
    private val uploads: Map<String, File> = emptyMap(),
    private val shell: AndroidShell? = null,
    private val liveLease: ((LeasePermit) -> Boolean)? = null,
) : Closeable {
    private val listener = LoopbackListener(4, ::handle)
    private val token = loopbackSecret()
    val endpoint = McpEndpoint("http://${listener.address}/mcp", token)

    init {
        listener.start("android-mcp")
    }

    private fun handle(socket: Socket) {
        socket.soTimeout = 5_000
        val input = BufferedInputStream(socket.getInputStream())
        val output = socket.getOutputStream()
        try {
            val head = input.readHead() ?: return
            if (head.headers["host"] != listener.address || head.headers.containsKey("origin")) {
                output.http("403 Forbidden")
                return
            }
            if (!matchesSecret(head.headers["authorization"], "Bearer $token")) {
                output.http("401 Unauthorized")
                return
            }
            if (head.target != "/mcp") {
                output.http("404 Not Found")
                return
            }
            if (head.method != "POST") {
                output.http("405 Method Not Allowed", headers = "Allow: POST\r\n")
                return
            }
            if (head.headers["content-type"]?.substringBefore(';')?.trim() != "application/json") {
                output.http("415 Unsupported Media Type")
                return
            }
            val length = head.length(64 * 1024)
            val request = try {
                val body = ByteArrayOutputStream(length)
                input.copyExactly(body, length)
                JSONObject(body.toByteArray().decodeUtf8())
            } catch (_: Exception) {
                output.http("400 Bad Request")
                return
            }
            val reply = respond(request)
            if (reply == null) output.http("202 Accepted")
            else output.http("200 OK", reply.toString().toByteArray(), "Content-Type: application/json\r\n")
        } catch (_: IllegalArgumentException) {
            runCatching { output.http("400 Bad Request") }
        } catch (_: java.io.IOException) {
            // The client closed before a complete request or reply.
        }
    }

    internal fun respond(request: JSONObject): JSONObject? {
        val id = request.opt("id")
        val method = request.string("method")
        if (request.string("jsonrpc") != "2.0" || method == null ||
            (id != null && id !is Number && id !is String)
        ) return error(null, -32600, "Invalid Request")
        if (id == null) return null
        val params = request.optJSONObject("params") ?: JSONObject()
        val result = when (method) {
            "initialize" -> json(
                "protocolVersion" to (params.string("protocolVersion")?.takeIf { it in VERSIONS } ?: VERSIONS.last()),
                "capabilities" to json("tools" to json()),
                "serverInfo" to json("name" to "arteam-android", "version" to "0.1.0"),
            )
            "ping" -> json()
            "tools/list" -> json("tools" to (panel?.schema ?: TOOLS))
            "tools/call" -> call(params)
            "resources/list" -> json("resources" to jsonArray(emptyList()))
            "resources/templates/list" -> json("resourceTemplates" to jsonArray(emptyList()))
            else -> return error(id, -32601, "Method not found")
        }
        return json("jsonrpc" to "2.0", "id" to id, "result" to result)
    }

    private fun call(params: JSONObject): JSONObject {
        val arguments = params.optJSONObject("arguments") ?: json()
        return try {
            check(scope.active()) { "No active Codex turn" }
            val content = if (panel != null) {
                listOf(textContent(panel.invoke(params.requiredString("name"), arguments)))
            } else when (params.string("name")) {
                "android_snapshot" -> {
                    // A new call may use a fresh approval. An in-flight capture cannot
                    // cross a revoke/regrant boundary, even for the same workspace.
                    val permit = scope.permit
                    fun allowed() = liveLease == null || (permit?.holder == LeaseHolder.AI &&
                        liveLease.invoke(permit) && scope.permit == permit)
                    check(allowed()) { CONTROL_HELP }
                    val screenshot = (arguments.opt("screenshot") as? Boolean) == true
                    val snapshot = awaitCall { active -> driver.snapshot(screenshot) { active() && allowed() } }
                    check(allowed()) { "AI control lease expired" }
                    listOfNotNull(
                        textContent(snapshot.tree.toString()),
                        snapshot.frame?.let {
                            json("type" to "image", "mimeType" to "image/jpeg",
                                "data" to Base64.getEncoder().encodeToString(it.data))
                        },
                    )
                }
                "android_act" -> {
                    val permit = requireNotNull(scope.permit) { CONTROL_HELP }
                    check(permit.holder == LeaseHolder.AI && liveLease?.invoke(permit) != false) { CONTROL_HELP }
                    val action = ScreenAction.parse(arguments, human = false)
                    check(awaitCall { driver.act(permit, action, it) }) {
                        "Control lease is invalid or Android could not perform the action"
                    }
                    listOf(textContent(json("ok" to true).toString()))
                }
                "android_shell" -> {
                    val runner = checkNotNull(shell) { "No shell for this session" }
                    val reply = runner.run(arguments.requiredString("command", 48 * 1024), scope.active)
                    listOf(textContent(reply.toString()))
                }
                "android_files_list" -> listOf(textContent(documents.list(arguments.string("path") ?: "").toString()))
                "android_files_write" -> listOf(textContent(documents.write(
                    arguments.requiredString("path", 2_048), arguments.getString("text"),
                ).toString()))
                "android_files_read" -> {
                    val path = arguments.requiredString("path", 2_048)
                    val upload = uploads[path]
                    val file = if (upload == null) documents.read(path)
                        else ScopedDocuments({ upload.parentFile }, scope.active).read(upload.name)
                    listOf(textContent(file.toString()))
                }
                else -> throw IllegalArgumentException("Unknown Android tool")
            }
            check(scope.active()) { "Codex turn has ended" }
            json("content" to jsonArray(content))
        } catch (error: Exception) {
            if (error is InterruptedException) Thread.currentThread().interrupt()
            val reason = when (val cause = error.cause ?: error) {
                is IllegalArgumentException, is IllegalStateException -> cause.message
                else -> "Android tool request failed"
            }
            json("isError" to true, "content" to jsonArray(listOf(textContent(reason ?: "Android tool request failed"))))
        }
    }

    private fun <T> awaitCall(start: (() -> Boolean) -> CompletableFuture<T>): T {
        val active = AtomicBoolean(true)
        val deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(callTimeoutMs)
        val pending = start { active.get() && System.nanoTime() - deadline < 0 && scope.active() }
        return try {
            pending.get((deadline - System.nanoTime()).coerceAtLeast(0), TimeUnit.NANOSECONDS)
        } finally {
            active.set(false)
            pending.cancel(false)
        }
    }

    override fun close() = listener.close()

    companion object {
        private val VERSIONS = listOf("2025-03-26", "2025-06-18", "2025-11-25")

        private fun textContent(text: String) = json("type" to "text", "text" to text)

        private fun error(id: Any?, code: Int, message: String) =
            json("jsonrpc" to "2.0", "id" to id, "error" to json("code" to code, "message" to message))

        private fun tool(name: String, description: String, properties: JSONObject, vararg required: String) =
            json("name" to name, "description" to description, "inputSchema" to json(
                "type" to "object", "properties" to properties, "required" to jsonArray(required.asList()),
                "additionalProperties" to false,
            ))

        private fun property(type: String, description: String) = json("type" to type, "description" to description)

        private val path = property("string", "Path relative to the shared storage root or current private project. For uploads, read only the exact path provided this turn.")
        private val TOOLS = jsonArray(listOf(
            tool("android_snapshot", "Read the current Android accessibility tree. Request an image only when needed.",
                json("screenshot" to property("boolean", "Capture a single JPEG (triggers on-demand screen share if needed)."))),
            tool("android_act", "Use the current AI control lease to interact with the Android surface.",
                json(
                    "action" to property("string", "click, tap, swipe, type, key, or scroll."),
                    "nodeId" to property("string", "Prefer a nodeId from the latest snapshot for click or type."),
                    "x" to property("number", "Display X in pixels."),
                    "y" to property("number", "Display Y in pixels."),
                    "x1" to property("number", "Swipe start X."), "y1" to property("number", "Swipe start Y."),
                    "x2" to property("number", "Swipe end X."), "y2" to property("number", "Swipe end Y."),
                    "durationMs" to property("integer", "Swipe duration in milliseconds."),
                    "text" to property("string", "Text to enter."),
                    "key" to property("string", "Android key such as Back, Home, Recents or Enter."),
                    "deltaX" to property("number", "Horizontal scroll distance."),
                    "deltaY" to property("number", "Vertical scroll distance."),
                ), "action"),
            tool("android_shell", "Run /system/bin/sh in the current workspace. Supports python3, edits, network and shell scripts. Returns exitCode and combined output. Timeout 50 seconds.",
                json("command" to property("string", "Shell script, including here-documents if needed.")), "command"),
            tool("android_files_list", "List files. An empty path lists the shared storage root or the current private project.",
                json("path" to path)),
            tool("android_files_write", "Create or replace a UTF-8 file up to 64 KiB in an existing authorized directory.",
                json("path" to path, "text" to property("string", "Complete new file contents.")), "path", "text"),
            tool("android_files_read", "Read a file of at most 64 KiB within the authorized storage scope.",
                json("path" to path), "path"),
        ))
    }
}
