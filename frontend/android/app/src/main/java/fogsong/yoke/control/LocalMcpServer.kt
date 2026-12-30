package fogsong.yoke.control

import fogsong.yoke.BuildConfig
import fogsong.yoke.core.ScopedDocuments
import fogsong.yoke.core.decodeUtf8
import fogsong.yoke.core.integer
import fogsong.yoke.core.json
import fogsong.yoke.core.jsonArray
import fogsong.yoke.core.number
import fogsong.yoke.core.requiredString
import fogsong.yoke.core.string
import fogsong.yoke.runtime.AndroidShell
import fogsong.yoke.runtime.LoopbackListener
import fogsong.yoke.runtime.McpEndpoint
import fogsong.yoke.runtime.PanelGrant
import fogsong.yoke.runtime.copyExactly
import fogsong.yoke.runtime.http
import fogsong.yoke.runtime.loopbackSecret
import fogsong.yoke.runtime.matchesSecret
import fogsong.yoke.runtime.readHead
import fogsong.yoke.surface.AndroidSnapshotOptions
import fogsong.yoke.surface.ScreenAction

import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.Closeable
import java.io.File
import java.net.Socket
import java.net.SocketTimeoutException
import java.util.Base64
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import java.util.concurrent.atomic.AtomicBoolean
import org.json.JSONObject

internal data class ToolScope(val turn: AiControlTurn?, val active: () -> Boolean)

internal interface ComputerUse {
    fun snapshot(options: AndroidSnapshotOptions, call: AiControlCall): CompletableFuture<AndroidSnapshot>
    fun act(action: ScreenAction, call: AiControlCall): CompletableFuture<Boolean>
    fun listApps(query: String?, call: AiControlCall): CompletableFuture<JSONObject>
    fun launchApp(packageName: String?, appName: String?, call: AiControlCall): CompletableFuture<JSONObject>
}

