package fogsong.yoke.data.cache

import android.content.Context
import android.content.SharedPreferences
import fogsong.yoke.data.model.ChatMessage
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArraySet
import org.json.JSONArray
import org.json.JSONObject

internal data class PdfBookmark(
    val id: String,
    val page: Int,
    val label: String,
    val createdAt: Long,
)

internal data class PdfAskMarker(
    val id: String,
    val page: Int,
    val yRatio: Float,
    val quote: String,
    val promptPreview: String,
    val workspaceId: String,
    val messageId: String,
    val createdAt: Long,
)

internal data class PdfPendingAsk(
    val id: String,
    val docKey: String,
    val page: Int,
    val yRatio: Float,
    val quote: String,
    val snippet: String,
    val createdAt: Long,
)

internal data class PdfStudyState(
    val lastPage: Int = 1,
    val bookmarks: List<PdfBookmark> = emptyList(),
    val markers: List<PdfAskMarker> = emptyList(),
)

internal object PdfStudyProtocol {
    fun docKey(hostId: String?, scope: String, path: String): String {
        val host = (hostId ?: "center").trim()
        val normalized = path.replace('\\', '/').replace(Regex("/+"), "/").trim()
        return JSONArray().put(host).put(scope).put(normalized).toString()
    }

    fun formatAskSnippet(path: String, page: Int, quote: String): String {
        val safePath = path.replace('\\', '/').replace(Regex("[`\r\n]"), " ").trim()
        val safePage = page.coerceAtLeast(1)
        val where = "`$safePath:$safePage`"
        val clean = quote.replace("\r\n", "\n").replace('\r', '\n').trim()
        if (clean.isEmpty()) return "$where\n"
        val body = clean.split('\n').joinToString("\n") { line -> if (line.isNotEmpty()) "> $line" else ">" }
        return "$where\n$body\n"
    }

    fun extractPromptPreview(content: String, snippet: String?): String {
        val stripped = if (!snippet.isNullOrBlank()) content.replace(snippet.trim(), " ") else content
        return stripped.replace(Regex("\\s+"), " ").trim().take(200)
    }
}

internal class PdfStudyStore(private val prefs: SharedPreferences) {
    private data class AwaitingEcho(val ask: PdfPendingAsk, val promptPreview: String, val sentAt: Long)

    private val listeners = ConcurrentHashMap<String, CopyOnWriteArraySet<() -> Unit>>()
    private val pendingByWs = ConcurrentHashMap<String, MutableList<PdfPendingAsk>>()
    private val awaitingByWs = ConcurrentHashMap<String, MutableList<AwaitingEcho>>()

    fun load(docKey: String): PdfStudyState {
        val raw = prefs.getString(docKey, null) ?: return PdfStudyState()
        return runCatching {
            val json = JSONObject(raw)
            val bookmarksArr = json.optJSONArray("bookmarks") ?: JSONArray()
            val bookmarks = buildList {
                for (i in 0 until bookmarksArr.length()) {
                    val item = bookmarksArr.optJSONObject(i) ?: continue
                    add(
                        PdfBookmark(
                            id = item.getString("id"),
                            page = item.getInt("page").coerceAtLeast(1),
                            label = item.optString("label"),
                            createdAt = item.optLong("createdAt"),
                        ),
                    )
                }
            }
            val markersArr = json.optJSONArray("markers") ?: JSONArray()
            val markers = buildList {
                for (i in 0 until markersArr.length()) {
                    val item = markersArr.optJSONObject(i) ?: continue
                    add(
                        PdfAskMarker(
                            id = item.getString("id"),
                            page = item.getInt("page").coerceAtLeast(1),
                            yRatio = item.optDouble("yRatio", 0.0).toFloat().coerceIn(0f, 1f),
                            quote = item.optString("quote"),
                            promptPreview = item.optString("promptPreview"),
                            workspaceId = item.getString("workspaceId"),
                            messageId = item.getString("messageId"),
                            createdAt = item.optLong("createdAt"),
                        ),
                    )
                }
            }
            PdfStudyState(
                lastPage = json.optInt("lastPage", 1).coerceAtLeast(1),
                bookmarks = bookmarks,
                markers = markers,
            )
        }.getOrDefault(PdfStudyState())
    }

    fun observe(docKey: String, listener: () -> Unit): () -> Unit {
        val set = listeners.getOrPut(docKey) { CopyOnWriteArraySet() }
        set.add(listener)
        return { set.remove(listener) }
    }

    fun setLastPage(docKey: String, page: Int) {
        val current = load(docKey)
        val safe = page.coerceAtLeast(1)
        if (current.lastPage == safe) return
        save(docKey, current.copy(lastPage = safe))
    }

    fun addBookmark(docKey: String, page: Int, label: String): PdfBookmark {
        val current = load(docKey)
        val safePage = page.coerceAtLeast(1)
        val bookmark = PdfBookmark(
            id = UUID.randomUUID().toString(),
            page = safePage,
            label = label.trim().take(240).ifEmpty { "Page $safePage" },
            createdAt = System.currentTimeMillis(),
        )
        val updated = (current.bookmarks + bookmark).sortedWith(compareBy({ it.page }, { it.createdAt }))
        save(docKey, current.copy(bookmarks = updated))
        return bookmark
    }

