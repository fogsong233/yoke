package fogsong.yoke.control

import android.content.Context
import android.content.res.Configuration
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.text.InputFilter
import android.text.TextUtils
import android.view.*
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.*
import androidx.core.widget.doAfterTextChanged
import fogsong.yoke.R
import fogsong.yoke.core.UiText
import fogsong.yoke.data.auth.AppearanceStore
import fogsong.yoke.data.auth.ThemeMode
import kotlin.math.roundToInt

/** A single overlay window keeps the conversation inside the screenshot visibility barrier. */
internal class ControlPanel(
    context: Context, stopNow: () -> Unit, private val resize: (Boolean, Boolean) -> Unit,
) : LinearLayout(context) {
    private fun dp(n: Int) = (resources.displayMetrics.density * n).roundToInt()
    private val prefs = AppearanceStore.create(context).state.value
    private val dark = when (prefs.themeMode) {
        ThemeMode.DARK -> true
        ThemeMode.LIGHT -> false
        ThemeMode.SYSTEM -> resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
    }
    private val ink = if (dark) -1 else 0xff000000.toInt()
    private val pane = if (dark) 0xff101010.toInt() else -1
    private val soft = if (dark) 0xff333333.toInt() else 0xffe9e9e9.toInt()
    private val font = if (prefs.webFont) runCatching { resources.getFont(R.font.google_sans_flex) }.getOrNull() else null
    private val keyboard = context.getSystemService(InputMethodManager::class.java)
    private fun shape(color: Int, radius: Int) = GradientDrawable().apply {
        setColor(color)
        cornerRadius = dp(radius).toFloat()
    }
    private fun label(size: Float = 14f) = TextView(context).apply {
        textSize = size
        typeface = font ?: Typeface.DEFAULT
        setTextColor(ink)
        includeFontPadding = false
        setLineSpacing(dp(2).toFloat(), 1.1f)
    }
    private fun icon(res: Int, name: String, color: Int = ink) = ImageButton(context).apply {
        background = null
        contentDescription = name
        setImageResource(res)
        setColorFilter(color)
        filterTouchesWhenObscured = true
    }
    private val header = FrameLayout(context)
    private val tip = label().apply {
        setSingleLine()
        maxWidth = minOf(dp(235), (resources.displayMetrics.widthPixels - dp(135)).coerceAtLeast(dp(96)))
        ellipsize = TextUtils.TruncateAt.END
        gravity = Gravity.CENTER_VERTICAL
        setPadding(dp(6), 0, 0, 0)
        setTypeface(typeface, Typeface.BOLD)
        setOnClickListener { if (chat != null) present(!expanded) }
    }
    val stop = FrameLayout(context).apply {
        contentDescription = UiText.stop_ai_control_and_screen_sharing_now
        filterTouchesWhenObscured = true
        addView(FrameLayout(context).apply {
            background = shape(if (dark) 0xffffa7a7.toInt() else 0xffffdddd.toInt(), 11)
            addView(View(context).apply {
                background = shape(if (dark) 0xff380003.toInt() else 0xffb54047.toInt(), 2)
            }, FrameLayout.LayoutParams(dp(10), dp(10), Gravity.CENTER))
        }, FrameLayout.LayoutParams(dp(27), dp(27), Gravity.CENTER))
        setOnClickListener { stopNow() }
    }
    private val transcript = LinearLayout(context).apply { orientation = VERTICAL }
    private val scroll = object : ScrollView(context) {
        override fun onMeasure(w: Int, h: Int) {
            super.onMeasure(w, MeasureSpec.makeMeasureSpec(dp(150), MeasureSpec.AT_MOST))
            if (transcript.childCount > 2) {
                val recent = (transcript.childCount - 2 until transcript.childCount)
                    .sumOf { transcript.getChildAt(it).measuredHeight } + dp(10)
                setMeasuredDimension(measuredWidth, minOf(recent, measuredHeight))
            }
        }
    }.apply {
        isVerticalScrollBarEnabled = false
        addView(transcript, -1, -2)
    }
    private val body = FrameLayout(context).apply {
        visibility = GONE
        addView(scroll, -1, -2)
    }
    private val write = icon(R.drawable.control_write, UiText.message, pane).apply {
        background = shape(ink, 15)
        setOnClickListener { present(true, true) }
    }
    private val optionRows = LinearLayout(context).apply { orientation = VERTICAL }
    private val choices = object : ScrollView(context) {
        override fun onMeasure(w: Int, h: Int) {
            val limit = minOf(dp(190), resources.displayMetrics.heightPixels / 3, MeasureSpec.getSize(h))
            super.onMeasure(w, MeasureSpec.makeMeasureSpec(limit, MeasureSpec.AT_MOST))
        }
    }.apply { addView(optionRows, -1, -2) }
    private val send = icon(R.drawable.control_send, UiText.send)
    private val editor = EditText(context).apply {
        background = null
        textSize = 15f
        typeface = font ?: Typeface.DEFAULT
        setTextColor(ink)
        setPadding(dp(14), dp(8), 0, dp(8))
        maxLines = 3
        filters = arrayOf(InputFilter.LengthFilter(2048))
        inputType = android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_FLAG_MULTI_LINE
        imeOptions = EditorInfo.IME_FLAG_NO_EXTRACT_UI
        doAfterTextChanged {
            if (editing) {
                if (question == null) chat?.draft = it.toString()
                else chat?.answerDraft = it.toString()
            }
            updateSend()
        }
    }
    private val composer = LinearLayout(context).apply {
        visibility = GONE
        gravity = Gravity.CENTER_VERTICAL
        background = shape(pane, 23).apply { setStroke(dp(2), ink) }
        addView(editor, LayoutParams(0, -2, 1f))
        addView(send, dp(46), dp(46))
    }
    private var chat: ControlChat? = null
    private var question: ControlChat.Question? = null
    private val selected = linkedSetOf<String>()
    private var expanded = false
    private var editing = false
    private var sending = false
    private var intent = UiText.aiPhase(AiControlPhase.IDLE)
    private val refresh = Runnable { if (expanded && question == null) messages() }

    init {
        orientation = VERTICAL
        layoutDirection = LAYOUT_DIRECTION_LTR
        header.addView(tip, FrameLayout.LayoutParams(LayoutParams.WRAP_CONTENT, dp(48)).apply {
            marginEnd = dp(48)
        })
        header.addView(stop, FrameLayout.LayoutParams(dp(48), dp(48), Gravity.END))
        addView(header, -2, dp(48))
        addView(body, -1, -2)
        body.addView(write, FrameLayout.LayoutParams(dp(38), dp(38), Gravity.BOTTOM or Gravity.END))
        addView(choices, -1, -2)
        addView(composer, LayoutParams(-1, -2).apply { topMargin = dp(10) })
        send.setOnClickListener {
            val model = chat ?: return@setOnClickListener
            val request = question
            if (request == null) model.send()
            else model.answer(request, model.answerDraft.trim())
        }
        present(false)
    }

    fun bind(next: ControlChat?) {
        if (next === chat) return
        chat?.onChange = null
        present(false)
        chat = next
        question = null
        sending = false
        selected.clear()
        editor.text.clear()
        transcript.removeAllViews()
        optionRows.removeAllViews()
        intent = UiText.aiPhase(AiControlPhase.IDLE)
        next?.onChange = ::changed
        changed()
    }

    fun render(state: AiControlUiState) {
        val current = if (state.phase == AiControlPhase.IDLE) state.afterTip else state.intent ?: state.pending?.intent
        if (!current.isNullOrBlank()) intent = current
        title()
    }

    private fun title() {
        val text = when {
            question != null -> UiText.control_question
            chat?.failed == true -> UiText.control_send_failed
            else -> intent
        }
        tip.text = text
        tip.contentDescription = text
        tip.setCompoundDrawablesRelativeWithIntrinsicBounds(0, 0, if (chat == null) 0 else
            if (expanded) R.drawable.control_up else R.drawable.control_down, 0)
        tip.compoundDrawablesRelative[2]?.setTint(ink)
        tip.compoundDrawablePadding = dp(5)
    }

    private fun updateSend() {
        send.isEnabled = !sending && !editor.text.isNullOrBlank()
        send.alpha = if (send.isEnabled) 1f else .45f
    }

    private fun changed() {
        val model = chat
        if (question !== model?.question) {
            question = model?.question
            selected.clear()
            choices.scrollTo(0, 0)
            present(true, question?.choices?.isEmpty() == true)
        } else if (sending && model?.sending == false && model.draft.isEmpty()) {
            present(true)
        }
        sending = model?.sending == true
        updateSend()
        title()
        removeCallbacks(refresh)
        if (expanded) postOnAnimation(refresh)
    }

    private fun present(open: Boolean, edit: Boolean = false) {
        val animate = open && !expanded
        if (expanded != open) {
            header.layoutParams = header.layoutParams.apply {
                width = if (open) LayoutParams.MATCH_PARENT else LayoutParams.WRAP_CONTENT
            }
        }
        expanded = open
        editing = edit
        setPadding(dp(12), 0, dp(12), if (open) dp(13) else 0)
        background = if (open) shape(pane, 28) else null
        tip.setShadowLayer(if (open) 0f else dp(3).toFloat(), 0f, 0f, pane)
        body.visibility = if (open) VISIBLE else GONE
        choices.visibility = if (open && question != null && !edit) VISIBLE else GONE
        composer.visibility = if (edit) VISIBLE else GONE
        write.visibility = if (!edit && question == null) VISIBLE else GONE
        if (open) {
            if (animate) transcript.removeAllViews()
            messages()
            if (choices.visibility == VISIBLE) options(requireNotNull(question))
        }
        if (!edit && editor.hasFocus()) {
            keyboard.hideSoftInputFromWindow(windowToken, 0)
            editor.clearFocus()
        }
        resize(open, edit)
        title()
        if (animate) {
            body.translationY = -dp(6).toFloat()
            body.alpha = 0f
            body.animate().alpha(1f).translationY(0f).setDuration(190).start()
        }
        if (edit) {
            editor.setText(if (question == null) chat?.draft.orEmpty() else chat?.answerDraft.orEmpty())
            editor.setSelection(editor.length())
            editor.post {
                if (editing && isShown) {
                    editor.requestFocus()
                    keyboard.showSoftInput(editor, InputMethodManager.SHOW_IMPLICIT)
                }
            }
        }
    }

    private fun messages() {
        val model = chat ?: return
        val follow = !scroll.canScrollVertically(1) || transcript.childCount == 0
        transcript.removeAllViews()
        val request = question
        val lines = when {
            request != null -> listOf(ControlChat.Line(false, request.text))
            model.lines.isEmpty() -> listOf(ControlChat.Line(false, intent))
            else -> model.lines
        }
        for ((index, line) in lines.withIndex()) {
            val bubble = label(if (request != null) 16f else 14f).apply {
                text = line.text
                if (line.user) {
                    background = shape(soft, 20).apply {
                        cornerRadii = intArrayOf(20,20,20,20,6,6,20,20).map { dp(it).toFloat() }.toFloatArray()
                    }
                    setPadding(dp(14), dp(8), dp(14), dp(8))
                } else setPadding(dp(6), 0, dp(4), 0)
            }
            transcript.addView(bubble, LayoutParams(-2, -2).apply {
                gravity = if (line.user) Gravity.END else Gravity.START
                if (index > 0) topMargin = dp(10)
                if (!editing && request == null && (index == lines.lastIndex || index < lines.lastIndex - 1)) marginEnd = dp(45)
            })
        }
        if (follow || request != null) scroll.post { scroll.scrollTo(0, if (request != null) 0 else transcript.height) }
    }

    private fun options(request: ControlChat.Question) {
        optionRows.removeAllViews()
        fun row() = LinearLayout(context).also {
            optionRows.addView(it, LayoutParams(-1, -2).apply { topMargin = dp(5) })
        }
        fun LinearLayout.action(text: String, primary: Boolean = false, click: () -> Unit) {
            addView(label().apply {
                this.text = text
                gravity = Gravity.CENTER
                minHeight = dp(44)
                setPadding(dp(8), dp(6), dp(8), dp(6))
                background = shape(if (primary) ink else soft, 16)
                if (primary) setTextColor(pane)
                filterTouchesWhenObscured = true
                setOnClickListener { if (question === request) click() }
            }, LayoutParams(0, -2, 1f).apply { if (childCount > 0) marginStart = dp(5) })
        }
        val columns = if (request.choices.all { it.length <= 12 }) 2 else 1
        request.choices.chunked(columns).forEach { group ->
            val line = row()
            for (choice in group) line.action(if (choice in selected) "✓  $choice" else choice, choice in selected) {
                if (!request.multiple) chat?.answer(request, choice)
                else {
                    if (!selected.add(choice)) selected.remove(choice)
                    options(request)
                }
            }
        }
        val footer = row()
        footer.action(UiText.control_reply) { present(true, true) }
        if (selected.isNotEmpty()) footer.action(UiText.send, true) { chat?.answer(request, selected.joinToString("、")) }
    }

    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        if (event.actionMasked == MotionEvent.ACTION_OUTSIDE && expanded) present(false)
        return super.dispatchTouchEvent(event)
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (event.keyCode == KeyEvent.KEYCODE_BACK && expanded) {
            if (event.action == KeyEvent.ACTION_UP) present(editing)
            return true
        }
        return super.dispatchKeyEvent(event)
    }
}
