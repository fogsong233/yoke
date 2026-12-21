package fogsong.yoke.runtime

import fogsong.yoke.control.AiControlCoordinator
import fogsong.yoke.control.AiControlSession
import fogsong.yoke.control.AiControlTurn
import fogsong.yoke.control.ComputerUse
import fogsong.yoke.control.LocalMcpServer
import fogsong.yoke.control.ToolScope
import fogsong.yoke.core.NodeMessage
import fogsong.yoke.core.NodeStore
import fogsong.yoke.core.ScopedDocuments
import fogsong.yoke.core.UiText
import fogsong.yoke.core.json
import fogsong.yoke.core.jsonArray
import fogsong.yoke.core.string

import android.os.Handler
import android.util.Log
import java.io.File
import java.security.MessageDigest
import java.util.concurrent.CompletableFuture
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import org.json.JSONObject

internal class NodeSessions(
    private val main: Handler,
    private val store: NodeStore,
    private val paths: RuntimePaths,
    private val driver: ComputerUse,
    private val documents: ScopedDocuments,
    private val progress: (Boolean, String) -> Unit,
    private val message: (NodeMessage) -> Unit,
    private val startRuntime: ((ToolScope, (RpcFrame.Notification) -> Unit, () -> Unit) -> CodexRuntime)? = null,
    private val vpnSocket: ((java.net.InetAddress, Int) -> java.net.Socket)? = null,
    private val aiControl: AiControlCoordinator? = null,
    accountChanged: (CodexStatus) -> Unit,
) : AutoCloseable {
    private data class TurnInput(val workspace: String, val request: String, val text: String)

    private class Work(
        val controlTurn: AiControlTurn?,
        val connected: () -> Boolean,
        val input: TurnInput?,
    ) {
        val active = AtomicBoolean(true)
        val accepted = CompletableFuture<NodeMessage>()
        var duplicateWaiters = 0
        var prompt: NodeMessage? = null
        var threadId: String? = null
        var turnId: String? = null
        var finished = false
    }

    private val worker = ScheduledThreadPoolExecutor(1).apply {
        setKeepAliveTime(WORKER_IDLE_SECONDS, TimeUnit.SECONDS)
        allowCoreThreadTimeOut(true)
        setRemoveOnCancelPolicy(true)
        setExecuteExistingDelayedTasksAfterShutdownPolicy(false)
    }
    private val runtime = AtomicReference<CodexRuntime?>()
    private val closed = AtomicBoolean()
    private val roots by lazy { writeAndroidCaBundle(paths.caBundle) }
    val accounts = CodexAccounts(main, worker, paths, ::stopRuntime, ::newProxy, accountChanged)
    private var running: Work? = null
    val busy: Boolean get() = running != null

    init {
        worker.execute { store.recoverInterrupted() }
    }

    fun submit(
        workspaceId: String,
        requestId: String,
        prompt: String,
        controlTurn: AiControlTurn?,
        connected: () -> Boolean,
        selection: CodexSelection,
        reply: (JSONObject) -> Unit,
    ) {
        val input = TurnInput(workspaceId, requestId, prompt)
        val current = running
        if (current != null) {
            val existing = store.existingPrompt(workspaceId, requestId, prompt)
            if (existing != null) {
                reply(accepted(existing, duplicate = true))
                return
            }
            check(current.input == input) { "A Codex task is already active" }
            check(current.duplicateWaiters < 8) { "Too many duplicate requests" }
            current.duplicateWaiters++
            current.accepted.whenComplete { stored, error ->
                main.post {
                    if (error == null) reply(accepted(stored, duplicate = true))
                    else reply(json("type" to "node_error", "error" to "Could not persist the prompt"))
                }
            }
            return
        }
        check(accounts.status.login == null) { UiText.finish_or_cancel_codex_sign_in_first }
        val options = accounts.status.catalog.resolve(selection)
        val work = begin(controlTurn, connected, UiText.starting_codex, input)
        worker.execute {
            try {
                val (stored, fresh) = store.beginTurn(workspaceId, requestId, prompt)
                main.post { reply(accepted(stored, duplicate = !fresh)) }
                work.accepted.complete(stored)
                if (!fresh) {
                    finish(work, null)
                    return@execute
                }
                work.prompt = stored
                changed(stored)
                main.post {
                    if (running === work && work.active.get() && work.connected()) {
                        work.controlTurn?.let { turn ->
                            aiControl?.turnStarted(turn)
                            turn.chat.user(prompt)
                            turn.chat.steer = { message, done ->
                                schedule {
                                    val key = java.util.UUID.randomUUID().toString()
                                    val ok = runCatching {
                                        check(work.active.get() && work.connected() && !work.finished)
                                        requireNotNull(runtime.get()).request("turn/steer", json(
                                            "threadId" to requireNotNull(work.threadId), "expectedTurnId" to requireNotNull(work.turnId),
                                            "clientUserMessageId" to key, "input" to jsonArray(listOf(json(
                                                "type" to "text", "text" to message, "text_elements" to jsonArray(emptyList()))))))
                                    }.isSuccess
                                    if (ok) runCatching { changed(store.interjection(workspaceId, key, message)) }
                                    main.post { done(ok) }
                                }
                            }
                        }
                    }
                }
                val hash = MessageDigest.getInstance("SHA-256").digest(workspaceId.toByteArray())
                    .joinToString("") { "%02x".format(it) }
                val cwd = File(paths.home, "workspaces/$hash")
                check(cwd.isDirectory || cwd.mkdirs()) { "Cannot create Android workspace" }
                val current = open(work, cwd)
                val savedThreadId = store.threadId(workspaceId)
                val threadId = openAndroidThread(current::request, cwd.absolutePath, savedThreadId, options.model) {
                    changed(store.reportMissingRollout(stored))
                }
                store.setThreadId(workspaceId, threadId)
                work.threadId = threadId
                check(work.active.get()) { "Turn was stopped" }
                val turn = current.request("turn/start", json(
                    "threadId" to threadId,
                    "clientUserMessageId" to stored.msgId,
                    "input" to jsonArray(listOf(json("type" to "text", "text" to prompt, "text_elements" to jsonArray(emptyList())))),
                ).apply {
                    options.baseModel?.let { put("model", it) }
                    options.effort?.let { put("effort", it) }
                }).optJSONObject("turn")
                work.turnId = requireNotNull(turn?.string("id")) { "Codex returned no turn ID" }
                if (turn?.string("status") in listOf("completed", "interrupted", "failed")) {
                    event(work, RpcFrame.Notification("turn/completed", json("threadId" to threadId, "turn" to turn)))
                }
                main.post { if (running === work) progress(true, UiText.codex_is_working) }
            } catch (error: Exception) {
                work.accepted.completeExceptionally(error)
                val reason = reason(error, work)
                if (work.prompt == null) main.post { reply(json("type" to "node_error", "error" to reason)) }
                finish(work, reason)
            }
        }
    }

    private fun begin(turn: AiControlTurn?, connected: () -> Boolean, status: String, input: TurnInput): Work {
        check(!closed.get() && running == null) { "A Codex task is already active" }
        return Work(turn, connected, input).also {
            running = it
            progress(true, status)
        }
    }

    private fun accepted(stored: NodeMessage, duplicate: Boolean) =
        json("type" to "node_turn_accepted", "message" to stored.wire(), "duplicate" to duplicate)

    private fun stopRuntime() {
        runtime.get()?.let {
            it.close()
            it.awaitStop()
            runtime.compareAndSet(it, null)
        }
    }

    fun newProxy(onAudit: (String) -> Unit = {}): LocalProxy {
        require(paths.binary.isFile && paths.binary.canExecute()) { "Codex ARM64 runtime is missing" }
        roots
        return LocalProxy(LocalProxy.OPENAI_DOMAINS, { event ->
            Log.i("ArteamNode", event)
            onAudit(event)
        }, publicWeb = true, vpnSocket = vpnSocket)
    }

    private fun open(work: Work, cwd: File): CodexRuntime {
        stopRuntime()
        check(work.active.get() && !closed.get()) { "Task was stopped" }
        val scope = ToolScope(work.controlTurn) { work.active.get() && work.connected() && !closed.get() }
        val notification: (RpcFrame.Notification) -> Unit = { schedule { event(work, it) } }
        val exited = { schedule { finish(work, "Codex exited before the turn finished") } }
        val current = startRuntime?.invoke(scope, notification, exited) ?: run {
            val proxy = newProxy()
            val mcp = try {
                LocalMcpServer(driver, documents, scope, shell = AndroidShell(cwd, paths, proxy), control = aiControl)
            } catch (error: Exception) {
                proxy.close()
                throw error
            }
            CodexRuntime(paths, proxy, mcp, notification, exited)
        }
        runtime.set(current)
        check(work.active.get() && !closed.get()) {
            current.close()
            "Task was stopped"
        }
        current.initialize()
        return current
    }

    private fun event(work: Work, event: RpcFrame.Notification) {
        if (work.finished || work.threadId == null || event.params.string("threadId") != work.threadId) return
        if (event.params.string("turnId") == work.turnId) work.controlTurn?.chat?.receive(event)
        when (event.method) {
            "item/completed" -> {
                if (event.params.string("turnId") != work.turnId) return
                val item = event.params.optJSONObject("item") ?: return
                if (item.string("type") != "agentMessage") return
                val id = item.string("id") ?: return
                val body = item.string("text") ?: return
                val prompt = work.prompt ?: return
                try {
                    store.assistant(prompt.workspaceId, id, body).forEach(::changed)
                } catch (_: Exception) {
                    runtime.get()?.close()
                    finish(work, "Could not persist the Codex response")
                }
            }
            "turn/completed" -> {
                val turn = event.params.optJSONObject("turn") ?: return
                if (turn.string("id") != work.turnId) return
                val error = when (turn.string("status")) {
                    "completed" -> null
                    "interrupted" -> "Codex turn was interrupted"
                    else -> "Codex turn failed"
                }
                finish(work, error)
            }
        }
    }

    private fun finish(work: Work, error: String?) {
        if (work.finished) return
        work.finished = true
        work.active.set(false)
        main.post { work.controlTurn?.let { aiControl?.turnEnded(it) } }
        try {
            work.prompt?.let { store.finishTurn(it, error)?.let(::changed) }
        } finally {
            // The MCP server is scoped to this turn. A later turn always opens a new process.
            try {
                stopRuntime()
            } finally {
                main.post {
                    if (running === work) {
                        running = null
                        progress(false, if (error == null) UiText.waiting_for_local_tasks else UiText.the_previous_codex_task_finished)
                    }
                }
            }
        }
    }

    private fun changed(record: NodeMessage) {
        main.post { if (!closed.get()) message(record) }
    }

    private fun reason(error: Exception, work: Work): String = when {
        !work.active.get() -> "Codex task was stopped"
        !paths.binary.isFile -> "Codex ARM64 runtime is missing. Package it with scripts/fetch-codex-android.mjs."
        error is IllegalArgumentException -> error.message ?: "Invalid Codex request"
        else -> "Codex could not start or resume this turn"
    }

    private fun schedule(task: () -> Unit) {
        try {
            worker.execute(task)
        } catch (_: RejectedExecutionException) {
            if (!closed.get()) throw IllegalStateException("Codex worker is closed")
        }
    }

    fun interrupt(session: AiControlSession? = null) {
        val work = running ?: return
        if (session != null && work.controlTurn?.session != session) return
        work.active.set(false)
        work.controlTurn?.let { aiControl?.turnEnded(it) }
        runtime.get()?.close()
        schedule { finish(work, "Codex task was stopped") }
    }

    override fun close() {
        if (!closed.compareAndSet(false, true)) return
        interrupt()
        runtime.get()?.close()
        accounts.close()
        worker.execute(::stopRuntime)
        worker.shutdown()
    }

    fun awaitClose() {
        worker.awaitTermination(50, TimeUnit.SECONDS)
    }
}
