package fogsong.yoke.ui.screens.stage

import android.content.Context
import android.content.SharedPreferences
import fogsong.yoke.data.model.GitChangedFile
import fogsong.yoke.data.model.RemoteSurfaceInfo
import fogsong.yoke.data.model.SharedFile
import fogsong.yoke.data.model.WorkspaceInfo
import fogsong.yoke.logic.markdown.FileRefMatcher
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update

/**
 * Side where the content Stage sits relative to Chat (shared across phone & tablet).
 * - [RIGHT] (default): Left = Chat, Right = Stage
 * - [LEFT] (swapped): Left = Stage, Right = Chat
 */
internal enum class StageSide(val wire: String) {
    RIGHT("right"),
    LEFT("left");

    fun toggled(): StageSide = if (this == RIGHT) LEFT else RIGHT

    companion object {
        fun parse(value: String?): StageSide =
            entries.firstOrNull { it.wire == value } ?: RIGHT
    }
}

/**
 * Which primary face is currently active on compact (phone) screens.
 */
internal enum class DualStageFace { CHAT, STAGE }

/**
 * Persistence abstraction for per-conversation and global default [StageSide].
 */
internal interface StageSideStore {
    fun defaultSide(): StageSide
    fun sideFor(workspaceId: String?): StageSide
    fun setSideFor(workspaceId: String?, side: StageSide)
    fun toggleSideFor(workspaceId: String?): StageSide {
        val next = sideFor(workspaceId).toggled()
        setSideFor(workspaceId, next)
        return next
    }
}

internal class InMemoryStageSideStore(
    private var defaultValue: StageSide = StageSide.RIGHT,
) : StageSideStore {
    private val perWorkspace = HashMap<String, StageSide>()

    override fun defaultSide(): StageSide = defaultValue

    override fun sideFor(workspaceId: String?): StageSide =
        workspaceId?.let { perWorkspace[it] } ?: defaultValue

    override fun setSideFor(workspaceId: String?, side: StageSide) {
        defaultValue = side
        if (!workspaceId.isNullOrBlank()) {
            perWorkspace[workspaceId] = side
        }
    }
}

internal class SharedPrefsStageSideStore(
    private val prefs: SharedPreferences,
) : StageSideStore {
    override fun defaultSide(): StageSide =
        StageSide.parse(prefs.getString(KEY_DEFAULT, StageSide.RIGHT.wire))

    override fun sideFor(workspaceId: String?): StageSide {
        if (!workspaceId.isNullOrBlank()) {
            val saved = prefs.getString(KEY_WS_PREFIX + workspaceId, null)
            if (saved != null) return StageSide.parse(saved)
        }
        return defaultSide()
    }

    override fun setSideFor(workspaceId: String?, side: StageSide) {
        prefs.edit().apply {
            putString(KEY_DEFAULT, side.wire)
            if (!workspaceId.isNullOrBlank()) {
                putString(KEY_WS_PREFIX + workspaceId, side.wire)
            }
        }.apply()
    }

    companion object {
        private const val PREFS_NAME = "stage_layout_prefs"
        private const val KEY_DEFAULT = "stage_side_default"
        private const val KEY_WS_PREFIX = "stage_side_ws_"

        fun create(context: Context): SharedPrefsStageSideStore =
            SharedPrefsStageSideStore(context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE))
    }
}

/**
 * Unified stage tab types rendered in the equal-citizen Content Stage.
 */
internal sealed interface StageTab {
    val key: String
    val title: String
    val pinned: Boolean

    fun withPinned(pinned: Boolean): StageTab

    data class PluginView(
        val workspaceId: String,
        override val title: String,
        val viewId: String? = null,
        override val pinned: Boolean = false,
    ) : StageTab {
        override val key: String get() = "view:$workspaceId:${viewId.orEmpty()}"
        override fun withPinned(pinned: Boolean): StageTab = copy(pinned = pinned)
    }

