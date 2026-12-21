package fogsong.yoke.control

import fogsong.yoke.surface.ScreenBounds
import fogsong.yoke.surface.ScreenPoint

import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ExecutionException
import java.util.concurrent.TimeUnit
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

internal class TestAiOverlay : AiControlOverlayContract {
    var bound: ControlChat? = null
    override fun bindChat(chat: ControlChat?) {
        bound?.onChange = null
        bound = chat
        chat?.onChange = {}
    }
    var shown = false
    var attached = true
    var region = ScreenBounds(8, 8, 35, 30)
    var state = AiControlUiState()
    val captureEvents = mutableListOf<String>()
    var hidden = false

    override fun show(): Boolean { shown = true; return true }
    override fun hide() { shown = false }
    override fun ready() = shown && attached && !hidden
    override fun render(state: AiControlUiState) { this.state = state }
    override fun updateAnchor(offsetXDp: Int, offsetYDp: Int) {
        region = region.copy(x = offsetXDp, y = offsetYDp)
    }
    override fun stopRegion() = region.takeIf { ready() }
    override fun <T> withOverlayHidden(onDiscard: (T) -> Unit, capture: () -> CompletableFuture<T>): CompletableFuture<T> {
        hidden = true
        captureEvents.add("hidden")
        val result = capture()
        result.whenComplete { _, _ ->
            hidden = false
            captureEvents.add("restored")
        }
        return result
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], manifest = Config.NONE)
class AiControlCoordinatorTest {
    private class Fixture(policy: AiControlScope = AiControlScope.THIS_TURN, timeoutMs: Long = 1_000) {
        private val looper = shadowOf(Looper.getMainLooper())
        val overlay = TestAiOverlay()
        private lateinit var coordinator: AiControlCoordinator
        val leases = ControlLeases(SystemClock::elapsedRealtime, changed = { coordinator.leaseChanged(it) })
        val persisted = mutableListOf<AiControlScope>()
        val prompts = mutableListOf<PendingAiConsent>()
        val dismissed = mutableListOf<String>()
        var setup: String? = null
        @Volatile var active = true
        val session = AiControlSession("local", "session", "workspace")
        val control get() = coordinator
        val dispatched = mutableListOf<LeasePermit>()

        init {
            coordinator = AiControlCoordinator(Handler(Looper.getMainLooper()), leases, overlay, policy, persisted::add,
                { setup }, { false }, { prompt, _, _ -> prompts.add(prompt) }, dismissed::add, consentTimeoutMs = timeoutMs)
        }

        fun start(session: AiControlSession = this.session) = AiControlTurn(session, null).also(control::turnStarted)
        fun run(turn: AiControlTurn, name: String = "android_snapshot") = control.run(turn,
            AiToolIntent(name, "Read the current page", AiControlPhase.OBSERVING, "Page read"), { active }) { call ->
            check(call.allowed())
            dispatched.add(call.permit)
            call.showCue(AiVisualTarget.Point(ScreenPoint(100f, 100f)), 400)
            CompletableFuture.completedFuture(call.permit)
        }.also { idle() }
        fun choose(scope: AiControlScope?) { control.decide(prompts.last().requestId, scope); idle() }
        fun idle() = looper.idle()
        fun tick(ms: Long) = looper.idleFor(ms, TimeUnit.MILLISECONDS)
        fun reason(pending: CompletableFuture<*>): String {
            assertTrue(pending.isDone)
            return assertThrows(ExecutionException::class.java) { pending.get() }.cause!!.message.orEmpty()
        }
    }

