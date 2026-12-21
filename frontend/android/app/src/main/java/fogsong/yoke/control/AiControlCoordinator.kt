package fogsong.yoke.control

import android.os.Handler
import android.os.SystemClock
import java.util.ArrayDeque
import java.util.UUID
import java.util.concurrent.CompletableFuture
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow

internal data class AiControlSession(val owner: String, val sessionId: String, val workspaceId: String, val remote: Boolean = false)

/** One identity per MCP server, even when the conversation resumes the same Codex thread. */
internal class AiControlTurn(val session: AiControlSession, val legacyPermit: LeasePermit?) {
    val chat by lazy { ControlChat() }
}

internal data class AiToolIntent(
    val toolName: String,
    val intent: String,
    val phase: AiControlPhase,
    val afterTip: String? = null,
)

internal data class AiControlCall(
    val permit: LeasePermit,
    val allowed: () -> Boolean,
    val showCue: (AiVisualTarget, Long) -> Unit,
)

internal interface AiToolAccess {
    fun endControl(turn: AiControlTurn, active: () -> Boolean): CompletableFuture<Boolean>
    fun <T> run(
        turn: AiControlTurn, tool: AiToolIntent, active: () -> Boolean,
        execute: (AiControlCall) -> CompletableFuture<T>,
    ): CompletableFuture<T>
}