    data class File(
        val rootId: String,
        val rootName: String,
        val path: String,
        val isProject: Boolean = false,
        val shared: SharedFile? = null,
        val deviceBrowser: Boolean = false,
        val line: Int? = null,
        val endLine: Int? = null,
        val jumpNonce: Int = 0,
        override val title: String = defaultFileTitle(path, rootName),
        override val pinned: Boolean = false,
    ) : StageTab {
        override val key: String get() {
            val base = shared?.file?.path ?: FileRefMatcher.parseTarget(path).path.replace('\\', '/')
            return "file:$isProject:$deviceBrowser:$rootId:$base"
        }
        override fun withPinned(pinned: Boolean): StageTab = copy(pinned = pinned)
    }

    data class Diff(
        val workspaceId: String,
        val file: GitChangedFile,
        val against: String,
        override val title: String = defaultFileTitle(file.path, file.path),
        override val pinned: Boolean = false,
    ) : StageTab {
        override val key: String get() = "diff:$workspaceId:${file.path}"
        override fun withPinned(pinned: Boolean): StageTab = copy(pinned = pinned)
    }

    data class Board(
        val projectId: String,
        override val title: String,
        override val pinned: Boolean = false,
    ) : StageTab {
        override val key: String get() = "board:$projectId"
        override fun withPinned(pinned: Boolean): StageTab = copy(pinned = pinned)
    }

    data class Screen(
        val hostId: String,
        val surfaceId: String,
        override val title: String,
        override val pinned: Boolean = false,
    ) : StageTab {
        override val key: String get() = "screen:$hostId/$surfaceId"
        override fun withPinned(pinned: Boolean): StageTab = copy(pinned = pinned)

        companion object {
            fun fromSurface(surface: RemoteSurfaceInfo) = Screen(
                hostId = surface.hostId,
                surfaceId = surface.id,
                title = surface.title.ifBlank { "${surface.hostId}/${surface.id}" },
            )
        }
    }
}

private fun defaultFileTitle(path: String, fallback: String): String {
    val clean = FileRefMatcher.parseTarget(path).path.replace('\\', '/').trimEnd('/')
    return clean.substringAfterLast('/').takeIf { it.isNotBlank() && it != "." } ?: fallback
}

internal data class WorkspaceStageState(
    val tabs: List<StageTab> = emptyList(),
    val activeKey: String? = null,
    val maximized: Boolean = false,
    val mobileFace: DualStageFace = DualStageFace.CHAT,
    val stageSide: StageSide = StageSide.RIGHT,
    val userDismissedPluginViewKey: String? = null,
) {
    val activeTab: StageTab?
        get() = tabs.firstOrNull { it.key == activeKey } ?: tabs.firstOrNull()

    val hasTabs: Boolean
        get() = tabs.isNotEmpty()

    val leftFace: DualStageFace
        get() = if (stageSide == StageSide.RIGHT) DualStageFace.CHAT else DualStageFace.STAGE

    val rightFace: DualStageFace
        get() = if (stageSide == StageSide.RIGHT) DualStageFace.STAGE else DualStageFace.CHAT

    val isOnLeftFace: Boolean
        get() = !hasTabs || mobileFace == leftFace

    val isOnRightFace: Boolean
        get() = hasTabs && mobileFace == rightFace
}

internal data class StageRegistrySnapshot(
    val byWorkspace: Map<String, WorkspaceStageState> = emptyMap(),
    val sideRevision: Int = 0,
    val pins: List<StageTab> = emptyList(),
) {
    fun visible(key: String): WorkspaceStageState? {
        val local = byWorkspace[key]
        if (pins.isEmpty()) return local
        val tabs = pins + local?.tabs.orEmpty()
        val active = tabs.firstOrNull { it.key == local?.activeKey } ?: tabs.first()
        return (local ?: WorkspaceStageState()).copy(tabs = tabs, activeKey = active.key)
    }

    fun replace(key: String, value: WorkspaceStageState): StageRegistrySnapshot {
        // Plugin actions and temporary file shares belong to the originating conversation.
        fun shared(tab: StageTab) = tab.pinned && tab !is StageTab.PluginView &&
            (tab !is StageTab.File || tab.shared == null)
        val pins = value.tabs.filter(::shared)
        val ids = pins.mapTo(hashSetOf()) { it.key }
        val updated = byWorkspace.toMutableMap()
        updated.remove(key)
        if (pins != this.pins) {
            for ((id, state) in updated) {
                if (state.tabs.any { it.key in ids }) {
                    updated[id] = state.copy(tabs = state.tabs.filterNot { it.key in ids })
                }
            }
        }
        updated[key] = value.copy(tabs = value.tabs.filterNot(::shared))
        return copy(byWorkspace = updated, pins = pins)
    }
}

