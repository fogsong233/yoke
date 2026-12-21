package fogsong.yoke.control

import fogsong.yoke.surface.ScreenBounds
import fogsong.yoke.surface.ScreenPoint

import java.util.concurrent.CompletableFuture

internal enum class AiControlScope {
    THIS_TURN, THIS_SESSION, ALWAYS_ALLOW;

    companion object {
        fun parse(value: String?) = entries.firstOrNull { it.name == value }
    }
}

internal enum class AiControlPhase { IDLE, WAITING_CONSENT, OBSERVING, ACTING }

internal data class PendingAiConsent(
    val requestId: String,
    val workspaceId: String,
    val intent: String,
    val toolName: String,
    val expiresAt: Long,
    val suggestedScope: AiControlScope,
) {
    val scopes: List<AiControlScope> get() = AiControlScope.entries
}

internal sealed interface AiVisualTarget {
    data class Point(val point: ScreenPoint) : AiVisualTarget
    data class Bounds(val bounds: ScreenBounds) : AiVisualTarget
    data class Path(val from: ScreenPoint, val to: ScreenPoint) : AiVisualTarget
    data class Pinch(val center: ScreenPoint, val startSpan: Float, val endSpan: Float) : AiVisualTarget
}

internal data class AiVisualCue(
    val target: AiVisualTarget,
    val intent: String,
    val afterTip: String?,
    val durationMs: Long,
)

internal data class AiControlUiState(
    val phase: AiControlPhase = AiControlPhase.IDLE,
    val scope: AiControlScope? = null,
    val intent: String? = null,
    val afterTip: String? = null,
    val cue: AiVisualCue? = null,
    val pending: PendingAiConsent? = null,
)

/** All callbacks and screen coordinates belong to the node's main looper and default display. */
internal interface AiControlOverlayContract {
    fun bindChat(chat: ControlChat?) {}
    fun show(): Boolean
    fun hide()
    fun ready(): Boolean
    fun render(state: AiControlUiState)
    fun updateAnchor(offsetXDp: Int, offsetYDp: Int)
    fun stopRegion(): ScreenBounds?
    /** AI gestures must also avoid the local user's chat and unsent reply. */
    fun interactionRegion(): ScreenBounds? = stopRegion()

    /** Start capture after the overlay is out of the composition. Always restore it on completion. */
    fun <T> withOverlayHidden(
        onDiscard: (T) -> Unit = {},
        capture: () -> CompletableFuture<T>,
    ): CompletableFuture<T>
}
