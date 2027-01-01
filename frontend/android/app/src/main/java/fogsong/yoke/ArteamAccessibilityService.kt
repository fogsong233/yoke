package fogsong.yoke

import fogsong.yoke.control.AccessibleNode
import fogsong.yoke.control.AccessibleTree
import fogsong.yoke.control.AndroidGesture
import fogsong.yoke.control.AndroidGestures
import fogsong.yoke.control.AndroidTextInput
import fogsong.yoke.control.FingerPath
import fogsong.yoke.control.compactTree
import fogsong.yoke.control.setNodeText
import fogsong.yoke.surface.ScreenAction
import fogsong.yoke.surface.ScreenBounds
import fogsong.yoke.surface.editText

import android.accessibilityservice.AccessibilityService
import android.content.ClipboardManager
import android.graphics.Rect
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import java.util.Locale
import java.util.UUID
import java.util.concurrent.CompletableFuture

@Suppress("DEPRECATION")
internal class ArteamAccessibilityService : AccessibilityService() {
    private data class CachedNode(val node: AccessibilityNodeInfo, val signature: List<Any?>)
    data class ActiveWindow(val packageName: String?, val id: Int)

    private val nodes = mutableMapOf<String, CachedNode>()
    private var cachedWindow: ActiveWindow? = null
    private var observingControl = false
    private val main = Handler(Looper.getMainLooper())
    private val gestures = AndroidGestures(this, main)
    private val textInput by lazy { AndroidTextInput(main, getSystemService(ClipboardManager::class.java)) }

    override fun onServiceConnected() {
        super.onServiceConnected()
        updateSubscriptions()
        instance = this
        changed?.invoke(true)
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent) {
        if (observingControl && nodes.isNotEmpty() && (event.eventType and CONTROL_EVENTS) != 0 &&
            activeWindow() != cachedWindow
        ) clearTree()
    }

    fun observeControl(enabled: Boolean) {
        if (observingControl == enabled) return
        observingControl = enabled
        clearTree()
        updateSubscriptions()
    }

    private fun updateSubscriptions() {
        serviceInfo?.let { info ->
            applyControlSubscription(info, observingControl)
            serviceInfo = info
        }
        if (Build.VERSION.SDK_INT >= 33) setCacheEnabled(observingControl)
    }

    override fun onInterrupt() {
        // Interrupting feedback does not unbind the accessibility service.
        // Only disconnect() reports loss of the actual service instance.
        clearTree()
        gestures.interrupt()
    }

    override fun onUnbind(intent: android.content.Intent?): Boolean {
        disconnect()
        return super.onUnbind(intent)
    }

    override fun onDestroy() {
        disconnect()
        super.onDestroy()
    }

    fun snapshot(): AccessibleTree {
        clearTree()
        val temporaryCache = Build.VERSION.SDK_INT >= 33 && !observingControl
        if (temporaryCache) setCacheEnabled(true)
        try {
            val root = rootInActiveWindow ?: return AccessibleTree(emptyList(), false)
            cachedWindow = ActiveWindow(root.packageName?.toString(), root.windowId)
            val nonce = UUID.randomUUID().toString()
            return compactTree(root, { node, path ->
                val id = "$nonce:$path"
                if (observingControl && node.isVisibleToUser) {
                    nodes[id] = CachedNode(AccessibilityNodeInfo.obtain(node), signature(node))
                }
                AccessibleNode(id, node.text?.toString(), node.contentDescription?.toString(), node.className?.toString(),
                    node.isClickable, node.isEditable, node.isEnabled, node.isVisibleToUser, node.isPassword, bounds(node),
                    node.isLongClickable, node.isScrollable)
            }, { node, limit ->
                (0 until node.childCount).asSequence().mapNotNull { index ->
                    node.getChild(index)?.let { index to it }
                }.take(limit).toList()
            }, { it.recycle() })
        } finally {
            // The framework delivers cache-maintenance events even when eventTypes is zero.
            if (temporaryCache) setCacheEnabled(false)
        }
    }

    fun activeWindow(): ActiveWindow? {
        val root = rootInActiveWindow ?: return null
        return try {
            ActiveWindow(root.packageName?.toString(), root.windowId)
        } finally {
            root.recycle()
        }
    }

    fun controlWindowAllowed(fingers: List<FingerPath> = emptyList()): Boolean {
        val selfAllowed = allowSelfControl
        val activePackage = activeWindow()?.packageName
        if (activePackage == null || (!selfAllowed && activePackage == packageName) || protectedPackage(activePackage)) {
            return false
        }
        val windows = windows
        try {
            return windows.none { window ->
                if (window.type != AccessibilityWindowInfo.TYPE_SYSTEM && window.type != AccessibilityWindowInfo.TYPE_APPLICATION) {
                    return@none false
                }
                val focused = window.isActive || window.isFocused
                val hit = if (fingers.isEmpty()) false else {
                    val rect = Rect().also(window::getBoundsInScreen)
                    fingers.any { it.intersects(ScreenBounds(rect.left, rect.top, rect.width(), rect.height())) }
                }
                if (!focused && !hit) return@none false
                val root = window.root
                try {
                    val owner = root?.packageName?.toString()
                    if (owner != null) protectedPackage(owner) ||
                        (!selfAllowed && window.type == AccessibilityWindowInfo.TYPE_APPLICATION && owner == packageName)
                    else window.type == AccessibilityWindowInfo.TYPE_SYSTEM && focused
                } finally {
                    root?.recycle()
                }
            }
        } finally {
            windows.forEach { it.recycle() }
        }
    }

