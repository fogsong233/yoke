package fogsong.yoke.ui.screens.stage

import android.view.View
import androidx.compose.foundation.ScrollState
import androidx.compose.runtime.Stable
import androidx.compose.runtime.compositionLocalOf
import java.lang.ref.WeakReference

/**
 * Lightweight bridge allowing active embedded horizontal scrollers (native [PluginWebView]s as
 * well as Compose [ScrollState]s in code/diff viewers) to tell [MobileDualStagePager] and
 * [BloomDrawer] whether the inner content can actually scroll horizontally in a given drag
 * direction.
 *
 * Because both Android `WebView` and Compose `Modifier.horizontalScroll` consume horizontal drags
 * in [PointerEventPass.Main] even when at a scroll boundary (or when `maxValue == 0`), the outer
 * pager arbitrates in [PointerEventPass.Initial]: when the inner content cannot scroll further in
 * the swipe direction (or the gesture starts near an edge), the pager takes over cleanly.
 */
@Stable
internal class StageTouchCoordinator {
    private val activeViews = LinkedHashMap<String, WeakReference<View>>()
    private val activeScrolls = LinkedHashMap<String, ScrollState>()
    private val activeTouchLocks = LinkedHashMap<String, Any>()

    fun register(key: String, view: View) {
        activeViews[key] = WeakReference(view)
    }

    fun unregister(key: String, view: View? = null) {
        val current = activeViews[key]?.get()
        if (view == null || current === view || current == null) {
            activeViews.remove(key)
        }
    }

    fun registerScroll(key: String, state: ScrollState) {
        activeScrolls[key] = state
    }

    fun unregisterScroll(key: String, state: ScrollState? = null) {
        val current = activeScrolls[key]
        if (state == null || current === state) {
            activeScrolls.remove(key)
        }
    }

    fun acquireTouchLock(key: String, owner: Any = key) {
        activeTouchLocks[key] = owner
    }

    fun releaseTouchLock(key: String, owner: Any? = null) {
        val current = activeTouchLocks[key]
        if (owner == null || current === owner) {
            activeTouchLocks.remove(key)
        }
    }

    fun isTouchLocked(): Boolean = activeTouchLocks.isNotEmpty()

    fun hasActiveStageScroller(): Boolean {
        pruneDeadViews()
        return activeTouchLocks.isNotEmpty() || activeViews.isNotEmpty() || activeScrolls.isNotEmpty()
    }

    /**
     * Returns `true` if any currently mounted & visible Stage scroller (WebView or Code/Diff
     * horizontal [ScrollState]) can actually scroll horizontally in the direction of a finger drag
     * with signed horizontal delta [dragDx].
     * - Finger dragging RIGHT (`dragDx > 0`): scrolls content LEFT toward 0 (`direction = -1` / `canScrollBackward`).
     * - Finger dragging LEFT (`dragDx < 0`): scrolls content RIGHT toward max (`direction = +1` / `canScrollForward`).
     */
    fun canActiveStageScrollHorizontally(dragDx: Float): Boolean {
        pruneDeadViews()
        if (activeTouchLocks.isNotEmpty()) return true
        if (dragDx == 0f) return false
        val scrollDir = if (dragDx > 0f) -1 else 1
        val viewCanScroll = activeViews.values.any { ref ->
            val view = ref.get()
            view != null && view.visibility == View.VISIBLE && view.canScrollHorizontally(scrollDir)
        }
        if (viewCanScroll) return true
        return activeScrolls.values.any { state ->
            if (dragDx > 0f) state.canScrollBackward else state.canScrollForward
        }
    }

    private fun pruneDeadViews() {
        val it = activeViews.entries.iterator()
        while (it.hasNext()) {
            if (it.next().value.get() == null) {
                it.remove()
            }
        }
    }
}

internal val LocalStageTouchCoordinator = compositionLocalOf<StageTouchCoordinator?> { null }
