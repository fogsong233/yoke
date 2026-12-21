package com.arteam.node

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.graphics.Path
import android.graphics.Rect
import android.os.Build
import android.os.Bundle
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import java.util.Locale
import java.util.UUID
import java.util.concurrent.CompletableFuture

@Suppress("DEPRECATION")
internal class ArteamAccessibilityService : AccessibilityService() {
    private data class CachedNode(val node: AccessibilityNodeInfo, val signature: List<Any?>)

    private val nodes = mutableMapOf<String, CachedNode>()
    private var observingControl = false
    private var gesture: CompletableFuture<Boolean>? = null

    override fun onServiceConnected() {
        super.onServiceConnected()
        updateSubscriptions()
        instance = this
        changed?.invoke(true)
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent) {
        if (observingControl && (event.eventType and CONTROL_EVENTS) != 0) clearTree()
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
        gesture?.complete(false)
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
            val nonce = UUID.randomUUID().toString()
            return compactTree(root, { node, path ->
                val id = "$nonce:$path"
                if (observingControl && node.isVisibleToUser) {
                    nodes[id] = CachedNode(AccessibilityNodeInfo.obtain(node), signature(node))
                }
                AccessibleNode(id, node.text?.toString(), node.contentDescription?.toString(), node.className?.toString(),
                    node.isClickable, node.isEditable, node.isEnabled, node.isVisibleToUser, node.isPassword, bounds(node))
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

    fun controlWindowAllowed(): Boolean {
        val activeRoot = rootInActiveWindow
        val activePackage = activeRoot?.packageName?.toString()
        activeRoot?.recycle()
        if (activePackage == null || activePackage == packageName || activePackage in PROTECTED_PACKAGES) return false
        val windows = windows
        try {
            return windows.none { window ->
                if (window.type != AccessibilityWindowInfo.TYPE_SYSTEM || (!window.isActive && !window.isFocused)) {
                    false
                } else {
                    val root = window.root
                    val protected = root?.packageName?.toString()?.let { it in PROTECTED_PACKAGES } ?: true
                    root?.recycle()
                    protected
                }
            }
        } finally {
            windows.forEach { it.recycle() }
        }
    }

    fun click(id: String, allowed: () -> Boolean): ScreenBounds? = withNode(id) { node ->
        bounds(node).takeIf { allowed() && node.performAction(AccessibilityNodeInfo.ACTION_CLICK) }
    }

    fun type(id: String?, text: String, allowed: () -> Boolean): ScreenBounds? {
        fun enter(node: AccessibilityNodeInfo): ScreenBounds? {
            if (!node.isEditable || !node.isEnabled) return null
            val edit = if (id != null || node.isShowingHint()) TextEdit(text, text.length)
            else {
                if (node.isPassword && !node.text.isNullOrEmpty()) return null
                editText(node.text?.toString().orEmpty(), node.textSelectionStart, node.textSelectionEnd, text)
            }
            return setText(node, edit, allowed)
        }
        if (id != null) return withNode(id, ::enter)
        val node = findFocus(AccessibilityNodeInfo.FOCUS_INPUT) ?: return null
        return try {
            enter(node)
        } finally {
            node.recycle()
        }
    }

    fun systemKey(key: String, allowed: () -> Boolean): Boolean {
        val action = when (key.lowercase(Locale.ROOT)) {
            "back", "escape", "browserback" -> GLOBAL_ACTION_BACK
            "home" -> GLOBAL_ACTION_HOME
            "recents", "appswitch" -> GLOBAL_ACTION_RECENTS
            "enter" -> return enterKey(allowed)
            "backspace", "delete" -> return deleteKey(key.equals("backspace", ignoreCase = true), allowed)
            else -> return false
        }
        return allowed() && performGlobalAction(action)
    }

    private fun deleteKey(backward: Boolean, allowed: () -> Boolean): Boolean {
        val node = findFocus(AccessibilityNodeInfo.FOCUS_INPUT) ?: return false
        return try {
            if (!node.isEditable || !node.isEnabled || node.isPassword || node.isShowingHint()) return false
            val original = node.text?.toString().orEmpty()
            val edit = editText(original, node.textSelectionStart, node.textSelectionEnd, "", backward)
            edit.text != original && setText(node, edit, allowed) != null
        } finally {
            node.recycle()
        }
    }

    private fun setText(node: AccessibilityNodeInfo, edit: TextEdit, allowed: () -> Boolean): ScreenBounds? {
        val args = Bundle().apply {
            putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, edit.text)
        }
        if (!allowed() || !node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)) return null
        val selection = Bundle().apply {
            putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_START_INT, edit.caret)
            putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_END_INT, edit.caret)
        }
        if (allowed()) node.performAction(AccessibilityNodeInfo.ACTION_SET_SELECTION, selection)
        return bounds(node)
    }

    private fun AccessibilityNodeInfo.isShowingHint(): Boolean = isShowingHintText

    private fun enterKey(allowed: () -> Boolean): Boolean {
        if (Build.VERSION.SDK_INT < 30) return false
        val node = findFocus(AccessibilityNodeInfo.FOCUS_INPUT) ?: return false
        return try {
            allowed() && node.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.id)
        } finally {
            node.recycle()
        }
    }

    fun gesture(
        from: ScreenPoint,
        to: ScreenPoint,
        duration: Long,
        allowed: () -> Boolean,
    ): CompletableFuture<Boolean> {
        if (gesture != null || !allowed()) return CompletableFuture.completedFuture(false)
        val future = CompletableFuture<Boolean>()
        gesture = future
        future.whenComplete { _, _ -> if (gesture === future) gesture = null }
        val count = ((duration + 49) / 50).toInt()
        fun step(index: Int, old: GestureDescription.StrokeDescription?, previous: ScreenPoint, releasing: Boolean = false) {
            val continueAction = !releasing && allowed()
            if (!continueAction && old == null) {
                future.complete(false)
                return
            }
            val end = if (continueAction) {
                val ratio = index.toFloat() / count
                ScreenPoint(from.x + (to.x - from.x) * ratio, from.y + (to.y - from.y) * ratio)
            } else previous
            val path = Path().apply { moveTo(previous.x, previous.y); lineTo(end.x, end.y) }
            val more = continueAction && index < count
            val time = if (continueAction) duration * index / count - duration * (index - 1) / count else 1L
            val stroke = old?.continueStroke(path, 0, time, more)
                ?: GestureDescription.StrokeDescription(path, 0, time, more)
            val description = GestureDescription.Builder().addStroke(stroke).build()
            if (continueAction && !allowed()) {
                step(index, old, previous, releasing = true)
                return
            }
            val accepted = dispatchGesture(description,
                object : GestureResultCallback() {
                    override fun onCompleted(gestureDescription: GestureDescription) {
                        if (more && !future.isDone) step(index + 1, stroke, end)
                        else future.complete(continueAction && allowed())
                    }

                    override fun onCancelled(gestureDescription: GestureDescription) {
                        future.complete(false)
                    }
                }, null)
            if (!accepted) future.complete(false)
        }
        step(1, null, from)
        return future
    }

    private fun withNode(id: String, action: (AccessibilityNodeInfo) -> ScreenBounds?): ScreenBounds? {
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
    }

    private fun disconnect() {
        observingControl = false
        clearTree()
        gesture?.complete(false)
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
        var instance: ArteamAccessibilityService? = null
            private set
        var changed: ((Boolean) -> Unit)? = null
    }
}
