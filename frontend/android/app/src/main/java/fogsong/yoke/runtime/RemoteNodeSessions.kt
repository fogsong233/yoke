package fogsong.yoke.runtime

import fogsong.yoke.control.AiControlCoordinator
import fogsong.yoke.control.AiControlSession
import fogsong.yoke.control.AiControlTurn
import fogsong.yoke.control.LeasePermit
import fogsong.yoke.control.ToolScope
import fogsong.yoke.core.CenterReply
import fogsong.yoke.core.json
import fogsong.yoke.core.jsonArray
import fogsong.yoke.core.requiredString
import fogsong.yoke.core.sanitizeDiagnostic
import fogsong.yoke.core.string
import fogsong.yoke.kernel.AgentSession
import fogsong.yoke.kernel.DeviceKernel as K

import java.io.File
import java.util.concurrent.CompletableFuture
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import org.json.JSONArray
import org.json.JSONObject

private val actions = K.AGENT_ACTIONS.split('/')
private fun Boolean.flag() = if (this) 1L else 0L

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
    val busy get() = sessions.values.any { it.machine.running != 0L }

    private inner class Entry(val id: String, val workspace: String?, val state: JSONObject, val machine: AgentSession) {
        val controlSession = AiControlSession(owner(), id, workspace ?: id, remote = true)
        val config = state.getJSONObject("config").apply { remove("providerEnv") }
        val task get() = machine.task != 0L
        val usage get() = state.getJSONObject("usage")
        var context: JSONObject? = null
        @Volatile var tools: JSONObject? = null
        var running: Turn? = null
        var stopped = CompletableFuture.completedFuture(Unit)

        fun publish(name: String? = null, arg: Any? = null, command: Int? = null) {
            val active = running
            val event = when {
                command != null -> K.AGENT_REPLY
                name == "runState" -> K.AGENT_SETTLED
                else -> K.AGENT_STATUS
            }
            if (machine.step(event, machine.generation, (active != null).flag(), -1, command?.toLong() ?: 0L) != K.AGENT_EMIT ||
                !connected()) return
            val busy = machine.running != 0L
            val interrupting = machine.interrupting != 0L
            val status = json("state" to JSONObject(state.toString()), "running" to busy,
                "runState" to if (busy) "working" else "idle", "nativeSteer" to true, "canSteer" to !interrupting,
                "interruptPending" to interrupting, "background" to JSONArray(),
                "effort" to (active?.selection?.effort ?: config.string("effort")))
            emit(json("id" to id, "status" to status).apply {
                if (machine.turn != 0L) put("turn", machine.turn)
                if (name != null) put("name", name).put("args", JSONArray().put(arg))
            })
        }
    }

    fun handle(method: String, request: JSONObject, reply: CenterReply) {
        val id = request.requiredString("id")
        when (method) {
            "restore", "restore_task" -> {
                val state = request.getJSONObject("state")
                val machine = sessions[id]?.machine ?: AgentSession()
                val task = state.getJSONObject("config").opt("task") == true
                when (machine.step(K.AGENT_RESTORE, (method == "restore_task").flag(), task.flag(),
                    (state.optJSONObject("usage") != null).flag())) {
                    K.AGENT_RESTORE -> sessions[id] = Entry(id, request.string("workspaceId"), state, machine)
                    K.AGENT_IGNORE -> Unit
                    else -> throw IllegalArgumentException("Invalid session")
                }
            }
            "destroy" -> sessions.remove(id)?.let { destroy(it, revoke = true) }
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
        val command = actions.indexOf(action)
        val effect = when (command) {
            K.AGENT_SEND -> {
                require(value is String) { "Missing prompt" }
                require(args.isNull(1) || args.optJSONObject(1) != null) { "Invalid uploads" }
                val raw = args.opt(2) as? Number
                val number = raw?.toLong()?.takeIf { it.toDouble() == raw.toDouble() } ?: 0L
                val count = sessions.values.count { it.machine.running != 0L }
                val backend = s.config.string("backend")
                s.machine.step(command, number, count.toLong(), 4, (backend != null && backend != "codex").flag())
            }
            K.AGENT_STEER -> s.machine.step(command, ((value as? String)?.trim() == "/compact").flag(),
                0, turn?.pending ?: 0L)
            else -> s.machine.step(command)
        }
        val result: Any? = when (effect) {
            K.AGENT_BUSY -> error("Session is busy")
            K.AGENT_LIMIT -> error("Android is already running four turns")
            K.AGENT_MODEL_UNAVAILABLE -> error("Android requires a Codex model")
            K.AGENT_INVALID_TURN -> throw IllegalArgumentException("Invalid turn")
            K.AGENT_STEER_LIMIT -> error("Too many pending messages")
            K.AGENT_FALSE -> false
            K.AGENT_TRUE -> true
            K.AGENT_SEND -> {
                try {
                    val next = Turn(s)
                    s.running = next
                    aiControl?.turnStarted(next.controlTurn)
                    next.send(value as String, args.optJSONObject(1))
                } catch (error: Exception) {
                    s.running?.finish(null)
                    s.publish(command = command)
                    throw error
                }
                s.publish("runState", "working", command)
                progress()
                return reply(null, null)
            }
            K.AGENT_STEER -> return checkNotNull(turn).steer(args.getString(0), args.getString(1), args.optJSONObject(2), reply)
            K.AGENT_INTERRUPT -> {
                checkNotNull(turn).interrupt()
                true
            }
            K.AGENT_ABORT -> {
                turn?.finish(null)
                // Center also aborts idle sessions when archiving a workspace.
                closeControl(s)
                null
            }
            K.AGENT_SESSION_ID -> {
                if (s.state.string("sessionId") != value) closeControl(s)
                s.state.put("sessionId", value as? String ?: JSONObject.NULL)
                s.context = null
                null
            }
            K.AGENT_USAGE -> { s.state.put("usage", args.getJSONObject(0)); null }
            K.AGENT_MODEL -> {
                s.config.put("model", args.getString(0)).put("effort", args.opt(1) as? String).put("fast", args.optBoolean(2))
                null
            }
            K.AGENT_EFFORT, K.AGENT_GOAL -> { s.config.put(action, value as? String); null }
            K.AGENT_FAST -> { s.config.put("fast", args.getBoolean(0)); null }
            K.AGENT_TOOLS -> {
                // A revoke followed by a regrant cannot revive an earlier turn.
                s.tools = args.optJSONObject(0)
                null
            }
            K.AGENT_CONTEXT -> s.context?.let {
                val tokens = it.getLong("tokens")
                val window = it.getLong("window")
                json("totalTokens" to tokens, "maxTokens" to window, "percentage" to 100.0 * tokens / window,
                    "model" to s.config.string("model"))
            }
            K.AGENT_INFO -> limits.info()
            else -> error("Unsupported Codex action")
        }
        s.publish(command = command)
        reply(result, null)
    }

    private fun destroy(entry: Entry, revoke: Boolean) {
        if (entry.machine.step(K.AGENT_DESTROY) != K.AGENT_DESTROY) return
        entry.running?.finish(null)
        if (revoke) closeControl(entry) else aiControl?.closeSession(entry.controlSession)
    }

    private fun closeControl(entry: Entry) {
        aiControl?.closeSession(entry.controlSession)
        entry.workspace?.let(permit)?.let(revokeLegacy)
    }

    private inner class Turn(val entry: Entry) {
        private val generation = entry.machine.generation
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
        @Volatile private var interrupt = false
        val pending get() = mapper.pending.size.toLong()

        private fun valid() = live && connected()
        private fun schedule(block: () -> Unit) {
            post { if (connected() && entry.machine.step(K.AGENT_CURRENT, generation) == K.AGENT_TRUE) block() }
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
            mapper.pending.add(id)
            worker.execute {
                val accepted = runCatching {
                    val input = input(text, files)
                    check(valid() && !interrupt)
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
        old.forEach { destroy(it, revoke = false) }
        limits = CodexLimits()
    }
}
