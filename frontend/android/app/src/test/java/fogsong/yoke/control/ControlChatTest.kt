package fogsong.yoke.control

import android.view.View
import android.view.ViewGroup
import android.widget.EditText
import android.widget.TextView
import fogsong.yoke.core.UiText
import fogsong.yoke.core.json
import fogsong.yoke.runtime.RpcFrame
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], manifest = Config.NONE)
class ControlChatTest {
    private fun View.tree(): List<View> = listOf(this) +
        if (this is ViewGroup) (0 until childCount).flatMap { getChildAt(it).tree() } else emptyList()

    @Test fun streamingTextReconcilesAndSteeringNeedsReceipt() {
        val chat = ControlChat()
        chat.user("Check calendar")
        for (delta in listOf("First", " line")) chat.receive(RpcFrame.Notification(
            "item/agentMessage/delta", json("itemId" to "a", "delta" to delta)))
        assertEquals("First line", chat.lines.last().text)
        chat.receive(RpcFrame.Notification("item/completed",
            json("item" to json("id" to "a", "type" to "agentMessage", "text" to "Final"))))
        assertEquals(listOf("Check calendar", "Final"), chat.lines.map { it.text })
        lateinit var receipt: (Boolean) -> Unit
        var count = 0
        chat.steer = { _, done -> count++; receipt = done }
        chat.draft = "Check Friday"
        chat.send()
        chat.send()
        assertEquals(1, count)
        receipt(false)
        assertTrue(chat.failed)
        assertEquals("Check Friday", chat.draft)
        chat.send()
        chat.draft = "New draft"
        receipt(true)
        assertEquals("New draft", chat.draft)
        assertEquals("Check Friday", chat.lines.last().text)
        chat.send()
        receipt(true)
        assertEquals("", chat.draft)
    }

    @Test fun stopTracksExpandedRightEdgeAndReturnsToCompactTip() {
        val chat = ControlChat()
        var opened = false
        var editing = false
        val panel = ControlPanel(RuntimeEnvironment.getApplication(), {}) { open, edit -> opened = open; editing = edit }
        panel.bind(chat)
        chat.user("Tomorrow?")
        panel.render(AiControlUiState(AiControlPhase.ACTING, intent = "Checking"))
        panel.render(AiControlUiState())
        fun measure() {
            panel.measure(View.MeasureSpec.makeMeasureSpec(350, View.MeasureSpec.EXACTLY),
                View.MeasureSpec.makeMeasureSpec(700, View.MeasureSpec.AT_MOST))
            panel.layout(0, 0, 350, panel.measuredHeight)
        }
        measure()
        val tip = panel.tree().filterIsInstance<TextView>().first { it.text.toString() == "Checking" }
        assertEquals(tip.right, panel.stop.left)
        tip.performClick()
        measure()
        assertTrue(opened)
        assertFalse(editing)
        val rightEdge = panel.width - panel.paddingLeft - panel.paddingRight
        assertEquals(rightEdge, panel.stop.right)
        assertTrue(tip.right < panel.stop.left)
        panel.render(AiControlUiState(AiControlPhase.ACTING, intent = "Checking ".repeat(60)))
        measure()
        assertTrue(tip.right <= panel.stop.left)
        assertEquals(rightEdge, panel.stop.right)
        panel.render(AiControlUiState(AiControlPhase.ACTING, intent = "Checking"))
        panel.tree().single { it.contentDescription == UiText.message }.performClick()
        assertTrue(editing)
        measure()
        assertEquals(rightEdge, panel.stop.right)
        val editor = panel.tree().filterIsInstance<EditText>().single()
        assertTrue(editor.text.isEmpty())
        assertNull(editor.hint)
        editor.setText("unsent")
        tip.performClick()
        assertFalse(opened)
        measure()
        assertEquals(tip.right, panel.stop.left)
        assertEquals("unsent", chat.draft)
        panel.bind(ControlChat())
        assertTrue(editor.text.isEmpty())
    }

