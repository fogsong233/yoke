package fogsong.yoke.runtime

import fogsong.yoke.control.AiControlCoordinator
import fogsong.yoke.control.AiControlSession
import fogsong.yoke.control.AiControlTurn
import fogsong.yoke.control.LeasePermit
import fogsong.yoke.control.ToolScope
import fogsong.yoke.core.CenterReply
import fogsong.yoke.core.json
import fogsong.yoke.core.jsonArray
import fogsong.yoke.core.number
import fogsong.yoke.core.requiredString
import fogsong.yoke.core.sanitizeDiagnostic
import fogsong.yoke.core.string

import java.io.File
import java.util.concurrent.CompletableFuture
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import org.json.JSONArray
import org.json.JSONObject

// Center commands, snapshots and notifications are serialized on the node looper.
// Each active turn gets a separate IO queue, process, tool grant and upload set.
internal class RemoteNodeSessions(
    private val workspaces: AndroidWorkspaces,
    private val uploadDir: File,
    private val post: (() -> Unit) -> Unit,
    private val open: (RemoteLaunch) -> RemoteRuntime,
    private val emit: (JSONObject) -> Unit,
    private val call: ToolCall,
    private val connected: () -> Boolean,
    private val permit: (String) -> LeasePermit?,
    private val defaults: () -> CodexSelection,
    private val progress: () -> Unit,
    private val quota: (JSONObject) -> Unit,
    private val owner: () -> String = { "center" },
    private val aiControl: AiControlCoordinator? = null,
    private val revokeLegacy: (LeasePermit) -> Unit = {},
) {
    private val sessions = mutableMapOf<String, Entry>()
    private var limits = CodexLimits()
    val busy get() = sessions.values.any { it.running != null }

    private inner class Entry(val id: String, val workspace: String?, val state: JSONObject) {
        val controlSession = AiControlSession(owner(), id, workspace ?: id, remote = true)
        val config = state.getJSONObject("config").apply { remove("providerEnv") }
        val task = config.opt("task") == true
        val usage get() = state.getJSONObject("usage")
        var turn: Long? = null
        var context: JSONObject? = null
        @Volatile var tools: JSONObject? = null
        var running: Turn? = null
        var stopped = CompletableFuture.completedFuture(Unit)

        fun publish(name: String? = null, arg: Any? = null) {
            if (sessions[id] !== this || !connected()) return
            val active = running
            val runState = if (active != null) "working" else "idle"
            val status = json("state" to JSONObject(state.toString()), "running" to (active != null),
                "runState" to runState, "canSteer" to (active?.interrupt != true),
                "interruptPending" to (active?.interrupt == true), "background" to JSONArray(),
                "effort" to (active?.selection?.effort ?: config.string("effort")))
            emit(json("id" to id, "status" to status).apply {
                turn?.let { put("turn", it) }
                if (name != null) put("name", name).put("args", JSONArray().put(arg))
            })
        }
    }

    fun handle(method: String, request: JSONObject, reply: CenterReply) {
        val id = request.requiredString("id")
        when (method) {
            "restore", "restore_task" -> {
                val state = request.getJSONObject("state")
                val entry = Entry(id, request.string("workspaceId"), state)
                require((method == "restore_task") == entry.task && state.optJSONObject("usage") != null) { "Invalid session" }
                if (id !in sessions) sessions[id] = entry
            }
            "destroy" -> sessions.remove(id)?.let {
                it.running?.finish(null)
                closeControl(it)
            }
            "action" -> {
                val entry = requireNotNull(sessions[id]) { "No such session" }
                return action(entry, request.requiredString("action"), request.getJSONArray("args"), reply)
            }
            else -> error("Unknown session operation")
        }
        reply(null, null)
    }

    private fun action(s: Entry, action: String, args: JSONArray, reply: CenterReply) {
        val value = args.opt(0)
        val turn = s.running
        val result: Any? = when (action) {
            "send" -> {
                check(turn == null) { "Session is busy" }
                check(sessions.values.count { it.running != null } < 4) { "Android is already running four turns" }
                check(s.config.string("backend") in listOf(null, "codex")) { "Android requires a Codex model" }
                val text = requireNotNull(args.opt(0) as? String) { "Missing prompt" }
                val files = if (args.isNull(1)) null else args.getJSONObject(1)
                val number = args.getLong(2)
                val next = Turn(s)
                s.turn = number
                s.running = next
                aiControl?.turnStarted(next.controlTurn)
                next.send(text, files)
                s.publish("runState", "working")
                progress()
                return reply(null, null)
            }
            "steer" -> {
                if (turn == null || turn.interrupt || args.getString(0).trim() == "/compact") false
                else return turn.steer(args.getString(0), args.getString(1), args.optJSONObject(2), reply)
            }
            "interrupt" -> {
                if (turn == null) false else {
                    turn.interrupt()
                    true
                }
            }
            "abort" -> {
                turn?.finish(null)
                // Center also aborts idle sessions when archiving a workspace.
                closeControl(s)
                null
            }
            "sessionId" -> {
                check(turn == null)
                if (s.state.string("sessionId") != value) closeControl(s)
                s.state.put("sessionId", value as? String ?: JSONObject.NULL)
                s.context = null
                null
            }
            "usage" -> { s.state.put("usage", args.getJSONObject(0)); null }
            "model" -> {
                s.config.put("model", args.getString(0)).put("effort", args.opt(1) as? String).put("fast", args.optBoolean(2))
                null
            }
            "effort", "goal" -> { s.config.put(action, value as? String); null }
            "fast" -> { s.config.put("fast", args.getBoolean(0)); null }
            "tools" -> {
                // A revoke followed by a regrant cannot revive an earlier turn.
                s.tools = args.optJSONObject(0)
                return reply(null, null)
            }
            "context" -> s.context?.let {
                val tokens = it.getLong("tokens")
                val window = it.getLong("window")
                json("totalTokens" to tokens, "maxTokens" to window, "percentage" to 100.0 * tokens / window,
                    "model" to s.config.string("model"))
            }
            "info" -> limits.info()
            else -> error("Unsupported Codex action")
        }
        s.publish()
        reply(result, null)
    }

    private fun closeControl(entry: Entry) {
        aiControl?.closeSession(entry.controlSession)
        entry.workspace?.let(permit)?.let(revokeLegacy)
    }

    private inner class Turn(val entry: Entry) {
        private val worker = Executors.newSingleThreadExecutor()
        private val started = System.currentTimeMillis()
        private val uploads = TurnUploads(uploadDir)
        private val previous = entry.stopped
        private val done = CompletableFuture<Unit>()
        private val requestTools = entry.tools
        private val cwd = entry.config.string("cwd").orEmpty()
        private val saved = entry.state.string("sessionId")
        val controlTurn = AiControlTurn(entry.controlSession, entry.workspace?.let(permit))
        private val fast = entry.config.optBoolean("fast")
        private val fallback = defaults()
        val selection = CodexSelection(entry.config.string("model") ?: fallback.model,
            entry.config.string("effort") ?: fallback.effort.takeIf { entry.config.string("model") in listOf(null, fallback.model) })
        private val mapper = CodexStream({ name, arg ->
            if (name == "context") entry.context = arg as JSONObject
            entry.publish(name, arg)
        }, limits, quota)
        @Volatile private var live = true
        @Volatile private var runtime: RemoteRuntime? = null
        @Volatile private var threadId: String? = null
        @Volatile private var turnId: String? = null
        @Volatile var interrupt = false
            private set

        private fun valid() = live && connected()
        private fun schedule(block: () -> Unit) {
            post { if (valid() && entry.running === this) block() }
        }

        fun send(text: String, files: JSONObject?) {
            if (aiControl != null) {
                controlTurn.chat.user(text)
                controlTurn.chat.steer = { message, doneSending ->
                    worker.execute {
                        val ok = runCatching {
                            check(valid() && !interrupt)
                            requireNotNull(runtime).request("turn/steer", json("threadId" to requireNotNull(threadId),
                                "expectedTurnId" to requireNotNull(turnId),
                                "clientUserMessageId" to java.util.UUID.randomUUID().toString(),
                                "input" to input(message, null)))
                        }.isSuccess
                        post { doneSending(ok) }
                    }
                }
            }
            entry.stopped = done
            worker.execute {
                try {
                    previous.get(6, TimeUnit.SECONDS)
                    check(valid())
                    val home = if (entry.task) workspaces.privateTaskDir(entry.id) else null
                    val directory = if (entry.task) workspaces.taskCwd(entry.id) else workspaces.cwd(cwd)
                    val grant = requestTools?.let { tools ->
                        PanelGrant(entry.id, tools, entry.task, { valid() && entry.tools === tools }, call)
                    }
                    val input = input(text, files)
                    check(valid())
                    val server = open(RemoteLaunch(directory, home, ToolScope(controlTurn) { valid() && !interrupt }, grant, uploads,
                        { frame -> schedule { notification(frame) } },
                        { schedule { finish(stream("error", "Codex exited before the turn finished")) } }))
                    runtime = server
                    if (!valid()) {
                        server.close()
                        return@execute
                    }
                    server.initialize()
                    check(valid())
                    if (interrupt) return@execute
                    val thread = openAndroidThread(server::request, directory.absolutePath, saved,
                        selection.model, fast) {
                        schedule {
                            entry.context = null
                            entry.publish("event", stream("notice", "Codex history unavailable. Starting a fresh thread.").put("level", "warning"))
                        }
                    }
                    threadId = thread
                    schedule {
                        entry.state.put("sessionId", thread)
                        entry.publish()
                    }
                    check(valid())
                    if (interrupt) return@execute
                    if (text.trim() == "/compact") {
                        server.request("thread/compact/start", json("threadId" to thread))
                    } else {
                        val params = json("threadId" to thread, "input" to input,
                            "summary" to "detailed", "serviceTier" to if (fast) "priority" else "default")
                        selection.model?.let { params.put("model", it.removeSuffix("[1m]")) }
                        selection.effort?.let { params.put("effort", it) }
                        val context = grant?.instructions ?: "No panel actions are authorized this turn."
                        params.put("additionalContext", json("panel" to json("kind" to "application", "value" to context)))
                        val turn = server.request("turn/start", params).getJSONObject("turn")
                        turnId = turn.requiredString("id")
                        if (turn.string("status") in listOf("completed", "interrupted", "failed")) {
                            schedule { notification(RpcFrame.Notification("turn/completed", json("threadId" to thread, "turn" to turn))) }
                        }
                    }
                } catch (error: Exception) {
                    val reason = when (error) {
                        is IllegalArgumentException, is IllegalStateException, is CodexRpcError -> sanitizeDiagnostic(error.message.orEmpty())
                        else -> "Unable to start Codex. Check the Android login and workspace."
                    }
                    schedule { finish(stream("error", reason)) }
                }
            }
        }

        private fun input(text: String, files: JSONObject?): JSONArray {
            val prompt = uploads.prompt(text, files)
            val input = JSONArray().put(json("type" to "text", "text" to prompt, "text_elements" to JSONArray()))
            for (file in uploads.files.values) {
                if (file.absolutePath in prompt && file.extension in listOf("jpg", "jpeg", "png", "gif", "webp")) {
                    input.put(json("type" to "localImage", "path" to file.absolutePath))
                }
            }
            return input
        }

        fun steer(text: String, id: String, files: JSONObject?, reply: CenterReply) {
            check(mapper.pending.size < 16) { "Too many pending messages" }
            mapper.pending.add(id)
            worker.execute {
                val accepted = runCatching {
                    val input = input(text, files)
                    check(valid())
                    requireNotNull(runtime).request("turn/steer", json("threadId" to threadId, "expectedTurnId" to requireNotNull(turnId),
                        "clientUserMessageId" to id, "input" to input))
                }.isSuccess
                post {
                    if (!accepted) mapper.pending.remove(id)
                    else if (aiControl != null) controlTurn.chat.user(text)
                    reply(accepted, null)
                }
            }
        }

        fun interrupt() {
            if (interrupt) return
            interrupt = true
            aiControl?.turnEnded(controlTurn)
            worker.execute {
                if (valid()) runCatching {
                    requireNotNull(runtime).request("turn/interrupt", json("threadId" to threadId, "turnId" to requireNotNull(turnId)))
                }.onFailure { schedule { finish(stream("result").put("interrupted", true)) } }
            }
        }

        private fun notification(frame: RpcFrame.Notification) {
            val params = frame.params
            if (frame.method != "account/rateLimits/updated" &&
                (threadId == null || params.string("threadId") != threadId)) return
            val id = params.string("turnId") ?: params.optJSONObject("turn")?.string("id")
            if (turnId != null && id != null && turnId != id) return
            if (frame.method == "turn/started") turnId = id
            try {
                if (aiControl != null) controlTurn.chat.receive(frame)
                mapper.receive(frame, entry.usage)?.let(::finish)
            } catch (_: Exception) {
                finish(stream("error", "Invalid Codex event"))
            }
        }

        fun finish(terminal: JSONObject?) {
            if (!live) return
            live = false
            aiControl?.turnEnded(controlTurn)
            runtime?.close()
            worker.execute {
                try {
                    runtime?.let { it.close(); it.awaitStop() }
                    done.complete(Unit)
                } catch (error: Exception) {
                    done.completeExceptionally(error)
                } finally {
                    uploads.clear()
                }
            }
            worker.shutdown()
            mapper.closeTools()
            entry.running = null
            entry.usage.addCount("turns", 1)
            entry.usage.addCount("duration_ms", System.currentTimeMillis() - started)
            if (mapper.pending.isNotEmpty()) entry.publish("unread", jsonArray(mapper.pending))
            if (terminal != null) {
                if (terminal.string("kind") == "result") {
                    entry.context?.let { terminal.put("context", it) }
                    selection.effort?.let { terminal.put("effort", it) }
                }
                entry.publish("event", terminal)
            }
            entry.publish("runState", "idle")
            progress()
        }
    }

    fun emergency() {
        sessions.values.toList().forEach { it.running?.finish(stream("result").put("interrupted", true)) }
    }

    fun disconnect() {
        val old = sessions.values.toList()
        sessions.clear()
        old.forEach {
            it.running?.finish(null)
            aiControl?.closeSession(it.controlSession)
        }
        limits = CodexLimits()
    }
}
