package fogsong.yoke.ui.screens.chat

import android.content.Context
import android.content.SharedPreferences
import android.net.Uri
import fogsong.yoke.data.auth.AndroidKeystoreCipher
import fogsong.yoke.data.auth.SessionCipher
import fogsong.yoke.data.model.MessageImage
import org.json.JSONArray
import org.json.JSONObject

/** Only opaque local IDs are public. Recovery never grants access to the original image URI. */
internal class OutboxJournal(
    private val prefs: SharedPreferences,
    private val cipher: SessionCipher = AndroidKeystoreCipher,
) {
    private var lastOrder = 0L
    private val order = mutableMapOf<String, Long>()

    fun save(message: OutgoingMessage): Boolean {
        val draft = message.draft
        val files = JSONArray()
        draft.files.forEach { files.put(JSONObject().put("uri", it.uri.toString()).put("name", it.name)) }
        lastOrder = maxOf(lastOrder + 1, System.currentTimeMillis())
        val record = JSONObject()
            .put("order", order.getOrPut(message.id) { lastOrder })
            .put("uploaded", JSONArray(message.uploaded.map(MessageImage::toJson)))
            .put("id", message.id)
            .put("origin", draft.destination.origin)
            .put("session", draft.destination.session)
            .put("workspace", draft.destination.workspaceId)
            .put("text", draft.text)
            .put("mode", draft.mode.name)
            .put("recipient", draft.recipient)
            .put("files", files)
        draft.quote?.let {
            record.put("quote", JSONObject().put("id", it.id).put("agent", it.agentId).put("text", it.content))
        }
        val encrypted = cipher.encrypt(record.toString())
        return encrypted.isNotEmpty() && prefs.edit().putString(message.id, encrypted).commit()
    }

    fun restore(): List<OutgoingMessage> {
        val records = prefs.all.mapNotNull { (id, value) ->
            runCatching {
                val record = JSONObject(cipher.decrypt(value as String) ?: return@mapNotNull null)
                require(record.getString("id") == id)
                val target = ChatDestination(record.getString("origin"), record.getString("workspace"), record.optional("session"))
                val images = record.getJSONArray("files")
                val draft = OutgoingDraft(
                    destination = target,
                    text = record.getString("text"),
                    mode = DeliveryMode.valueOf(record.getString("mode")),
                    recipient = record.optional("recipient"),
                    quote = record.optJSONObject("quote")?.let {
                        DraftQuote(it.getString("id"), it.optional("agent"), it.getString("text"))
                    },
                    files = List(images.length()) {
                        val file = images.getJSONObject(it)
                        PendingAttachment(Uri.parse(file.getString("uri")), file.getString("name"))
                    },
                )
                val uploaded = record.getJSONArray("uploaded")
                val refs = List(uploaded.length()) { requireNotNull(MessageImage.parse(uploaded.getJSONObject(it))) }
                require(refs.isEmpty() || refs.size == draft.files.size)
                val position = record.getLong("order")
                order[id] = position
                position to OutgoingMessage(draft, id, DeliveryStatus.UNCONFIRMED, refs)
            }.getOrNull()
        }.sortedBy { it.first }
        lastOrder = records.lastOrNull()?.first ?: 0L
        return records.map { it.second }
    }

    fun remove(id: String): Boolean {
        order.remove(id)
        return prefs.edit().remove(id).commit()
    }

    fun clear(): Boolean {
        order.clear()
        return prefs.edit().clear().commit()
    }

    private fun JSONObject.optional(name: String): String? = if (has(name)) getString(name) else null

    companion object {
        fun open(context: Context) = OutboxJournal(context.getSharedPreferences("yoke_outbox", Context.MODE_PRIVATE))
    }
}