    fun renameBookmark(docKey: String, id: String, label: String) {
        val trimmed = label.trim().take(240)
        if (trimmed.isEmpty()) return
        val current = load(docKey)
        save(docKey, current.copy(bookmarks = current.bookmarks.map { if (it.id == id) it.copy(label = trimmed) else it }))
    }

    fun removeBookmark(docKey: String, id: String) {
        val current = load(docKey)
        save(docKey, current.copy(bookmarks = current.bookmarks.filterNot { it.id == id }))
    }

    fun addMarker(docKey: String, marker: PdfAskMarker): PdfAskMarker {
        val current = load(docKey)
        val existing = current.markers.firstOrNull {
            it.workspaceId == marker.workspaceId && it.messageId == marker.messageId && it.page == marker.page
        }
        if (existing != null) return existing
        val updated = (current.markers + marker).sortedWith(compareBy({ it.page }, { it.yRatio }))
        save(docKey, current.copy(markers = updated))
        return marker
    }

    fun removeMarker(docKey: String, id: String) {
        val current = load(docKey)
        save(docKey, current.copy(markers = current.markers.filterNot { it.id == id }))
    }

    fun queuePendingAsk(workspaceId: String, ask: PdfPendingAsk) {
        val list = pendingByWs.getOrPut(workspaceId) { mutableListOf() }
        synchronized(list) {
            list.removeAll { it.id == ask.id }
            list.add(ask)
            while (list.size > 20) list.removeAt(0)
        }
    }

    fun clearPendingAsks(workspaceId: String) {
        pendingByWs.remove(workspaceId)
    }

    fun commitPendingAsks(workspaceId: String, sentContent: String) {
        val pending = pendingByWs.remove(workspaceId) ?: return
        val matched = synchronized(pending) { pending.filter { sentContent.contains(it.snippet.trim()) } }
        if (matched.isEmpty()) return
        val now = System.currentTimeMillis()
        val awaiting = awaitingByWs.getOrPut(workspaceId) { mutableListOf() }
        synchronized(awaiting) {
            for (ask in matched) {
                awaiting.add(
                    AwaitingEcho(
                        ask = ask,
                        promptPreview = PdfStudyProtocol.extractPromptPreview(sentContent, ask.snippet),
                        sentAt = now,
                    ),
                )
            }
            while (awaiting.size > 40) awaiting.removeAt(0)
        }
    }

    fun bindPendingMarkers(workspaceId: String, messages: List<ChatMessage>): Int {
        val awaiting = awaitingByWs[workspaceId] ?: return 0
        var bound = 0
        val now = System.currentTimeMillis()
        synchronized(awaiting) {
            val iter = awaiting.iterator()
            while (iter.hasNext()) {
                val entry = iter.next()
                val match = messages.asReversed().firstOrNull { msg ->
                    msg.kind == "user" &&
                        msg.from == null &&
                        msg.timestamp >= entry.sentAt - 60_000L &&
                        msg.content.contains(entry.ask.snippet.trim())
                }
                if (match != null) {
                    addMarker(
                        entry.ask.docKey,
                        PdfAskMarker(
                            id = entry.ask.id,
                            page = entry.ask.page,
                            yRatio = entry.ask.yRatio,
                            quote = entry.ask.quote,
                            promptPreview = entry.promptPreview,
                            workspaceId = workspaceId,
                            messageId = match.id,
                            createdAt = match.timestamp,
                        ),
                    )
                    iter.remove()
                    bound++
                } else if (now - entry.sentAt > 10 * 60_000L) {
                    iter.remove()
                }
            }
            if (awaiting.isEmpty()) awaitingByWs.remove(workspaceId)
        }
        return bound
    }

    private fun save(docKey: String, state: PdfStudyState) {
        val bookmarks = JSONArray()
        for (b in state.bookmarks.take(500)) {
            bookmarks.put(
                JSONObject()
                    .put("id", b.id)
                    .put("page", b.page)
                    .put("label", b.label)
                    .put("createdAt", b.createdAt),
            )
        }
        val markers = JSONArray()
        for (m in state.markers.take(1000)) {
            markers.put(
                JSONObject()
                    .put("id", m.id)
                    .put("page", m.page)
                    .put("yRatio", m.yRatio.toDouble())
                    .put("quote", m.quote)
                    .put("promptPreview", m.promptPreview)
                    .put("workspaceId", m.workspaceId)
                    .put("messageId", m.messageId)
                    .put("createdAt", m.createdAt),
            )
        }
        val payload = JSONObject()
            .put("lastPage", state.lastPage)
            .put("bookmarks", bookmarks)
            .put("markers", markers)
        prefs.edit().putString(docKey, payload.toString()).apply()
        listeners[docKey]?.forEach { it() }
    }

    companion object {
        @Volatile private var instance: PdfStudyStore? = null

        fun get(context: Context): PdfStudyStore {
            return instance ?: synchronized(this) {
                instance ?: PdfStudyStore(
                    context.applicationContext.getSharedPreferences("yoke_pdf_study", Context.MODE_PRIVATE),
                ).also { instance = it }
            }
        }
    }
}
