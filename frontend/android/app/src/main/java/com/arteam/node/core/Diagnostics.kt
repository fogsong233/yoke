package com.arteam.node.core

import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

private val ANSI_CSI = Regex("\u001b\\[[0-?]*[ -/]*[@-~]")
private val ANSI_OSC = Regex("\u001b\\][^\u0007\u001b]*(?:\u0007|\u001b\\\\)")
private val URL_USERINFO = Regex("""(https?://)([^/\s@]+)@""", RegexOption.IGNORE_CASE)
private val AUTH_HEADER = Regex("""\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+""", RegexOption.IGNORE_CASE)
private val OPENAI_KEY = Regex("""\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{12,}\b""")
private val JWT_TOKEN = Regex("""\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*\b""")
private val SECRET_KV = Regex(
    """(?i)\b(access_token|refresh_token|id_token|api_key|apikey|password|secret|cookie|set-cookie|authorization|x-api-key|session_token|client_secret)\b(\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;&"']+)""",
)
private val QUERY_SECRET = Regex(
    """(?i)([?&](?:code|state|token|key|access_token|refresh_token|id_token)=)([^&\s"']+)""",
)

internal fun stripAnsi(text: String): String =
    text.replace(ANSI_OSC, "").replace(ANSI_CSI, "").replace("\r", "")

internal fun sanitizeDiagnostic(raw: String, maxLength: Int = 320): String {
    var text = stripAnsi(raw)
        .replace('\n', ' ')
        .replace('\t', ' ')
        .trim()
    if (text.isEmpty()) return ""
    text = URL_USERINFO.replace(text, "$1[REDACTED]@")
    text = AUTH_HEADER.replace(text) { "${it.groupValues[1]} [REDACTED]" }
    text = OPENAI_KEY.replace(text, "[REDACTED_KEY]")
    text = JWT_TOKEN.replace(text, "[REDACTED_JWT]")
    text = SECRET_KV.replace(text) { "${it.groupValues[1]}${it.groupValues[2]}[REDACTED]" }
    text = QUERY_SECRET.replace(text) { "${it.groupValues[1]}[REDACTED]" }
    return if (text.length <= maxLength) text else text.take(maxLength - 1) + "…"
}

internal class DiagnosticLog(private val maxEntries: Int = 40) {
    private val entries = ArrayDeque<String>()

    @Synchronized
    fun record(source: String, message: String) {
        val cleaned = sanitizeDiagnostic(message)
        if (cleaned.isEmpty()) return
        val stamp = SimpleDateFormat("HH:mm:ss", Locale.US).format(Date())
        if (entries.size >= maxEntries) entries.removeFirst()
        entries.addLast("[$stamp][$source] $cleaned")
    }

    @Synchronized
    fun snapshot(): List<String> = entries.toList()

    @Synchronized
    fun clear() {
        entries.clear()
    }
}
