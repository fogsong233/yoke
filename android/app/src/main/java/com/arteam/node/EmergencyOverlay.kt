package com.arteam.node

import android.content.Context
import android.graphics.PixelFormat
import android.graphics.Rect
import android.provider.Settings
import android.view.Gravity
import android.view.WindowManager
import android.widget.Button

internal class EmergencyOverlay(private val context: Context, private val revokeLease: () -> Unit) {
    private val windows = context.getSystemService(WindowManager::class.java)
    private var view: Button? = null

    fun show(): Boolean {
        if (!Settings.canDrawOverlays(context)) return false
        if (view != null) return true
        val button = Button(context).apply {
            text = "停止 AI"
            isAllCaps = false
            filterTouchesWhenObscured = true
            setOnClickListener { revokeLease() }
        }
        val params = WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT, WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY, WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
            PixelFormat.TRANSLUCENT,
        ).apply { gravity = Gravity.TOP or Gravity.END }
        return runCatching {
            windows.addView(button, params)
            view = button
            true
        }.getOrDefault(false)
    }

    fun ready(): Boolean = view?.let { it.isAttachedToWindow && it.isShown && it.isLaidOut } == true

    fun protects(from: ScreenPoint, to: ScreenPoint): Boolean {
        val button = view ?: return false
        if (!ready()) return false
        val location = IntArray(2).also(button::getLocationOnScreen)
        val touchArea = Rect(location[0], location[1], location[0] + button.width, location[1] + button.height)
        return Rect.intersects(touchArea, Rect(
            minOf(from.x, to.x).toInt(), minOf(from.y, to.y).toInt(),
            maxOf(from.x, to.x).toInt() + 1, maxOf(from.y, to.y).toInt() + 1,
        )).not()
    }

    fun hide() {
        view?.let { runCatching { windows.removeViewImmediate(it) } }
        view = null
    }
}