    fun click(id: String, target: (ScreenBounds) -> Unit, allowed: () -> Boolean): ScreenBounds? = withNode(id) { node ->
        val rect = bounds(node)
        if (allowed()) target(rect)
        rect.takeIf { allowed() && node.performAction(AccessibilityNodeInfo.ACTION_CLICK) }
    }

    fun inputFocusBounds(): ScreenBounds? {
        val node = findFocus(AccessibilityNodeInfo.FOCUS_INPUT) ?: return null
        return try {
            if (editable(node)) bounds(node) else null
        } finally {
            node.recycle()
        }
    }

    fun type(
        action: ScreenAction.Text,
        verify: Boolean,
        target: (ScreenBounds) -> Unit,
        allowed: () -> Boolean,
    ): CompletableFuture<ScreenBounds?> {
        val node = if (action.nodeId != null) withNode(action.nodeId, AccessibilityNodeInfo::obtain)
            else findFocus(AccessibilityNodeInfo.FOCUS_INPUT)
        if (node == null) return CompletableFuture.completedFuture(null)
        return try {
            if (!editable(node) || !allowed()) {
                node.recycle()
                CompletableFuture.completedFuture(null)
            } else {
                val rect = bounds(node)
                target(rect)
                textInput.type(node, action, verify, allowed).handle { ok, error ->
                    node.recycle()
                    if (error != null) throw java.util.concurrent.CompletionException(error)
                    rect.takeIf { ok }
                }
            }
        } catch (error: RuntimeException) {
            node.recycle()
            throw error
        }
    }

    private fun editable(node: AccessibilityNodeInfo) = node.isEnabled && (node.isEditable ||
        node.actionList.any { it.id == AccessibilityNodeInfo.ACTION_PASTE || it.id == AccessibilityNodeInfo.ACTION_SET_TEXT })

    fun systemKey(key: String, allowed: () -> Boolean): Boolean {
        val action = when (key.lowercase(Locale.ROOT)) {
            "back", "escape", "browserback" -> GLOBAL_ACTION_BACK
            "home" -> GLOBAL_ACTION_HOME
            "recents", "appswitch" -> GLOBAL_ACTION_RECENTS
            "notifications" -> GLOBAL_ACTION_NOTIFICATIONS
            "quicksettings" -> GLOBAL_ACTION_QUICK_SETTINGS
            "enter" -> return enterKey(allowed)
            "backspace", "delete" -> return deleteKey(key.equals("backspace", ignoreCase = true), allowed)
            else -> return false
        }
        return allowed() && performGlobalAction(action)
    }

    private fun deleteKey(backward: Boolean, allowed: () -> Boolean): Boolean {
        val node = findFocus(AccessibilityNodeInfo.FOCUS_INPUT) ?: return false
        return try {
            if (!node.isEditable || !node.isEnabled || node.isPassword || node.isShowingHintText) return false
            val original = node.text?.toString().orEmpty()
            val edit = editText(original, node.textSelectionStart, node.textSelectionEnd, "", backward)
            edit.text != original && setNodeText(node, edit, allowed)
        } finally {
            node.recycle()
        }
    }

    private fun enterKey(allowed: () -> Boolean): Boolean {
        if (Build.VERSION.SDK_INT < 30) return false
        val node = findFocus(AccessibilityNodeInfo.FOCUS_INPUT) ?: return false
        return try {
            allowed() && AndroidTextInput.imeEnter(node)
        } finally {
            node.recycle()
        }
    }

    fun gesture(plan: AndroidGesture, allowed: () -> Boolean) = gestures.dispatch(plan, allowed)

    private fun <T> withNode(id: String, action: (AccessibilityNodeInfo) -> T?): T? {
        val ref = nodes[id] ?: return null
        val node = ref.node
        if (!node.refresh() || !node.isVisibleToUser || !node.isEnabled || signature(node) != ref.signature) return null
        val active = rootInActiveWindow ?: return null
        val matches = try {
            node.windowId == active.windowId && node.packageName == active.packageName
        } finally {
            active.recycle()
        }
        return if (matches) action(node) else null
    }

    private fun clearTree() {
        nodes.values.forEach { it.node.recycle() }
        nodes.clear()
        cachedWindow = null
    }

    private fun disconnect() {
        observingControl = false
        clearTree()
        gestures.interrupt()
        if (instance === this) {
            instance = null
            changed?.invoke(false)
        }
    }

    private fun signature(node: AccessibilityNodeInfo): List<Any?> = listOf(
        node.windowId, node.viewIdResourceName, node.className?.toString(), bounds(node),
        if (node.isPassword) null else node.text?.toString(), node.contentDescription?.toString(),
    )

    private fun bounds(node: AccessibilityNodeInfo) = Rect().also(node::getBoundsInScreen).let {
        ScreenBounds(it.left, it.top, it.width(), it.height())
    }

    companion object {
        internal const val CONTROL_EVENTS =
            AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED or AccessibilityEvent.TYPE_WINDOWS_CHANGED

        internal fun applyControlSubscription(info: android.accessibilityservice.AccessibilityServiceInfo, observing: Boolean) {
            info.eventTypes = if (observing) CONTROL_EVENTS else 0
            info.notificationTimeout = if (observing) 50 else 0
        }

        private val PROTECTED_PACKAGES = setOf(
            "android", "com.android.systemui", "com.android.settings", "com.android.packageinstaller",
            "com.google.android.packageinstaller", "com.android.permissioncontroller",
            "com.google.android.permissioncontroller",
        )
        private fun protectedPackage(name: String) = name in PROTECTED_PACKAGES ||
            name.endsWith(".permissioncontroller") || name.endsWith(".packageinstaller")

        @Volatile var allowSelfControl: Boolean = false

        @Volatile var instance: ArteamAccessibilityService? = null
            private set
        var changed: ((Boolean) -> Unit)? = null
    }
}
