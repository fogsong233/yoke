package com.arteam.node.control

import com.arteam.node.surface.ScreenAction
import com.arteam.node.surface.TextEdit
import com.arteam.node.surface.editText

import android.content.ClipData
import android.content.ClipboardManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.PersistableBundle
import android.view.accessibility.AccessibilityNodeInfo
import java.util.UUID
import java.util.concurrent.CompletableFuture

internal fun setSelection(node: AccessibilityNodeInfo, start: Int, end: Int) =
    node.performAction(AccessibilityNodeInfo.ACTION_SET_SELECTION, Bundle().apply {
        putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_START_INT, start)
        putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_END_INT, end)
    })

private fun applyText(node: AccessibilityNodeInfo, text: String, allowed: () -> Boolean): Boolean {
    val args = Bundle().apply { putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text) }
    return allowed() && node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
}

internal fun setNodeText(node: AccessibilityNodeInfo, edit: TextEdit, allowed: () -> Boolean): Boolean {
    if (!applyText(node, edit.text, allowed)) return false
    if (allowed()) setSelection(node, edit.caret, edit.caret)
    return true
}

internal class AndroidTextInput(private val main: Handler, private val clipboard: ClipboardManager) {
    fun type(
        node: AccessibilityNodeInfo,
        action: ScreenAction.Text,
        verify: Boolean,
        allowed: () -> Boolean,
    ): CompletableFuture<Boolean> {
        val result = CompletableFuture<Boolean>()
        val original = node.text?.toString()
        val replace = action.clear || node.isShowingHintText
        val edit = if (replace) TextEdit(action.text, action.text.length)
        else editText(original.orEmpty(), node.textSelectionStart, node.textSelectionEnd, action.text)

        fun complete(pasted: Boolean) {
            try {
                if (pasted && action.submit) {
                    if (!node.isFocused && allowed()) node.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
                    check(allowed() && imeEnter(node)) { "Text was entered, but this field did not accept IME Enter" }
                }
                result.complete(pasted)
            } catch (error: RuntimeException) {
                result.completeExceptionally(error)
            }
        }

        fun paste() {
            try {
                if (!allowed()) return complete(false)
                if (!node.isFocused && !node.performAction(AccessibilityNodeInfo.ACTION_FOCUS)) return complete(false)
                if (replace && !node.isShowingHintText && !original.isNullOrEmpty() &&
                    (!allowed() || !setSelection(node, 0, original.length))
                ) return complete(false)
                // Pasting an empty clip does not clear existing text in many editors.
                if (action.text.isEmpty() && replace && !original.isNullOrEmpty()) return complete(false)
                pasteThroughClipboard(clipboard, main, action.text) {
                    allowed() && node.performAction(AccessibilityNodeInfo.ACTION_PASTE)
                }.whenComplete { ok, error ->
                    if (error != null) result.completeExceptionally(error) else complete(ok)
                }
            } catch (error: RuntimeException) {
                result.completeExceptionally(error)
            }
        }

        fun applied() {
            if (allowed()) setSelection(node, edit.caret, edit.caret)
            complete(true)
        }

        // Password text may be masked. Never reinsert those placeholders to simulate append.
        if (node.isPassword && !replace && !original.isNullOrEmpty()) paste()
        else if (!applyText(node, edit.text, allowed)) paste()
        else if (verify && !node.isPassword && original != edit.text) {
            main.postDelayed({
                try {
                    val stillUnchanged = allowed() && node.refresh() && node.text?.toString() == original
                    if (stillUnchanged) paste() else applied()
                } catch (error: RuntimeException) {
                    result.completeExceptionally(error)
                }
            }, 90)
        } else applied()
        return result
    }

    companion object {
        fun imeEnter(node: AccessibilityNodeInfo): Boolean = Build.VERSION.SDK_INT >= 30 &&
            node.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.id)
    }
}

internal fun pasteThroughClipboard(
    clipboard: ClipboardManager,
    main: Handler,
    text: String,
    paste: () -> Boolean,
): CompletableFuture<Boolean> {
    val previous = runCatching { clipboard.primaryClip }
    val label = UUID.randomUUID().toString()
    val clip = ClipData.newPlainText(label, text).apply {
        description.extras = PersistableBundle().apply { putBoolean("android.content.extra.IS_SENSITIVE", true) }
    }
    clipboard.setPrimaryClip(clip)
    val result = CompletableFuture<Boolean>()
    fun restore() {
        runCatching {
            // Android may restrict clipboard reads outside the focused app. Never replace a newer clip.
            if (clipboard.primaryClipDescription?.label?.toString() != label || previous.isFailure) return@runCatching
            val old = previous.getOrNull()
            if (old != null) clipboard.setPrimaryClip(old)
            else if (Build.VERSION.SDK_INT >= 28) clipboard.clearPrimaryClip()
            else clipboard.setPrimaryClip(ClipData.newPlainText("", ""))
        }
    }
    val accepted = try {
        paste()
    } catch (error: RuntimeException) {
        restore()
        result.completeExceptionally(error)
        return result
    }
    if (accepted) {
        main.postDelayed({
            restore()
            result.complete(true)
        }, 120)
    } else {
        restore()
        result.complete(false)
    }
    return result
}
