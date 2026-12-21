package fogsong.yoke.runtime

import fogsong.yoke.core.integer
import fogsong.yoke.core.json
import fogsong.yoke.core.number
import fogsong.yoke.core.requiredString
import fogsong.yoke.core.sanitizeDiagnostic
import fogsong.yoke.core.string

import java.time.Instant
import org.json.JSONArray
import org.json.JSONObject

internal class CodexLimits {
    private val windows = mutableMapOf<String, JSONObject>()
    private var plan: String? = null

    fun update(limits: JSONObject): JSONObject {
        plan = limits.string("planType") ?: plan
        for (key in listOf("primary", "secondary")) {
            val window = limits.optJSONObject(key) ?: continue
            windows[if (window.optInt("windowDurationMins") <= 1440) "five_hour" else "seven_day"] = window
        }
        fun quota(key: String): JSONObject? {
            val w = windows[key] ?: return null
            return json("utilization" to w.optDouble("usedPercent", 0.0) / 100, "resetsAt" to (w.integer("resetsAt") ?: return null))
        }
        return json("label" to "Codex", "source" to "codex", "fetchedAt" to System.currentTimeMillis(),
            "fiveHour" to quota("five_hour"), "sevenDay" to quota("seven_day"))
    }

    fun refused(): JSONObject {
        val spent = windows.entries.filter { it.value.optInt("usedPercent") >= 100 }.maxByOrNull { it.value.optLong("resetsAt") }
        return json().apply {
            spent?.let {
                put("rateLimitType", it.key)
                it.value.integer("resetsAt")?.let { time -> put("resetsAt", time) }
            }
        }
    }

    fun info(): JSONObject? {
        if (windows.isEmpty() && plan == null) return null
        val limits = json()
        for ((key, w) in windows) {
            val reset = w.integer("resetsAt")?.let { Instant.ofEpochSecond(it).toString() }
            limits.put(key, json("utilization" to w.number("usedPercent"), "resets_at" to reset))
        }
        return json("rate_limits" to limits, "subscription_type" to plan)
    }
}

internal fun stream(kind: String, content: String = "") = json("kind" to kind, "content" to content)
internal fun JSONObject.addCount(key: String, amount: Long) = put(key, optLong(key) + amount.coerceAtLeast(0))