internal class LocalMcpServer(
    private val driver: ComputerUse,
    private val documents: ScopedDocuments,
    private val scope: ToolScope,
    private val callTimeoutMs: Long = 100_000,
    private val panel: PanelGrant? = null,
    private val uploads: Map<String, File> = emptyMap(),
    private val shell: AndroidShell? = null,
    private val control: AiToolAccess? = null,
) : Closeable {
    private val listener = LoopbackListener(8, ::handle)
    private val closed = AtomicBoolean()
    private val inFlight = ConcurrentHashMap<Any, AtomicBoolean>()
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
            socket.soTimeout = 2
            val reply = respond(request) {
                try {
                    input.read() != -1
                } catch (_: SocketTimeoutException) {
                    true // No extra bytes, and the peer has not closed the connection.
                } catch (_: java.io.IOException) {
                    false
                }
            }
            if (reply == null) output.http("202 Accepted")
            else output.http("200 OK", reply.toString().toByteArray(), "Content-Type: application/json\r\n")
        } catch (_: IllegalArgumentException) {
            runCatching { output.http("400 Bad Request") }
        } catch (_: java.io.IOException) {
            // The client closed before a complete request or reply.
        }
    }

    internal fun respond(request: JSONObject, connected: () -> Boolean = { true }): JSONObject? {
        val id = request.opt("id")
        val method = request.string("method")
        if (request.string("jsonrpc") != "2.0" || method == null ||
            (id != null && id !is Number && id !is String)
        ) return error(null, -32600, "Invalid Request")
        val params = request.optJSONObject("params") ?: JSONObject()
        if (id == null) {
            if (method == "notifications/cancelled") params.opt("requestId")?.let { inFlight[it]?.set(false) }
            return null
        }
        val result = when (method) {
            "initialize" -> json(
                "protocolVersion" to (params.string("protocolVersion")?.takeIf { it in VERSIONS } ?: VERSIONS.last()),
                "capabilities" to json("tools" to json()),
                "serverInfo" to json("name" to "yoke-android", "version" to BuildConfig.VERSION_NAME),
            )
            "ping" -> json()
            "tools/list" -> json("tools" to (panel?.schema ?: TOOLS))
            "tools/call" -> {
                val active = AtomicBoolean(true)
                if (inFlight.putIfAbsent(id, active) != null) return error(id, -32600, "Duplicate active request ID")
                try {
                    call(params, { active.get() && !closed.get() && scope.active() }, connected)
                } finally {
                    active.set(false)
                    inFlight.remove(id, active)
                }
            }
            "resources/list" -> json("resources" to jsonArray(emptyList()))
            "resources/templates/list" -> json("resourceTemplates" to jsonArray(emptyList()))
            else -> return error(id, -32601, "Method not found")
        }
        return json("jsonrpc" to "2.0", "id" to id, "result" to result)
    }

    private fun call(params: JSONObject, active: () -> Boolean, connected: () -> Boolean): JSONObject {
        val arguments = params.optJSONObject("arguments") ?: json()
        return try {
            check(active()) { "No active Codex turn" }
            val name = params.requiredString("name")
            fun <T> controlCall(
                phase: AiControlPhase, afterTip: String? = null, execute: (AiControlCall) -> CompletableFuture<T>,
            ): T {
                val intent = arguments.requiredString("intent")
                val turn = checkNotNull(scope.turn) { "No Android conversation for this tool request" }
                val access = checkNotNull(control) { "Android Computer Use is unavailable" }
                return awaitCall(active, connected) {
                    access.run(turn, AiToolIntent(name, intent.trim(), phase, afterTip), it, execute)
                }
            }
            val content = if (panel != null) {
                val output = panel.invoke(name, arguments)
                if (name == "use_surface") {
                    val value = JSONObject(output)
                    val result = value.optJSONObject("result")
                    val image = result?.remove("image") as? String
                    listOfNotNull(textContent(value.toString()), image?.let {
                        val mime = requireNotNull(result).getString("mime")
                        require(mime in setOf("image/jpeg", "image/png", "image/webp"))
                        json("type" to "image", "mimeType" to mime, "data" to it)
                    })
                } else listOf(textContent(output))
            } else when (name) {
                "android_snapshot" -> {
                    val width = if (arguments.has("maxWidth")) requireNotNull(arguments.integer("maxWidth")
                        ?.takeIf { it in 1..AndroidSnapshotOptions.MAX_WIDTH }) { "Invalid maxWidth" }.toInt() else 1_280
                    val options = AndroidSnapshotOptions(
                        arguments.boolean("screenshot", true), arguments.boolean("includeTree", true),
                        arguments.boolean("annotate", false), width,
                    )
                    val snapshot = controlCall(AiControlPhase.OBSERVING) { driver.snapshot(options, it) }
                    listOfNotNull(
                        textContent(snapshot.tree.toString()),
                        snapshot.jpeg?.let {
                            json("type" to "image", "mimeType" to "image/jpeg",
                                "data" to Base64.getEncoder().encodeToString(it))
                        },
                    )
                }
                "android_end_control" -> {
                    val turn = checkNotNull(scope.turn) { "No Android conversation for this tool request" }
                    val access = checkNotNull(control) { "Android Computer Use is unavailable" }
                    val ended = awaitCall(active, connected) { access.endControl(turn, it) }
                    listOf(textContent(json("ended" to ended).toString()))
                }
                "android_ask_user" -> {
                    val question = arguments.requiredString("question", 512).trim()
                    val choices = if (!arguments.has("choices")) emptyList() else {
                        val values = arguments.getJSONArray("choices")
                        require(values.length() in 2..4) { "Provide two to four choices or omit choices" }
                        List(values.length()) { (values.get(it) as String).trim() }.also { options ->
                            require(options.distinct().size == options.size && options.all { it.length in 1..60 })
                        }
                    }
                    val request = ControlChat.Question(question, choices, arguments.boolean("multiple", false))
                    val answer = controlCall(AiControlPhase.OBSERVING) { call ->
                        check(call.allowed())
                        requireNotNull(scope.turn).chat.ask(request)
                    }
                    listOf(textContent(json("answer" to answer).toString()))
                }
                "android_act" -> {
                    val action = ScreenAction.parse(arguments, human = false)
                    check(controlCall(AiControlPhase.ACTING, arguments.optionalString("afterTip")) { driver.act(action, it) }) {
                        "Android could not perform the action. Check the current screen and protected controls."
                    }
                    listOf(textContent(json("ok" to true).toString()))
                }
                "android_list_apps" -> {
                    val query = arguments.optionalString("query")
                    listOf(textContent(controlCall(AiControlPhase.OBSERVING) { driver.listApps(query, it) }.toString()))
                }
                "android_launch_app" -> {
                    val packageName = arguments.optionalString("packageName")
                    val appName = arguments.optionalString("appName")
                    require(packageName != null || appName != null) { "Provide packageName or appName" }
                    listOf(textContent(controlCall(AiControlPhase.ACTING) { driver.launchApp(packageName, appName, it) }.toString()))
                }
                "android_shell" -> {
                    val runner = checkNotNull(shell) { "No shell for this session" }
                    val reply = runner.run(arguments.requiredString("command", 48 * 1024), active)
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
                        else ScopedDocuments({ upload.parentFile }, active).read(upload.name)
                    listOf(textContent(file.toString()))
                }
                else -> throw IllegalArgumentException("Unknown Android tool")
            }
            check(active()) { "Codex turn has ended or the request was cancelled" }
            json("content" to jsonArray(content))
        } catch (error: Exception) {
            if (error is InterruptedException) Thread.currentThread().interrupt()
            var cause: Throwable = error
            while ((cause is java.util.concurrent.CompletionException || cause is java.util.concurrent.ExecutionException) &&
                cause.cause != null
            ) cause = requireNotNull(cause.cause)
            val reason = when (cause) {
                is IllegalArgumentException, is IllegalStateException -> cause.message
                else -> "Android tool request failed"
            }
            json("isError" to true, "content" to jsonArray(listOf(textContent(reason ?: "Android tool request failed"))))
        }
    }

    private fun <T> awaitCall(
        requestActive: () -> Boolean, connected: () -> Boolean, start: (() -> Boolean) -> CompletableFuture<T>,
    ): T {
        val waiting = AtomicBoolean(true)
        val deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(callTimeoutMs)
        val pending = start { waiting.get() && System.nanoTime() - deadline < 0 && requestActive() }
        try {
            while (true) {
                check(requestActive() && connected()) { "Android tool request was cancelled" }
                val remaining = deadline - System.nanoTime()
                check(remaining > 0) { "Android tool request timed out" }
                try {
                    return pending.get(minOf(remaining, TimeUnit.MILLISECONDS.toNanos(100)), TimeUnit.NANOSECONDS)
                } catch (_: TimeoutException) {
                    // Observe turn completion, MCP cancellation and transport closure while awaiting phone consent.
                }
            }
        } finally {
            waiting.set(false)
            pending.cancel(false)
        }
    }

    override fun close() {
        if (closed.compareAndSet(false, true)) listener.close()
    }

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

        private fun JSONObject.boolean(name: String, default: Boolean): Boolean =
            if (!has(name)) default else requireNotNull(opt(name) as? Boolean) { "Invalid $name" }

        private fun JSONObject.optionalString(name: String) = if (has(name)) requiredString(name).trim() else null

        private val intent = property("string", "Short, user-facing purpose shown on the phone. Required.")
        private val path = property("string", "Path relative to the shared storage root or current private project. For uploads, read only the exact path provided this turn.")
        private val TOOLS = jsonArray(listOf(
            tool("android_snapshot", "Observe the Android screen. Image pixels and original screen coordinates are related by image.scaleX and image.scaleY.",
                json(
                    "intent" to intent,
                    "screenshot" to property("boolean", "Capture a JPEG. Defaults to true.").put("default", true),
                    "includeTree" to property("boolean", "Include accessibility nodes. Defaults to true.").put("default", true),
                    "annotate" to property("boolean", "Draw numbered Set-of-Mark boxes and attach somId to visible targets when both image and tree are enabled.")
                        .put("default", false),
                    "maxWidth" to property("integer", "Maximum JPEG width in pixels.").put("minimum", 1)
                        .put("maximum", AndroidSnapshotOptions.MAX_WIDTH).put("default", 1_280),
                ), "intent"),
            tool("android_end_control", "Release this turn's phone control and dismiss the overlay as soon as phone interaction is finished. The conversation continues.", json()),
            tool("android_ask_user", "Pause and ask the person on the phone for a decision. Accepts a typed reply or a selection. Cancellation is never approval.",
                json("intent" to intent, "question" to property("string", "A concise question in the user’s language."),
                    "choices" to json("type" to "array", "items" to json("type" to "string"), "minItems" to 2, "maxItems" to 4),
                    "multiple" to property("boolean", "Allow multiple choices.")), "intent", "question"),
            tool("android_act", "Interact with the phone using original screen coordinates, or a nodeId from the latest snapshot.",
                json(
                    "intent" to intent,
                    "afterTip" to property("string", "Short expected result shown on the phone after a successful action."),
                    "action" to property("string", "tap, double_tap, long_press, swipe, drag, scroll, pinch, click, type, key, or wait."),
                    "nodeId" to property("string", "Prefer a nodeId from the latest snapshot for click or type."),
                    "x" to property("number", "Original screen X. For type, tap to focus when nodeId is absent."),
                    "y" to property("number", "Original screen Y."),
                    "x1" to property("number", "Swipe or drag start X."), "y1" to property("number", "Swipe or drag start Y."),
                    "x2" to property("number", "Swipe or drag end X."), "y2" to property("number", "Swipe or drag end Y."),
                    "durationMs" to property("integer", "Gesture duration, or required wait duration (max 5000 ms)."),
                    "holdMs" to property("integer", "Drag hold before moving."),
                    "cx" to property("number", "Pinch center X."), "cy" to property("number", "Pinch center Y."),
                    "startSpan" to property("number", "Starting distance between the two fingers in screen pixels."),
                    "endSpan" to property("number", "Ending distance between the two fingers in screen pixels."),
                    "text" to property("string", "Text to enter."),
                    "clear" to property("boolean", "Replace existing text. Defaults to false."),
                    "submit" to property("boolean", "Send IME Enter after typing. Defaults to false."),
                    "key" to property("string", "Home, Back, Recents, Notifications, QuickSettings, Enter, Backspace, or Delete."),
                    "deltaX" to property("number", "Horizontal scroll distance."),
                    "deltaY" to property("number", "Vertical scroll distance."),
                ), "intent", "action"),
            tool("android_list_apps", "List up to 80 launchable apps. The optional query matches app names or package names.",
                json("intent" to intent, "query" to property("string", "Substring to filter by.")), "intent"),
            tool("android_launch_app", "Open a launchable app and report the foreground package. Supply packageName or an unambiguous appName.",
                json("intent" to intent, "packageName" to property("string", "Exact Android package."),
                    "appName" to property("string", "App label or an unambiguous substring.")), "intent"),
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
