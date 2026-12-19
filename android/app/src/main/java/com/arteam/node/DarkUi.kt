package com.arteam.node

import android.app.Activity
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.os.Build
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import kotlin.math.roundToInt

internal class DarkUi(private val activity: Activity) {
    val background = Color.rgb(13, 17, 23)
    val card = Color.rgb(22, 27, 34)
    val border = Color.rgb(48, 54, 61)
    val text = Color.rgb(230, 237, 243)
    val muted = Color.rgb(139, 148, 158)
    val blue = Color.rgb(88, 166, 255)
    val green = Color.rgb(63, 185, 80)
    val red = Color.rgb(248, 81, 73)
    private val primary = Color.rgb(31, 111, 235)
    private val raised = Color.rgb(33, 38, 45)
    private val match = ViewGroup.LayoutParams.MATCH_PARENT
    private val wrap = ViewGroup.LayoutParams.WRAP_CONTENT

    fun dp(value: Int): Int = (value * activity.resources.displayMetrics.density).roundToInt()

    @Suppress("DEPRECATION")
    fun window(root: View) {
        val window = activity.window
        window.statusBarColor = background
        window.navigationBarColor = background
        if (Build.VERSION.SDK_INT >= 28) {
            window.attributes = window.attributes.apply {
                layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
            }
        }
        if (Build.VERSION.SDK_INT >= 30) window.setDecorFitsSystemWindows(false) else {
            window.decorView.systemUiVisibility = View.SYSTEM_UI_FLAG_LAYOUT_STABLE or
                View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN or View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
        }
        window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
        root.setBackgroundColor(background)
        root.setOnApplyWindowInsetsListener { view, insets ->
            if (Build.VERSION.SDK_INT >= 30) {
                val bars = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
                val keyboard = insets.getInsets(WindowInsets.Type.ime())
                view.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, keyboard.bottom))
            } else {
                val cutout = if (Build.VERSION.SDK_INT >= 28) insets.displayCutout else null
                view.setPadding(
                    maxOf(insets.systemWindowInsetLeft, cutout?.safeInsetLeft ?: 0),
                    maxOf(insets.systemWindowInsetTop, cutout?.safeInsetTop ?: 0),
                    maxOf(insets.systemWindowInsetRight, cutout?.safeInsetRight ?: 0),
                    maxOf(insets.systemWindowInsetBottom, cutout?.safeInsetBottom ?: 0),
                )
            }
            insets
        }
    }

    fun column() = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }

    fun row() = LinearLayout(activity).apply { gravity = Gravity.CENTER_VERTICAL }

    fun scroll(content: LinearLayout): ScrollView = ScrollView(activity).apply {
        isFillViewport = true
        clipToPadding = false
        content.setPadding(dp(18), dp(18), dp(18), dp(24))
        addView(FrameLayout(activity).apply {
            addView(content, FrameLayout.LayoutParams(match, wrap, Gravity.TOP or Gravity.CENTER_HORIZONTAL))
            addOnLayoutChangeListener { view, left, _, right, _, _, _, _, _ ->
                val width = minOf(right - left, dp(620))
                if (width > 0 && content.layoutParams.width != width) {
                    view.post { content.layoutParams = content.layoutParams.apply { this.width = width } }
                }
            }
        }, ViewGroup.LayoutParams(match, wrap))
    }

    fun label(value: String, size: Float = 14f, color: Int = text, strong: Boolean = false) =
        TextView(activity).apply {
            this.text = value
            textSize = size
            setTextColor(color)
            if (strong) typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            setLineSpacing(dp(3).toFloat(), 1f)
        }

    fun action(title: String, emphasized: Boolean = false, action: () -> Unit): Button = Button(activity).apply {
        text = title
        textSize = 14f
        isAllCaps = false
        minHeight = dp(48)
        minimumHeight = dp(48)
        minWidth = 0
        minimumWidth = 0
        setPadding(dp(13), dp(8), dp(13), dp(8))
        stateListAnimator = null
        setTextColor(ColorStateList(
            arrayOf(intArrayOf(android.R.attr.state_enabled), intArrayOf()),
            intArrayOf(if (emphasized) Color.WHITE else this@DarkUi.text, muted),
        ))
        background = RippleDrawable(ColorStateList.valueOf(0x3358a6ff),
            shape(if (emphasized) primary else raised, 10, if (emphasized) blue else border), null)
        setOnClickListener { action() }
    }

    fun field(description: String, type: Int): EditText = EditText(activity).apply {
        hint = description
        setSingleLine()
        inputType = type
        textSize = 15f
        setTextColor(this@DarkUi.text)
        setHintTextColor(muted)
        setPadding(dp(12), dp(9), dp(12), dp(9))
        minHeight = dp(48)
        background = shape(this@DarkUi.background, 9, border)
        imeOptions = EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
    }

    fun panel(title: String): LinearLayout = column().apply {
        setPadding(dp(16), dp(16), dp(16), dp(16))
        background = shape(card, 16, border)
        addView(label(title, 18f, strong = true))
    }

    fun shape(fill: Int, radius: Int, stroke: Int? = null) = GradientDrawable().apply {
        setColor(fill)
        cornerRadius = dp(radius).toFloat()
        stroke?.let { setStroke(dp(1), it) }
    }

    fun stack(parent: LinearLayout, view: View, top: Int = 10) {
        parent.addView(view, LinearLayout.LayoutParams(match, wrap).apply { topMargin = dp(top) })
    }

    fun status(view: TextView, value: String, color: Int, pill: Boolean = false) {
        view.text = value
        view.setTextColor(color)
        view.compoundDrawablePadding = dp(7)
        view.setCompoundDrawablesRelative(shape(color, 4).apply { setBounds(0, 0, dp(7), dp(7)) }, null, null, null)
        if (pill) {
            view.setPadding(dp(9), dp(5), dp(9), dp(5))
            view.background = shape(if (color == green) 0xff16301e.toInt() else raised, 20)
        }
    }
}

internal class CenterForm(private val ui: DarkUi, panel: LinearLayout) {
    private val address = ui.field("https://", InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI)
    private val name = ui.field("例如 Pixel 9", InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES)
    private val id = ui.field("Center 中登记的 ID", InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS)
    private val token = ui.field("Center 为此设备签发的 Token", InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD)
        .apply { importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO; isSaveEnabled = false }
    private var initialized = false

    init {
        for ((label, field) in listOf("Center URL" to address, "本机设备名" to name, "设备 ID" to id, "节点 Token" to token)) {
            val text = ui.label(label, 13f, ui.muted, strong = true)
            field.id = View.generateViewId()
            text.labelFor = field.id
            ui.stack(panel, text, 14)
            ui.stack(panel, field, 5)
        }
    }

    fun initial(config: CenterConfig) {
        if (initialized) return
        initialized = true
        address.setText(config.address?.url ?: RECOMMENDED_CENTER)
        name.setText(config.name)
        id.setText(config.id)
        token.setText(config.token)
    }

    fun value() = json(
        "url" to address.text.toString(), "name" to name.text.toString(),
        "id" to id.text.toString(), "token" to token.text.toString(),
    )
}