/**
 * Local tabs follow their conversation. Pinned resources remain accessible
 * across conversations, including the device browser without a conversation.
 */
internal class StageStateController(
    private val sideStore: StageSideStore = InMemoryStageSideStore(),
    initial: StageRegistrySnapshot = StageRegistrySnapshot(),
) {
    private val mutableSnapshot = MutableStateFlow(initial)
    val snapshot: StateFlow<StageRegistrySnapshot> = mutableSnapshot.asStateFlow()

    private fun bucketKey(workspaceId: String?): String = workspaceId?.takeIf { it.isNotBlank() } ?: GLOBAL_BUCKET

    fun stateFor(workspaceId: String?): WorkspaceStageState {
        val key = bucketKey(workspaceId)
        val existing = mutableSnapshot.value.visible(key)
        val persistedSide = sideStore.sideFor(workspaceId)
        return existing?.copy(stageSide = persistedSide) ?: WorkspaceStageState(stageSide = persistedSide)
    }

    fun sideFor(workspaceId: String?): StageSide = sideStore.sideFor(workspaceId)

    fun toggleSide(workspaceId: String?): StageSide {
        val next = sideStore.toggleSideFor(workspaceId)
        val key = bucketKey(workspaceId)
        mutableSnapshot.update { reg ->
            val current = reg.visible(key) ?: WorkspaceStageState(stageSide = next)
            reg.replace(key, current.copy(stageSide = next)).copy(
                sideRevision = reg.sideRevision + 1,
            )
        }
        return next
    }

    fun setSide(workspaceId: String?, side: StageSide) {
        sideStore.setSideFor(workspaceId, side)
        val key = bucketKey(workspaceId)
        mutableSnapshot.update { reg ->
            val current = reg.visible(key) ?: WorkspaceStageState(stageSide = side)
            reg.replace(key, current.copy(stageSide = side)).copy(
                sideRevision = reg.sideRevision + 1,
            )
        }
    }

    /**
     * Ensures a workspace with a plugin view binding exposes its corresponding [StageTab.PluginView].
     */
    fun syncPluginView(workspace: WorkspaceInfo?, resolvedTitle: String) {
        val ws = workspace ?: return
        val binding = ws.view ?: return
        val key = bucketKey(ws.id)
        val tab = StageTab.PluginView(
            workspaceId = ws.id,
            title = resolvedTitle.ifBlank { ws.name },
            viewId = binding.viewId,
        )
        val isStandalone = binding.mode == "standalone"
        val isFullscreen = binding.mode == "fullscreen"
        val side = sideStore.sideFor(ws.id)

        mutableSnapshot.update { reg ->
            val current = reg.visible(key) ?: WorkspaceStageState(
                stageSide = side,
                mobileFace = if (isStandalone || isFullscreen || side == StageSide.LEFT) DualStageFace.STAGE else DualStageFace.CHAT,
            )
            if (!isStandalone && current.userDismissedPluginViewKey == tab.key && current.tabs.none { it.key == tab.key }) {
                return@update reg
            }
            val existingIdx = current.tabs.indexOfFirst { it.key == tab.key }
            val nextTabs = if (existingIdx >= 0) {
                val existing = current.tabs[existingIdx]
                if (existing.title == tab.title) current.tabs
                else current.tabs.toMutableList().apply { this[existingIdx] = tab.withPinned(existing.pinned) }
            } else {
                listOf(tab) + current.tabs
            }
            val nextActive = if (isStandalone || (existingIdx < 0 && isFullscreen)) tab.key else current.activeKey ?: tab.key
            val nextFace = when {
                isStandalone -> DualStageFace.STAGE
                existingIdx < 0 && (isFullscreen || side == StageSide.LEFT) -> DualStageFace.STAGE
                else -> current.mobileFace
            }
            val updated = current.copy(
                tabs = nextTabs,
                activeKey = nextActive,
                stageSide = side,
                mobileFace = nextFace,
            )
            if (updated == current) reg
            else reg.replace(key, updated)
        }
    }

    /**
     * Opens [tab] in the conversation's stage. If a tab with the same [StageTab.key] already exists,
     * updates its metadata (preserving pin status) and activates it without duplicating.
     */
    fun openTab(
        workspaceId: String?,
        tab: StageTab,
        focusStageOnMobile: Boolean = true,
    ) {
        val key = bucketKey(workspaceId)
        val side = sideStore.sideFor(workspaceId)
        mutableSnapshot.update { reg ->
            val current = reg.visible(key) ?: WorkspaceStageState(stageSide = side)
            val normalizedTab = if (tab is StageTab.File && tab.shared == null) {
                val parsed = FileRefMatcher.parseTarget(tab.path)
                val cleanPath = parsed.path.replace('\\', '/')
                tab.copy(
                    path = cleanPath,
                    line = tab.line ?: parsed.line,
                    endLine = tab.endLine ?: parsed.endLine,
                )
            } else tab
            val existingIdx = current.tabs.indexOfFirst { it.key == normalizedTab.key }
            val nextTabs = if (existingIdx >= 0) {
                val existing = current.tabs[existingIdx]
                val merged = if (normalizedTab is StageTab.File && existing is StageTab.File) {
                    val hasNewJump = normalizedTab.line != null
                    normalizedTab.copy(
                        line = normalizedTab.line ?: existing.line,
                        endLine = if (hasNewJump) normalizedTab.endLine else existing.endLine,
                        jumpNonce = if (hasNewJump) maxOf(normalizedTab.jumpNonce, existing.jumpNonce + 1) else existing.jumpNonce,
                    ).withPinned(existing.pinned)
                } else {
                    normalizedTab.withPinned(existing.pinned)
                }
                current.tabs.toMutableList().apply { this[existingIdx] = merged }
            } else {
                current.tabs + normalizedTab
            }
            val clearedDismiss = if (current.userDismissedPluginViewKey == normalizedTab.key) null else current.userDismissedPluginViewKey
            val updated = current.copy(
                tabs = nextTabs,
                activeKey = normalizedTab.key,
                stageSide = side,
                mobileFace = if (focusStageOnMobile) DualStageFace.STAGE else current.mobileFace,
                userDismissedPluginViewKey = clearedDismiss,
            )
            reg.replace(key, updated)
        }
    }

    fun activateTab(workspaceId: String?, tabKey: String, focusStageOnMobile: Boolean = false) {
        val key = bucketKey(workspaceId)
        mutableSnapshot.update { reg ->
            val current = reg.visible(key) ?: return@update reg
            if (current.tabs.none { it.key == tabKey }) return@update reg
            val updated = current.copy(
                activeKey = tabKey,
                mobileFace = if (focusStageOnMobile) DualStageFace.STAGE else current.mobileFace,
            )
            reg.replace(key, updated)
        }
    }

    fun closeTab(workspaceId: String?, tabKey: String) {
        val key = bucketKey(workspaceId)
        mutableSnapshot.update { reg ->
            val current = reg.visible(key) ?: return@update reg
            val idx = current.tabs.indexOfFirst { it.key == tabKey }
            if (idx < 0) return@update reg
            val removed = current.tabs[idx]
            val nextTabs = current.tabs.filterNot { it.key == tabKey }
            val nextActive = when {
                nextTabs.isEmpty() -> null
                current.activeKey != tabKey -> current.activeKey
                else -> nextTabs[idx.coerceAtMost(nextTabs.lastIndex)].key
            }
            val dismissedPlugin = if (removed is StageTab.PluginView) removed.key else current.userDismissedPluginViewKey
            val updated = current.copy(
                tabs = nextTabs,
                activeKey = nextActive,
                maximized = if (nextTabs.isEmpty()) false else current.maximized,
                mobileFace = if (nextTabs.isEmpty()) DualStageFace.CHAT else current.mobileFace,
                userDismissedPluginViewKey = dismissedPlugin,
            )
            reg.replace(key, updated)
        }
    }

    fun closeOthers(workspaceId: String?, keepKey: String) {
        bulkClose(workspaceId) { tab, _ -> tab.key != keepKey && !tab.pinned }
    }

    fun closeToLeft(workspaceId: String?, targetKey: String) {
        val key = bucketKey(workspaceId)
        val current = mutableSnapshot.value.visible(key) ?: return
        val targetIdx = current.tabs.indexOfFirst { it.key == targetKey }
        if (targetIdx <= 0) return
        bulkClose(workspaceId) { tab, idx -> idx < targetIdx && !tab.pinned }
    }

    fun closeToRight(workspaceId: String?, targetKey: String) {
        val key = bucketKey(workspaceId)
        val current = mutableSnapshot.value.visible(key) ?: return
        val targetIdx = current.tabs.indexOfFirst { it.key == targetKey }
        if (targetIdx < 0 || targetIdx >= current.tabs.lastIndex) return
        bulkClose(workspaceId) { tab, idx -> idx > targetIdx && !tab.pinned }
    }

    fun closeAll(workspaceId: String?) {
        bulkClose(workspaceId) { tab, _ -> !tab.pinned }
    }

    fun togglePin(workspaceId: String?, tabKey: String) {
        val key = bucketKey(workspaceId)
        mutableSnapshot.update { reg ->
            val current = reg.visible(key) ?: return@update reg
            val idx = current.tabs.indexOfFirst { it.key == tabKey }
            if (idx < 0) return@update reg
            val toggled = current.tabs[idx].let { it.withPinned(!it.pinned) }
            val reordered = current.tabs.toMutableList().apply { this[idx] = toggled }
            // Keep pinned tabs neatly grouped at the start while preserving relative order.
            val pinned = reordered.filter { it.pinned }
            val unpinned = reordered.filterNot { it.pinned }
            reg.replace(key, current.copy(tabs = pinned + unpinned))
        }
    }

    fun toggleMaximized(workspaceId: String?) {
        val key = bucketKey(workspaceId)
        mutableSnapshot.update { reg ->
            val current = reg.visible(key) ?: return@update reg
            if (current.tabs.isEmpty()) return@update reg
            reg.replace(key, current.copy(maximized = !current.maximized))
        }
    }

    fun setMaximized(workspaceId: String?, maximized: Boolean) {
        val key = bucketKey(workspaceId)
        mutableSnapshot.update { reg ->
            val current = reg.visible(key) ?: return@update reg
            val next = if (current.tabs.isEmpty()) false else maximized
            reg.replace(key, current.copy(maximized = next))
        }
    }

    fun setMobileFace(workspaceId: String?, face: DualStageFace) {
        val key = bucketKey(workspaceId)
        val side = sideStore.sideFor(workspaceId)
        mutableSnapshot.update { reg ->
            val current = reg.visible(key) ?: WorkspaceStageState(stageSide = side)
            val resolved = if (face == DualStageFace.STAGE && !current.hasTabs) DualStageFace.CHAT else face
            reg.replace(key, current.copy(mobileFace = resolved, stageSide = side))
        }
    }

    private fun bulkClose(workspaceId: String?, predicate: (StageTab, Int) -> Boolean) {
        val key = bucketKey(workspaceId)
        mutableSnapshot.update { reg ->
            val current = reg.visible(key) ?: return@update reg
            val removedPlugin = current.tabs
                .filterIndexed { idx, tab -> predicate(tab, idx) }
                .firstOrNull { it is StageTab.PluginView }?.key
            val nextTabs = current.tabs.filterIndexed { idx, tab -> !predicate(tab, idx) }
            val nextActive = when {
                nextTabs.isEmpty() -> null
                nextTabs.any { it.key == current.activeKey } -> current.activeKey
                else -> nextTabs.first().key
            }
            val updated = current.copy(
                tabs = nextTabs,
                activeKey = nextActive,
                maximized = if (nextTabs.isEmpty()) false else current.maximized,
                mobileFace = if (nextTabs.isEmpty()) DualStageFace.CHAT else current.mobileFace,
                userDismissedPluginViewKey = removedPlugin ?: current.userDismissedPluginViewKey,
            )
            reg.replace(key, updated)
        }
    }

    companion object {
        private const val GLOBAL_BUCKET = "__global__"
    }
}