    @Test fun longPressDragsTipWithoutActivatingStop() {
        var stops = 0
        val panel = ControlPanel(RuntimeEnvironment.getApplication(), { stops++ }) { _, _ -> }
        panel.bind(ControlChat())
        val tip = panel.tree().filterIsInstance<TextView>().first()
        val moves = mutableListOf<Pair<Int, Int>>()
        panel.moveBy = { x, y -> moves.add(x to y) }
        fun event(action: Int, x: Float, y: Float) {
            val e = android.view.MotionEvent.obtain(0, 10, action, x, y, 0)
            tip.dispatchTouchEvent(e)
            e.recycle()
        }
        event(android.view.MotionEvent.ACTION_DOWN, 5f, 8f)
        event(android.view.MotionEvent.ACTION_MOVE, 7f, 9f)
        assertTrue(moves.isEmpty())
        assertTrue(tip.performLongClick())
        event(android.view.MotionEvent.ACTION_MOVE, 53f, 51f)
        event(android.view.MotionEvent.ACTION_CANCEL, 53f, 51f)
        assertEquals(listOf(46 to 42), moves)
        assertEquals(0, stops)
    }

    @Test fun multipleChoiceOnlyCompletesOnSubmit() {
        val panel = ControlPanel(RuntimeEnvironment.getApplication(), {}) { _, _ -> }
        val chat = ControlChat()
        panel.bind(chat)
        val reply = chat.ask(ControlChat.Question("Pick", listOf("A", "B", "C"), true))
        fun click(text: String) = panel.tree().filterIsInstance<TextView>().first { it.text.toString() == text }.performClick()
        click("A")
        click("C")
        assertFalse(reply.isDone)
        click(UiText.send)
        assertEquals("A、C", reply.getNow(""))
    }

    @Test
    @org.robolectric.annotation.GraphicsMode(org.robolectric.annotation.GraphicsMode.Mode.NATIVE)
    @Config(qualifiers = "w360dp-h800dp-xhdpi")
    fun expandedConversationKeepsMultipleLinesWithinCompactBounds() {
        val panel = ControlPanel(RuntimeEnvironment.getApplication(), {}) { _, _ -> }
        val chat = ControlChat()
        panel.bind(chat)
        chat.user("Can I take an hour off tomorrow?")
        chat.receive(RpcFrame.Notification("item/agentMessage/delta", json("itemId" to "a",
            "delta" to "You have two openings.\n2:00–3:30 and 4:00–5:00.\nThe first leaves a half-hour break.")))
        panel.render(AiControlUiState(AiControlPhase.OBSERVING, intent = "Checking your calendar"))
        panel.tree().filterIsInstance<TextView>().first().performClick()
        val density = panel.resources.displayMetrics.density
        val width = (336 * density).toInt()
        panel.measure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY),
            View.MeasureSpec.makeMeasureSpec((640 * density).toInt(), View.MeasureSpec.AT_MOST))
        panel.layout(0, 0, width, panel.measuredHeight)
        assertTrue(panel.height <= 215 * density)
        val reply = panel.tree().filterIsInstance<TextView>().first { it.text.startsWith("You have") }
        assertTrue(reply.lineCount >= 3)
        render(panel, "control-panel")
        val result = chat.ask(ControlChat.Question("Which time should I reserve?",
            listOf("Tomorrow, 2:00–3:00", "Tomorrow, 4:00–5:00", "Find another time"), false))
        fun action(text: String) = panel.tree().filterIsInstance<TextView>().first { it.text.toString() == text }
        assertFalse(action(UiText.send).isEnabled)
        action("Tomorrow, 4:00–5:00").performClick()
        action("Tomorrow, 2:00–3:00").performClick()
        assertFalse(action("Tomorrow, 4:00–5:00").isSelected)
        assertTrue(action("Tomorrow, 2:00–3:00").isSelected)
        assertFalse(result.isDone)
        panel.measure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY),
            View.MeasureSpec.makeMeasureSpec((640 * density).toInt(), View.MeasureSpec.AT_MOST))
        panel.layout(0, 0, width, panel.measuredHeight)
        render(panel, "control-options")
        action(UiText.send).performClick()
        assertEquals("Tomorrow, 2:00–3:00", result.getNow(""))
    }

    private fun render(panel: ControlPanel, name: String) {
        val width = panel.width
        panel.tree().forEach { it.animate().cancel(); it.alpha = 1f; it.translationY = 0f }
        val image = android.graphics.Bitmap.createBitmap(width, panel.height, android.graphics.Bitmap.Config.ARGB_8888)
        panel.draw(android.graphics.Canvas(image))
        val output = java.io.File("build/reports/bloom/$name.png")
        output.parentFile.mkdirs()
        output.outputStream().use { image.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }
    }
}