    @Test fun phoneQuestionPausesActionsAndCannotCrossSessionOrSurviveStop() {
        val f = Fixture(AiControlScope.ALWAYS_ALLOW)
        val turn = f.start()
        val request = ControlChat.Question("When?", listOf("Now", "Later"), false)
        fun ask() = f.control.run(turn, AiToolIntent("android_ask_user", "Choose time", AiControlPhase.OBSERVING),
            { true }) { turn.chat.ask(request) }.also { f.idle() }
        val answer = ask()
        val queued = f.run(turn)
        assertSame(turn.chat, f.overlay.bound)
        assertFalse(queued.isDone)
        assertFalse(turn.chat.answer(request.copy(), "Now"))
        assertTrue(turn.chat.answer(request, "Later"))
        f.idle()
        assertEquals("Later", answer.get())
        assertTrue(queued.isDone)
        val pending = ask()
        f.control.turnEnded(turn)
        f.idle()
        assertTrue(pending.isCompletedExceptionally)
        assertFalse(turn.chat.answer(request, "Now"))
        assertNull(f.overlay.bound)
        val other = f.start(AiControlSession("other", "new", "workspace-2"))
        f.run(other)
        assertSame(other.chat, f.overlay.bound)
        assertTrue(other.chat.lines.isEmpty())
        f.control.reset("Stop")
    }

    @Test fun aToolWaitsForThePhoneAndTurnScopeExpiresAtTurnEnd() {
        val f = Fixture()
        val turn = f.start()
        val first = f.run(turn)
        assertFalse(first.isDone)
        assertEquals(AiControlPhase.WAITING_CONSENT, f.control.state.value.phase)
        val displayed = f.prompts.single()
        assertEquals("workspace", displayed.workspaceId)
        assertEquals("Read the current page", displayed.intent)
        assertEquals("android_snapshot", displayed.toolName)
        assertEquals(AiControlScope.entries, displayed.scopes)
        assertTrue(f.dispatched.isEmpty())
        f.choose(AiControlScope.THIS_TURN)
        val permit = first.get()
        assertEquals(AiControlScope.THIS_TURN, f.overlay.state.scope)
        assertEquals("Page read", f.overlay.state.afterTip)
        assertEquals(permit, f.run(turn, "android_list_apps").get())
        f.control.turnEnded(turn)
        assertFalse(f.leases.live(permit))
        assertFalse(f.overlay.shown)
        val next = f.run(f.start())
        assertFalse(next.isDone)
        assertNotEquals(displayed.requestId, f.prompts.last().requestId)
        f.control.decide(displayed.requestId, AiControlScope.ALWAYS_ALLOW)
        assertFalse(next.isDone)
        assertTrue(f.persisted.isEmpty())
    }

    @Test fun endControlIsScopedAndIdempotentWithoutClosingChatOrRevokingConsent() {
        val f = Fixture(AiControlScope.THIS_SESSION)
        val first = f.start()
        val initial = f.run(first)
        f.choose(AiControlScope.THIS_SESSION)
        val second = f.start()
        assertEquals(initial.get(), f.run(second).get())
        fun end(turn: AiControlTurn) = f.control.endControl(turn) { true }.also { f.idle() }.get()
        assertFalse(end(first))
        f.control.turnEnded(first)
        assertTrue(f.overlay.shown)
        second.chat.user("Keep this message")
        assertTrue(end(second))
        assertFalse(f.overlay.shown)
        assertFalse(f.leases.live(initial.get()))
        assertFalse(end(second))
        assertEquals("Keep this message", second.chat.lines.single().text)
        assertNotEquals(initial.get(), f.run(second).get())
        assertEquals(1, f.prompts.size)
        assertTrue(f.overlay.shown)
        f.control.turnEnded(second)
        assertFalse(f.overlay.shown)
    }

    @Test fun sessionConsentSurvivesOtherConversationsAndRemainsIsolatedUntilClose() {
        val f = Fixture(AiControlScope.THIS_SESSION)
        val first = f.start()
        val pending = f.run(first)
        assertEquals(AiControlScope.THIS_SESSION, f.prompts.single().suggestedScope)
        f.choose(AiControlScope.THIS_SESSION)
        val original = pending.get()
        f.control.turnEnded(first)
        assertFalse(f.overlay.shown)
        assertFalse(f.leases.live(original))
        f.tick(ControlLeases.MAX_TTL_MS + 1)
        val sessionPermit = f.run(f.start()).get()
        assertNotEquals(original, sessionPermit)
        val local = f.start()
        val next = f.start(AiControlSession("center", "different-chat", "different-workspace", remote = true))
        assertEquals(sessionPermit, f.run(local).get())
        assertTrue(f.leases.live(sessionPermit))
        val center = f.run(next)
        assertFalse(center.isDone)
        assertEquals("different-workspace", f.prompts.last().workspaceId)
        f.choose(AiControlScope.THIS_SESSION)
        assertNotEquals(sessionPermit, center.get())
        assertFalse(f.leases.live(sessionPermit))
        val resumed = f.run(local).get()
        assertNotEquals(resumed, center.get())
        assertEquals(2, f.prompts.size)
        assertTrue(f.overlay.shown)
        f.control.closeSession(next.session)
        assertFalse(f.leases.live(center.get()))
        assertTrue(f.leases.live(resumed))
        f.control.closeSession(local.session)
        assertFalse(f.overlay.shown)
        assertFalse(f.run(f.start()).isDone)
        assertEquals(3, f.prompts.size)
    }