/** Owns authorization and serializes the device tools on the node looper. */
internal class AiControlCoordinator(
    private val main: Handler,
    private val leases: ControlLeases,
    private val overlay: AiControlOverlayContract,
    initialPolicy: AiControlScope,
    private val persistPolicy: (AiControlScope) -> Unit,
    private val setupProblem: () -> String?,
    private val blocked: () -> Boolean,
    private val present: (PendingAiConsent, Long, AiControlSession) -> Unit,
    private val dismiss: (String) -> Unit,
    private val elapsed: () -> Long = SystemClock::elapsedRealtime,
    private val wallClock: () -> Long = System::currentTimeMillis,
    private val consentTimeoutMs: Long = AI_CONSENT_TIMEOUT_MS,
) : AiToolAccess {
    private class Work<T>(
        val turn: AiControlTurn,
        val tool: AiToolIntent,
        val active: () -> Boolean,
        val result: CompletableFuture<T>,
        val execute: (AiControlCall) -> CompletableFuture<T>,
        val deadline: Long,
    ) {
        var autoTried = false
        fun valid() = !result.isDone && active()
        fun fail(reason: String) = result.completeExceptionally(IllegalStateException(reason))
    }

    private data class Grant(val turn: AiControlTurn, val scope: AiControlScope, val permit: LeasePermit) {
        fun matches(other: AiControlTurn) =
            if (scope == AiControlScope.THIS_SESSION) turn.session == other.session else turn === other
    }
    private data class Prompt(val work: Work<*>, val details: PendingAiConsent)
    private data class Approval(val work: Work<*>, val scope: AiControlScope, val deadline: Long, val automatic: Boolean)

    private val queue = ArrayDeque<Work<*>>()
    private val turns = mutableSetOf<AiControlTurn>()
    private val turnConsents = mutableSetOf<AiControlTurn>()
    private val sessionConsents = mutableSetOf<AiControlSession>()
    private val mutableState = MutableStateFlow(AiControlUiState())
    val state = mutableState.asStateFlow()
    var policy = initialPolicy
        private set
    private var grant: Grant? = null
    private var prompt: Prompt? = null
    private var approval: Approval? = null
    private var visibleTurn: AiControlTurn? = null
    private fun bind(turn: AiControlTurn?) {
        visibleTurn = turn
        overlay.bindChat(turn?.chat)
    }

    private fun release(turn: AiControlTurn) {
        if (visibleTurn === turn) bind(null)
        turn.chat.close()
    }

    private var running: Work<*>? = null
    private var runningPermit: LeasePermit? = null
    private var runningFuture: CompletableFuture<*>? = null
    private val update = Runnable { advance() }
    private val clearTip = Runnable { if (running == null && prompt == null) renderIdle() }

    val waitingForConsent: Boolean get() = prompt != null || approval != null

    fun turnStarted(turn: AiControlTurn) {
        turns.add(turn)
    }

    fun turnEnded(turn: AiControlTurn) {
        if (!turns.remove(turn)) return
        finishControl(turn, "Codex turn ended or was interrupted")
        release(turn)
        turnConsents.remove(turn)
    }

    override fun endControl(turn: AiControlTurn, active: () -> Boolean): CompletableFuture<Boolean> {
        val result = CompletableFuture<Boolean>()
        main.post {
            if (result.isDone) return@post
            if (turn !in turns || !active()) {
                result.completeExceptionally(IllegalStateException("No active Codex turn"))
            } else {
                result.complete(finishControl(turn, "Android control finished"))
            }
        }
        return result
    }

    // Remember consent separately from the visible, actively held screen lease.
    private fun finishControl(turn: AiControlTurn, reason: String): Boolean {
        val ownsGrant = grant?.turn === turn
        val visible = visibleTurn === turn
        if (!ownsGrant && !visible && queue.none { it.turn === turn } && running?.turn !== turn) return false
        if (visible) bind(null)
        cancelWork(reason) { it === turn }
        if (ownsGrant) revokeGrant()
        else if (visible && turn.legacyPermit?.holder == LeaseHolder.AI && leases.permits(turn.legacyPermit)) {
            revokeAiLease()
        }
        return true
    }

    fun closeSession(session: AiControlSession) {
        closeMatchingSessions("Android control ended when the conversation closed") { it == session }
    }

    fun disconnect(owner: String) {
        closeMatchingSessions("Android control connection closed") { it.owner == owner }
    }

    private fun closeMatchingSessions(reason: String, matches: (AiControlSession) -> Boolean) {
        sessionConsents.removeAll(matches)
        turns.filter { matches(it.session) }.forEach(::release)
        turns.removeAll { matches(it.session) }
        turnConsents.removeAll { matches(it.session) }
        cancelWork(reason) { matches(it.session) }
        if (grant?.let { matches(it.turn.session) } == true) revokeGrant()
    }

    fun reset(reason: String) {
        turns.forEach(::release)
        turns.clear()
        sessionConsents.clear()
        suspendControl(reason)
    }

    fun suspendControl(reason: String) {
        bind(null)
        turnConsents.clear()
        cancelWork(reason) { true }
        revokeAiLease()
    }

    fun setPolicy(scope: AiControlScope) {
        if (policy == scope) return
        persistPolicy(scope)
        policy = scope
        sessionConsents.clear()
        suspendControl("The phone changed the default Android control permission")
    }

    fun leaseChanged(lease: ControlLease?) {
        if (grant?.let { lease?.permit != it.permit } == true) {
            grant = null
            if (running == null && !waitingForConsent) renderIdle()
        }
        if (runningPermit != null && lease?.permit != runningPermit) {
            cancelRunning("Android control lease was revoked")
            if (!waitingForConsent) renderIdle()
        }
    }

    fun decide(requestId: String?, scope: AiControlScope?) {
        val current = prompt?.takeIf { it.details.requestId == requestId } ?: return
        val work = current.work
        if (!work.valid() || work.turn !in turns || elapsed() >= work.deadline) {
            advance()
            return
        }
        clearPrompt()
        if (scope == null) {
            cancelWork("Android control was declined on the phone") { it === work.turn }
        } else {
            approval = Approval(work, scope, elapsed() + OVERLAY_READY_MS, automatic = false)
            advance()
        }
    }

    override fun <T> run(
        turn: AiControlTurn,
        tool: AiToolIntent,
        active: () -> Boolean,
        execute: (AiControlCall) -> CompletableFuture<T>,
    ): CompletableFuture<T> {
        val result = CompletableFuture<T>()
        main.post {
            if (turn !in turns || result.isDone || !active()) {
                result.completeExceptionally(IllegalStateException("Android control requires an active conversation and turn"))
            } else if (queue.size >= 4) {
                result.completeExceptionally(IllegalStateException("Too many pending Android control requests"))
            } else {
                queue.add(Work(turn, tool, active, result, execute, elapsed() + consentTimeoutMs))
                advance()
            }
        }
        return result
    }

    private fun advance() {
        main.removeCallbacks(update)
        running?.let { work ->
            if (work.valid()) {
                main.postDelayed(update, WATCH_MS)
                return
            }
            cancelRunning("Android tool request was cancelled")
        }
        while (true) {
            val work = queue.peekFirst() ?: break
            val currentPermit = permitFor(work.turn)
            val consentInTime = elapsed() < work.deadline || approval?.work === work ||
                (currentPermit != null && leases.live(currentPermit) && setupProblem() == null && overlay.ready())
            if (work.valid() && work.turn in turns && consentInTime) break
            queue.removeFirst()
            if (prompt?.work === work) clearPrompt()
            if (approval?.work === work) approval = null
            work.fail(if (work.valid()) "Android control confirmation timed out" else "Android tool request was cancelled")
        }
        val work = queue.peekFirst()
        if (work == null) {
            if (leases.current()?.permit?.holder != LeaseHolder.AI) overlay.hide()
            if (mutableState.value.afterTip == null || mutableState.value.phase != AiControlPhase.IDLE) renderIdle()
            return
        }
        main.postDelayed(update, WATCH_MS)
        if (blocked()) return
        val live = leases.current()
        val permit = permitFor(work.turn)
        val setup = setupProblem()
        if (approval == null && live != null && live.permit == permit && setup == null && overlay.ready()) {
            clearPrompt()
            start(work, live.permit)
            return
        }
        if (prompt != null) return
        val problem = setup ?: if (live?.permit?.holder == LeaseHolder.HUMAN) "A human is controlling Android" else null
        val remembered = when {
            work.turn.session in sessionConsents -> AiControlScope.THIS_SESSION
            work.turn in turnConsents -> AiControlScope.THIS_TURN
            policy == AiControlScope.ALWAYS_ALLOW -> AiControlScope.ALWAYS_ALLOW
            else -> null
        }
        if (approval == null && remembered != null && problem == null && !work.autoTried) {
            work.autoTried = true
            approval = Approval(work, remembered, elapsed() + OVERLAY_READY_MS, automatic = true)
        }
        val ready = approval
        if (ready != null) {
            val failure = problem ?: if (!overlay.show() || elapsed() >= ready.deadline) {
                "Could not display the Android emergency Stop control"
            } else null
            if (failure != null) {
                if (ready.automatic) {
                    approval = null
                    if (live?.permit?.holder != LeaseHolder.AI) overlay.hide()
                    requestConsent(work)
                } else cancelWork(failure) { it === work.turn }
            } else if (overlay.ready() && work.valid()) {
                try {
                    val fresh = leases.grantScopedAi(work.turn.session.workspaceId)
                    grant = Grant(work.turn, ready.scope, fresh.permit)
                    if (!ready.automatic) recordConsent(work.turn, ready.scope)
                    approval = null
                    start(work, fresh.permit)
                } catch (error: RuntimeException) {
                    cancelWork(error.message ?: "Could not grant Android control") { it === work.turn }
                    revokeGrant()
                }
            }
        } else requestConsent(work)
    }

    private fun permitFor(turn: AiControlTurn): LeasePermit? =
        grant?.takeIf { it.matches(turn) }?.permit ?: turn.legacyPermit

    private fun recordConsent(turn: AiControlTurn, scope: AiControlScope) {
        when (scope) {
            AiControlScope.THIS_TURN -> turnConsents.add(turn)
            AiControlScope.THIS_SESSION -> sessionConsents.add(turn.session)
            AiControlScope.ALWAYS_ALLOW -> if (policy != scope) {
                persistPolicy(scope)
                policy = scope
                turnConsents.clear()
                sessionConsents.clear()
            }
        }
    }

    private fun requestConsent(work: Work<*>) {
        val details = PendingAiConsent(
            UUID.randomUUID().toString(), work.turn.session.workspaceId, work.tool.intent, work.tool.toolName,
            wallClock() + (work.deadline - elapsed()).coerceAtLeast(0),
            policy.takeUnless { it == AiControlScope.ALWAYS_ALLOW } ?: AiControlScope.THIS_TURN,
        )
        bind(null)
        prompt = Prompt(work, details)
        render(AiControlUiState(AiControlPhase.WAITING_CONSENT, intent = work.tool.intent, pending = details))
        present(details, work.deadline, work.turn.session)
    }

    private fun <T> start(work: Work<T>, permit: LeasePermit) {
        queue.removeFirst()
        grant?.takeIf { it.permit == permit && it.turn !== work.turn }?.let {
            grant = it.copy(turn = work.turn)
        }
        bind(work.turn)
        running = work
        runningPermit = permit
        main.removeCallbacks(clearTip)
        val ui = AiControlUiState(work.tool.phase, grant?.scope, work.tool.intent, work.tool.afterTip)
        render(ui)
        val call = AiControlCall(permit, { work.valid() && leases.live(permit) }) { target, duration ->
            if (running === work && work.valid()) {
                render(ui.copy(cue = AiVisualCue(target, work.tool.intent, work.tool.afterTip, duration)))
            }
        }
        val pending = try {
            work.execute(call)
        } catch (error: RuntimeException) {
            CompletableFuture<T>().apply { completeExceptionally(error) }
        }
        runningFuture = pending
        pending.whenComplete { value, error ->
            main.post {
                if (running !== work) return@post
                running = null
                runningPermit = null
                runningFuture = null
                if (!call.allowed()) work.fail("Android control was cancelled or revoked")
                else if (error != null) work.result.completeExceptionally(error)
                else work.result.complete(value)
                val tip = work.tool.afterTip.takeIf { error == null && !work.result.isCompletedExceptionally }
                render(AiControlUiState(scope = grant?.scope, afterTip = tip))
                if (tip != null) main.postDelayed(clearTip, 1_500)
                advance()
            }
        }
    }

    private fun cancelWork(reason: String, matches: (AiControlTurn) -> Boolean) {
        if (prompt?.let { matches(it.work.turn) } == true) clearPrompt()
        if (approval?.let { matches(it.work.turn) } == true) approval = null
        if (running?.let { matches(it.turn) } == true) cancelRunning(reason)
        queue.removeIf {
            if (!matches(it.turn)) false
            else {
                it.fail(reason)
                true
            }
        }
        if (running == null && !waitingForConsent) {
            main.removeCallbacks(clearTip)
            if (leases.current()?.permit?.holder != LeaseHolder.AI) overlay.hide()
            renderIdle()
        }
        main.removeCallbacks(update)
        if (queue.isNotEmpty() || running != null) main.post(update)
    }

    private fun cancelRunning(reason: String) {
        running?.fail(reason)
        running = null
        runningPermit = null
        runningFuture?.cancel(false)
        runningFuture = null
    }

    private fun revokeGrant() {
        val previous = grant ?: return
        grant = null
        if (leases.revoke(previous.permit.owner, previous.permit.leaseId)) overlay.hide()
        if (running == null && !waitingForConsent) renderIdle()
    }

    private fun revokeAiLease() {
        val current = leases.current()?.permit ?: return
        if (current.holder == LeaseHolder.AI) {
            grant = null
            if (leases.revoke(current.owner, current.leaseId)) overlay.hide()
            renderIdle()
        }
    }

    private fun clearPrompt() {
        val old = prompt ?: return
        prompt = null
        dismiss(old.details.requestId)
    }

    private fun renderIdle() = render(AiControlUiState(scope = grant?.scope))

    private fun render(state: AiControlUiState) {
        mutableState.value = state
        overlay.render(state)
    }

    companion object {
        const val AI_CONSENT_TIMEOUT_MS = 60_000L
        private const val WATCH_MS = 50L
        private const val OVERLAY_READY_MS = 2_000L
    }
}
