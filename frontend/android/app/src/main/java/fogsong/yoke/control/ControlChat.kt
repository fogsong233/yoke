package fogsong.yoke.control

import android.os.Handler
import android.os.Looper
import fogsong.yoke.runtime.RpcFrame
import java.util.concurrent.CompletableFuture

/** Owned by one Codex turn. All reads and notifications run on the node looper. */
internal class ControlChat(private val main: Handler = Handler(Looper.getMainLooper())) {
    data class Line(val user: Boolean, val text: String, val id: String? = null)
    data class Question(val text: String, val choices: List<String>, val multiple: Boolean)
    val lines = mutableListOf<Line>()
    var draft = ""
    var answerDraft = ""
    var onChange: (() -> Unit)? = null
    var steer: ((String, (Boolean) -> Unit) -> Unit)? = null
    var sending = false
        private set
    var failed = false
        private set
    var question: Question? = null
        private set
    private var pending: CompletableFuture<String>? = null
    private var ended = false

    fun user(text: String) = append(Line(true, text.take(2048)))

    private fun append(line: Line) {
        if (ended || line.text.isEmpty()) return
        if (lines.size == 12) lines.removeAt(0)
        lines.add(line)
        onChange?.invoke()
    }

    fun receive(frame: RpcFrame.Notification) {
        val p = frame.params
        val delta = frame.method == "item/agentMessage/delta"
        val item = p.optJSONObject("item")
        if (!delta && (frame.method != "item/completed" || item?.optString("type") != "agentMessage")) return
        val id = if (delta) p.optString("itemId") else item!!.optString("id")
        val text = if (delta) p.optString("delta") else item!!.optString("text")
        if (id.isEmpty() || text.isEmpty()) return
        fun update() {
            if (ended) return
            val index = lines.indexOfLast { it.id == id }
            if (index < 0) append(Line(false, text.takeLast(4096), id))
            else {
                val body = if (delta) lines[index].text + text else text
                lines[index] = Line(false, body.takeLast(4096), id)
                onChange?.invoke()
            }
        }
        if (Looper.myLooper() == main.looper) update() else main.post { update() }
    }

    fun ask(prompt: Question): CompletableFuture<String> {
        check(!ended && pending == null && onChange != null) { "Phone conversation unavailable" }
        val result = CompletableFuture<String>()
        answerDraft = ""
        pending = result
        question = prompt
        failed = false
        result.whenComplete { _, _ -> main.post {
            if (pending === result) {
                pending = null
                question = null
                onChange?.invoke()
            }
        } }
        onChange?.invoke()
        return result
    }

    fun answer(expected: Question, text: String): Boolean {
        if (ended || question !== expected || text.isBlank() || pending?.complete(text) != true) return false
        pending = null
        answerDraft = ""
        question = null
        append(Line(false, expected.text))
        user(text)
        return true
    }

    fun send() {
        val value = draft
        if (ended || sending || question != null || value.isBlank()) return
        val submit = steer ?: return
        sending = true
        failed = false
        onChange?.invoke()
        val receipt = { ok: Boolean ->
            sending = false
            failed = !ok
            if (ok && !ended) {
                if (draft == value) draft = ""
                user(value)
            } else onChange?.invoke()
            Unit
        }
        try { submit(value, receipt) } catch (_: RuntimeException) { receipt(false) }
    }

    fun close() {
        ended = true
        pending?.cancel(false)
        steer = null
        onChange = null
        lines.clear()
        draft = ""
        answerDraft = ""
    }
}