    @Test fun lockSuspendsTheLeaseWhileChangingDefaultPolicyRevokesSessionConsent() {
        val f = Fixture()
        val turn = f.start()
        val initial = f.run(turn)
        f.choose(AiControlScope.THIS_SESSION)
        f.setup = "Unlock the Android phone"
        f.control.suspendControl("Android screen was locked")
        assertFalse(f.leases.live(initial.get()))
        f.setup = null
        val resumed = f.run(turn)
        assertNotEquals(initial.get(), resumed.get())
        assertEquals(1, f.prompts.size)
        f.control.setPolicy(AiControlScope.THIS_SESSION)
        assertFalse(f.leases.live(resumed.get()))
        assertFalse(f.run(turn).isDone)
        assertEquals(AiControlScope.THIS_SESSION, f.prompts.last().suggestedScope)
    }

    @Test fun alwaysAllowPersistsAfterApprovalAndStillRequiresEmergencyStopAndAnUnlockedPhone() {
        val f = Fixture()
        val initial = f.run(f.start())
        f.overlay.attached = false
        f.choose(AiControlScope.ALWAYS_ALLOW)
        assertFalse(initial.isDone)
        assertTrue(f.persisted.isEmpty())
        f.overlay.attached = true
        f.tick(50)
        assertTrue(f.leases.live(initial.get()))
        assertEquals(listOf(AiControlScope.ALWAYS_ALLOW), f.persisted)
        f.control.reset("Android screen was locked")
        assertFalse(f.leases.live(initial.get()))
        f.setup = "Unlock the Android phone before granting control"
        val locked = f.run(f.start())
        assertFalse(locked.isDone)
        f.choose(AiControlScope.THIS_TURN)
        assertTrue(f.reason(locked).contains("Unlock"))
        f.setup = null
        val automatic = f.run(f.start())
        assertTrue(f.leases.live(automatic.get()))
        assertEquals(2, f.prompts.size)
        f.control.setPolicy(AiControlScope.THIS_TURN)
        assertFalse(f.leases.live(automatic.get()))
        assertFalse(f.overlay.shown)
    }

    @Test fun rejectionTimeoutTurnInterruptionAndDisconnectNeverDispatchQueuedCalls() {
        val f = Fixture()
        val first = f.start()
        val cancelled = f.run(first)
        val queued = f.run(first, "android_act")
        assertEquals(1, f.prompts.size)
        f.choose(null)
        assertTrue(f.reason(cancelled).contains("declined"))
        assertTrue(f.reason(queued).contains("declined"))
        val expired = f.run(first)
        f.tick(1_010)
        assertTrue(f.reason(expired).contains("timed out"))
        val interrupted = f.run(first)
        f.control.turnEnded(first)
        assertTrue(f.reason(interrupted).contains("interrupted"))
        val disconnected = f.run(f.start())
        f.control.disconnect(f.session.owner)
        assertTrue(f.reason(disconnected).contains("connection closed"))
        val closed = f.run(f.start())
        f.active = false
        f.tick(51)
        assertTrue(f.reason(closed).contains("cancelled"))
        assertNull(f.control.state.value.pending)
        assertTrue(f.dispatched.isEmpty())
        assertEquals(f.prompts.map { it.requestId }, f.dismissed)
    }
}