// One mapper per turn. The service queue observes the final idle snapshot before
// handling a terminal result, so the caller publishes the returned event itself.
internal class CodexStream(
    private val emit: (String, Any) -> Unit,
    private val limits: CodexLimits,
    private val quota: (JSONObject) -> Unit,
) {
    private val lengths = mutableMapOf<String, Int>()
    private val started = mutableMapOf<String, Long>()
    private val tools = mutableSetOf<String>()
    private var error: JSONObject? = null
    private var firstInput = true
    private var hasText = false
    val pending = mutableListOf<String>()

    private fun text(id: String, value: String) {
        if (value.isEmpty()) return
        val prefix = if (hasText && id !in lengths) "\n\n" else ""
        lengths[id] = (lengths[id] ?: 0) + value.length
        hasText = true
        emit("event", stream("text_delta", prefix + value))
    }

    private fun toolResult(id: String, value: String, failed: Boolean, duration: Long? = null) {
        if (!tools.remove(id)) return
        val elapsed = System.currentTimeMillis() - (started.remove(id) ?: 0)
        emit("event", stream("tool_result", value.take(65536)).put("toolUseId", id)
            .put("durationMs", duration ?: elapsed).put("isError", failed))
    }

    fun closeTools() {
        for (id in tools.toList()) toolResult(id, "(stopped)", true)
    }

    private fun JSONArray?.lines(): String = if (this == null) "" else (0 until length()).mapNotNull {
        optJSONObject(it)?.string("text") ?: opt(it) as? String
    }.joinToString("\n")

    private fun item(item: JSONObject, completed: Boolean) {
        val id = item.string("id") ?: return
        val type = item.string("type")
        when (type) {
            "agentMessage" -> if (completed) text(id, item.string("text").orEmpty().drop(lengths[id] ?: 0))
            "userMessage" -> if (!completed) {
                val tagged = item.string("clientId")
                val input = tagged ?: pending.firstOrNull().takeUnless { firstInput }
                firstInput = false
                if (input != null && pending.remove(input)) {
                    hasText = false
                    emit("steered", input)
                }
            }
            "reasoning" -> if (!completed) started[id] = System.currentTimeMillis() else {
                val value = item.optJSONArray("summary").lines().ifBlank { item.optJSONArray("content").lines() }
                if (value.isNotBlank()) emit("event", stream("thinking", value).apply {
                    started.remove(id)?.let { put("durationMs", System.currentTimeMillis() - it) }
                })
            }
            "contextCompaction" -> if (completed) emit("event", stream("compact", "Context compacted"))
            "mcpToolCall", "dynamicToolCall", "webSearch", "commandExecution", "fileChange", "imageView" -> {
                if (tools.add(id)) {
                    val server = item.string("server") ?: item.string("namespace")
                    val tool = item.string("tool") ?: type
                    val name = if (server == null) tool else "mcp__${server}__${tool}"
                    val start = System.currentTimeMillis()
                    started[id] = start
                    val command = when {
                        type == "commandExecution" -> item.string("command")
                        tool == "android_shell" -> item.optJSONObject("arguments")?.string("command")
                        else -> null
                    }
                    val body = if (command.isNullOrBlank()) "**$name**" else {
                        val fence = "\u0060".repeat(maxOf(3, 1 + (Regex("\u0060+").findAll(command)
                            .maxOfOrNull { it.value.length } ?: 0)))
                        "**$name**\n${fence}sh\n$command\n$fence"
                    }
                    emit("event", stream("tool_use", body).put("toolName", name)
                        .put("toolUseId", id).put("startedAt", start))
                }
                if (completed) {
                    val result = item.optJSONObject("result")
                    val failure = item.optJSONObject("error")?.string("message")
                    val value = failure ?: item.string("aggregatedOutput") ?: item.optJSONArray("contentItems").lines()
                        .ifEmpty { result?.optJSONArray("content").lines() }.ifEmpty { item.string("status") ?: "done" }
                    toolResult(id, value, failure != null || item.string("status") == "failed" ||
                        item.opt("success") == false || result?.opt("isError") == true, item.integer("durationMs"))
                }
            }
        }
    }

    fun receive(frame: RpcFrame.Notification, usage: JSONObject): JSONObject? {
        val p = frame.params
        when (frame.method) {
            "item/agentMessage/delta" -> text(p.requiredString("itemId"), p.string("delta").orEmpty())
            "item/reasoning/summaryTextDelta", "item/reasoning/textDelta" ->
                emit("event", stream("thinking_delta", p.string("delta").orEmpty()))
            "item/started", "item/completed" -> p.optJSONObject("item")?.let { item(it, frame.method == "item/completed") }
            "thread/tokenUsage/updated" -> {
                val tokens = p.optJSONObject("tokenUsage") ?: return null
                val last = tokens.optJSONObject("last") ?: return null
                val cached = last.optLong("cachedInputTokens")
                usage.addCount("input_tokens", last.optLong("inputTokens") - cached)
                usage.addCount("output_tokens", last.optLong("outputTokens"))
                usage.addCount("cache_read_tokens", cached)
                usage.addCount("cache_creation_tokens", last.optLong("cacheWriteInputTokens"))
                val used = last.optLong("totalTokens") - last.optLong("reasoningOutputTokens")
                val window = tokens.optLong("modelContextWindow")
                if (window > 0 && used > 0) emit("context", json("tokens" to used, "window" to window))
            }
            "account/rateLimits/updated" -> p.optJSONObject("rateLimits")?.let { quota(limits.update(it)) }
            "warning" -> emit("event", stream("notice", sanitizeDiagnostic(p.string("message").orEmpty())).put("level", "warning"))
            "error" -> {
                val cause = p.optJSONObject("error")
                if (p.optBoolean("willRetry")) emit("event", stream("retry", sanitizeDiagnostic(cause?.string("message") ?: "Retrying")))
                else error = cause
            }
            "turn/completed" -> {
                val turn = p.getJSONObject("turn")
                return when (turn.string("status")) {
                    "completed" -> stream("result")
                    "interrupted" -> stream("result").put("interrupted", true)
                    else -> {
                        val cause = turn.optJSONObject("error") ?: error
                        if (cause?.string("codexErrorInfo") == "usageLimitExceeded") emit("rateLimit", limits.refused())
                        stream("error", sanitizeDiagnostic(cause?.string("message") ?: "Codex turn failed"))
                    }
                }
            }
        }
        return null
    }
}
