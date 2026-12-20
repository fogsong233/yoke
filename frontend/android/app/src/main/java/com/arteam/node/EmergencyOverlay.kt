package com.arteam.node

import android.content.Context
import android.content.res.ColorStateList
import android.graphics.PixelFormat
import android.graphics.Rect
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.provider.Settings
import android.view.Gravity
import android.view.WindowManager
import android.widget.Button
import androidx.compose.ui.graphics.toArgb
import kotlin.math.roundToInt

internal class EmergencyOverlay(private val context: Context, private val revokeLease: () -> Unit) {
    private val windows = context.getSystemService(WindowManager::class.java)
    private var view: Button? = null

    fun show(): Boolean {
        if (!Settings.canDrawOverlays(context)) return false
        if (view != null) return true
        val density = context.resources.displayMetrics.density
        fun dp(value: Int) = (value * density).roundToInt()
        val button = Button(context).apply {
            text = UiText.stop_ai
            contentDescription = UiText.stop_ai_control_and_screen_sharing_now
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            textSize = 15f
            isAllCaps = false
            minHeight = dp(48)
            setPadding(dp(18), dp(8), dp(18), dp(8))
            setTextColor(ArteamDarkColors.onError.toArgb())
            backgroundTintList = null
            background = RippleDrawable(ColorStateList.valueOf(0x22FFFFFF), GradientDrawable().apply {
                cornerRadius = dp(28).toFloat()
                setColor(ArteamDarkColors.error.toArgb())
                setStroke(dp(2), ArteamDarkColors.onError.toArgb())
            }, null)
            elevation = dp(6).toFloat()
            filterTouchesWhenObscured = true
            setOnClickListener { revokeLease() }
        }
        val params = WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT, WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY, WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
            PixelFormat.TRANSLUCENT,
        ).apply {
            gravity = Gravity.TOP or Gravity.END
            x = dp(12)
            y = dp(12)
        }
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
