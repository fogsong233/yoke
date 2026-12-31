package fogsong.yoke.ui.screens.chat

import android.content.Context
import android.widget.Toast
import fogsong.yoke.core.UiText
import fogsong.yoke.data.auth.AppearanceStore
import fogsong.yoke.data.model.MessageImage
import fogsong.yoke.logic.CenterClient
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.util.UUID

internal enum class DeliveryMode(val wire: String?) { SEND(null), QUEUE("queue"), STEER("steer") }
internal data class DraftQuote(val id: String, val agentId: String?, val content: String)
internal data class ChatDestination(val origin: String?, val workspaceId: String, val session: String? = null)
internal data class OutgoingDraft(
    val destination: ChatDestination,
    val text: String,
    val files: List<PendingAttachment> = emptyList(),
    val quote: DraftQuote? = null,
    val mode: DeliveryMode = DeliveryMode.SEND,
    val recipient: String? = null,
)
internal enum class DeliveryStatus { SENDING, FAILED, UNCONFIRMED }
internal data class OutgoingMessage(
    val draft: OutgoingDraft,
    val id: String = UUID.randomUUID().toString(),
    val status: DeliveryStatus = DeliveryStatus.SENDING,
    val uploaded: List<MessageImage> = emptyList(),
) {
    val needsImages get() = status == DeliveryStatus.UNCONFIRMED && draft.files.isNotEmpty() && uploaded.isEmpty()
}

internal fun List<OutgoingMessage>.forDestination(target: ChatDestination?) =
    filter { it.draft.destination == target }

/** Main-thread FIFO per conversation. Legacy centers can acknowledge only one echo at a time. */
internal class ChatOutbox(
    private val scope: CoroutineScope,
    private val journal: OutboxJournal? = null,
    private val io: CoroutineDispatcher = Dispatchers.IO,
    private val drafts: AppearanceStore? = null,
    private val deliver: suspend (OutgoingMessage, suspend (List<MessageImage>) -> Boolean) -> Boolean,
) {
    private val pending = MutableStateFlow<List<OutgoingMessage>>(emptyList())
    val messages = pending.asStateFlow()
    private val storage = Mutex()
    private var restoreAllowed = true
    private val saves = mutableMapOf<String, Deferred<Boolean>>()

    init {
        if (journal != null) scope.launch {
            storage.withLock {
                val recovered = withContext(io) { journal.restore() }
                if (restoreAllowed) pending.value = recovered + pending.value
            }
        }
    }

    private fun updateJournal(change: OutboxJournal.() -> Boolean) = scope.async {
        storage.withLock { withContext(io) { journal?.change() ?: true } }
    }

    suspend fun sendPlugin(target: ChatDestination, text: String) =
        deliver(OutgoingMessage(OutgoingDraft(target, text))) { true }

    fun send(draft: OutgoingDraft) {
        val item = OutgoingMessage(draft.copy(files = draft.files.toList()))
        drafts?.beginHandoff(draft.destination.workspaceId, item.id, draft.text, draft.recipient)
        enqueue(item)
    }

    private fun releaseDraft(item: OutgoingMessage) {
        drafts?.finishHandoff(item.draft.destination.workspaceId, item.id)
    }

    fun retry(message: OutgoingMessage, replacements: List<PendingAttachment>? = null) {
        if (message.status == DeliveryStatus.SENDING || message !in pending.value) return
        if (message.needsImages != !replacements.isNullOrEmpty()) return
        val draft = replacements?.let { message.draft.copy(files = it.toList()) } ?: message.draft
        enqueue(message.copy(draft = draft, status = DeliveryStatus.SENDING))
    }

    fun discard(message: OutgoingMessage) {
        if (message.status == DeliveryStatus.SENDING || message !in pending.value) return
        pending.value -= message
        releaseDraft(message)
        if (journal != null) updateJournal { remove(message.id) }
    }

    fun clear() {
        scope.launch {
            restoreAllowed = false
            pending.value.forEach(::releaseDraft)
            pending.value = emptyList()
            saves.clear()
            if (journal != null) updateJournal { clear() }
        }
    }

    private fun next(destination: ChatDestination) = pending.value.firstOrNull {
        it.status == DeliveryStatus.SENDING && it.draft.destination == destination
    }

    // Checkpoint the exact references before the first frame. A lost ACK must not trigger a new upload.
    private suspend fun rememberImages(item: OutgoingMessage, images: List<MessageImage>): Boolean {
        if (item !in pending.value) return false
        val updated = item.copy(uploaded = images.toList())
        if (journal != null && !updateJournal { save(updated) }.await()) return false
        if (item !in pending.value) return false
        pending.value = pending.value.map { if (it == item) updated else it }
        return true
    }

    private fun enqueue(message: OutgoingMessage) {
        val destination = message.draft.destination
        val running = next(destination) != null
        pending.value = pending.value.filterNot { it.id == message.id } + message
        // Persist each tap independently, even when an earlier attachment is still uploading.
        if (journal != null) saves[message.id] = scope.async {
            val saved = storage.withLock { withContext(io) { journal.save(message) } }
            if (saved) releaseDraft(message)
            saved
        }
        if (running) return
        scope.launch {
            while (true) {
                val item = next(destination) ?: break
                val accepted = try {
                    val saved = saves.remove(item.id)?.await() != false
                    saved && item in pending.value && deliver(item) { images -> rememberImages(item, images) }
                } catch (cancel: CancellationException) {
                    throw cancel
                } catch (_: Exception) {
                    false
                }
                if (pending.value.none { it.id == item.id }) break
                if (accepted && journal != null) updateJournal { remove(item.id) }
                pending.value = if (accepted) pending.value.filterNot { it.id == item.id } else pending.value.map {
                    if (it.id == item.id) it.copy(status = DeliveryStatus.FAILED) else it
                }
            }
        }
    }
}

internal suspend fun OutgoingMessage.deliverTo(
    client: CenterClient,
    context: Context,
    rememberImages: suspend (List<MessageImage>) -> Boolean,
): Boolean = with(draft) {
    val origin = destination.origin ?: return false
    if (origin != client.currentOrigin || destination.session != client.cookieJar.outboxSession(origin)) return false
    val reply = quote?.let {
        JSONObject().put("messageId", it.id).put("agentId", it.agentId ?: JSONObject.NULL).put("content", it.content)
    }
    client.sendDraft(destination.workspaceId, text, reply, mode.wire, recipient, stableId = id) {
        if (uploaded.isNotEmpty() || files.isEmpty()) return@sendDraft uploaded
        val images = ArrayList<MessageImage>()
        for (file in files) {
            if (destination.origin != client.currentOrigin) return@sendDraft null
            val result = client.uploadImage(context, file.uri, file.name)
            val image = result.getOrNull() ?: run {
                Toast.makeText(context, result.exceptionOrNull()?.message ?: UiText.image_upload_failed, Toast.LENGTH_SHORT).show()
                return@sendDraft null
            }
            images.add(image)
        }
        if (rememberImages(images)) images else null
    }
}
