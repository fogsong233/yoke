package fogsong.yoke.ui

import android.net.Uri
import android.content.Context
import fogsong.yoke.data.auth.SessionCipher
import fogsong.yoke.data.auth.AppearanceStore
import kotlinx.coroutines.CoroutineDispatcher
import kotlin.coroutines.CoroutineContext
import fogsong.yoke.data.model.MessageImage
import org.robolectric.RuntimeEnvironment
import fogsong.yoke.ui.screens.chat.*
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], manifest = Config.NONE)
class ChatOutboxTest {
    private val destination = ChatDestination("https://one.example", "ws")

    @Test fun logoutDuringRestoreDoesNotResurrectPendingMessages() {
        val context: Context = RuntimeEnvironment.getApplication()
        val prefs = context.getSharedPreferences("logout_during_restore", Context.MODE_PRIVATE)
        val cipher = object : SessionCipher {
            override fun encrypt(plain: String) = plain
            override fun decrypt(encoded: String) = encoded
        }
        val queued = ArrayDeque<Runnable>()
        val io = object : CoroutineDispatcher() {
            override fun dispatch(context: CoroutineContext, block: Runnable) { queued.addLast(block) }
        }
        val journal = OutboxJournal(prefs, cipher)
        assertTrue(journal.save(OutgoingMessage(OutgoingDraft(destination.copy(session = "one"), "draft"))))
        assertEquals(1, journal.restore().size)
        val outbox = ChatOutbox(CoroutineScope(Dispatchers.Unconfined), journal, io) { _, _ -> false }
        outbox.clear()
        while (queued.isNotEmpty()) queued.removeFirst().run()
        assertTrue(outbox.messages.value.isEmpty())
        assertTrue(journal.restore().isEmpty())
    }

    @Test fun durableDraftAndRecipientSurviveUntilJournalCommitAndNeverClearNewEdits() {
        val context: Context = RuntimeEnvironment.getApplication()
        val prefs = context.getSharedPreferences("recovery_draft", Context.MODE_PRIVATE)
        val drafts = AppearanceStore(prefs)
        val stored = context.getSharedPreferences("recovery_outbox", Context.MODE_PRIVATE)
        val queued = ArrayDeque<Runnable>()
        val io = object : CoroutineDispatcher() {
            override fun dispatch(context: CoroutineContext, block: Runnable) { queued.addLast(block) }
        }
        fun flush() { while (queued.isNotEmpty()) queued.removeFirst().run() }
        var save = false
        val cipher = object : SessionCipher {
            override fun encrypt(plain: String) = if (save) "encrypted" else ""
            override fun decrypt(encoded: String): String? = null
        }
        val sent = mutableListOf<String>()
        val outbox = ChatOutbox(CoroutineScope(Dispatchers.Unconfined), OutboxJournal(stored, cipher), io, drafts) { item, _ ->
            sent.add(item.id)
            true
        }
        val id = destination.workspaceId
        drafts.saveDraft(id, "text")
        drafts.saveRecipient(id, "alice")
        val draft = OutgoingDraft(destination, "text", recipient = "alice")
        outbox.send(draft)
        assertEquals("", drafts.draft(id))
        assertNull(drafts.recipient(id))
        assertEquals("text", AppearanceStore(prefs).draft(id))
        assertEquals("alice", AppearanceStore(prefs).recipient(id))
        flush()
        assertTrue(sent.isEmpty())
        assertEquals("text", AppearanceStore(prefs).draft(id))
        assertEquals("alice", AppearanceStore(prefs).recipient(id))
        save = true
        outbox.retry(outbox.messages.value.single())
        flush()
        assertEquals("", AppearanceStore(prefs).draft(id))
        assertNull(AppearanceStore(prefs).recipient(id))
        drafts.saveDraft(id, "text")
        drafts.saveRecipient(id, "alice")
        outbox.send(draft)
        drafts.saveDraft(id, "text")
        drafts.saveRecipient(id, "bob")
        flush()
        assertEquals("text", AppearanceStore(prefs).draft(id))
        assertEquals("bob", AppearanceStore(prefs).recipient(id))
        assertEquals(2, sent.size)
    }

    @Test fun unconfirmedItemsRestorePrivatelyWithoutResendingOrOverwritingTheNextDraft() {
        val context: Context = RuntimeEnvironment.getApplication()
        val prefs = context.getSharedPreferences("test_outbox", Context.MODE_PRIVATE)
        val data = mutableMapOf<String, String>()
        val cipher = object : SessionCipher {
            override fun encrypt(plain: String) = java.util.UUID.randomUUID().toString().also { data[it] = plain }
            override fun decrypt(encoded: String) = data[encoded]
        }
        val scope = CoroutineScope(Dispatchers.Unconfined)
        val waiting = CompletableDeferred<Boolean>()
        fun restart(answer: suspend (OutgoingDraft) -> Boolean) =
            ChatOutbox(scope, OutboxJournal(prefs, cipher), Dispatchers.Unconfined) { item, _ -> answer(item.draft) }
        val running = restart { waiting.await() }
        val file = PendingAttachment(Uri.parse("content://docs/1"), "original.png")
        val target = destination.copy(session = "first")
        val one = OutgoingDraft(target, "private text", listOf(file), DraftQuote("q", null, "quoted"), DeliveryMode.QUEUE, "alice")
        val two = OutgoingDraft(target, "second")
        running.send(one)
        running.send(two)
        assertEquals(2, prefs.all.size)
        assertFalse(prefs.all.toString().contains("private text"))
        assertFalse(prefs.all.toString().contains("quoted"))
        assertFalse(prefs.all.toString().contains("original.png"))
        val sent = mutableListOf<OutgoingDraft>()
        val restored = restart { sent.add(it); true }
        val rows = restored.messages.value
        assertEquals(listOf(one, two), rows.map { it.draft })
        assertTrue(rows.all { it.status == DeliveryStatus.UNCONFIRMED })
        assertTrue(rows.forDestination(target.copy(session = "other")).isEmpty())
        assertTrue(rows.forDestination(target.copy(origin = "https://other.example")).isEmpty())
        assertTrue(sent.isEmpty())
        restored.retry(rows.first())
        assertTrue(sent.isEmpty())
        val replacement = PendingAttachment(Uri.parse("content://docs/2"), "replacement.png")
        restored.retry(rows.first(), listOf(replacement))
        assertEquals(listOf(one.copy(files = listOf(replacement))), sent)
        assertEquals(two, restored.messages.value.single().draft)
        restored.discard(rows.last())
        assertTrue(restart { error("must not send") }.messages.value.isEmpty())
        waiting.cancel()
    }

    @Test fun uploadedReferencesAndClientIdSurviveRestartAfterALostAcknowledgement() {
        val context: Context = RuntimeEnvironment.getApplication()
        val prefs = context.getSharedPreferences("lost_ack", Context.MODE_PRIVATE)
        val data = mutableMapOf<String, String>()
        val cipher = object : SessionCipher {
            override fun encrypt(plain: String) = java.util.UUID.randomUUID().toString().also { data[it] = plain }
            override fun decrypt(encoded: String) = data[encoded]
        }
        val scope = CoroutineScope(Dispatchers.Unconfined)
        val receipts = listOf(MessageImage("one.png", "/uploads/one.png"))
        val attempts = mutableListOf<OutgoingMessage>()
        fun restart() = ChatOutbox(scope, OutboxJournal(prefs, cipher), Dispatchers.Unconfined) { item, save ->
            attempts.add(item)
            if (attempts.size == 1) {
                assertTrue(save(receipts))
                false
            } else true
        }
        val draft = OutgoingDraft(destination, "uploaded", listOf(PendingAttachment(Uri.parse("content://docs/1"), "one.png")))
        restart().send(draft)
        val restored = restart()
        val original = restored.messages.value.single()
        assertFalse(original.needsImages)
        restored.retry(original)
        assertTrue(restored.messages.value.isEmpty())
        assertEquals(2, attempts.size)
        assertEquals(attempts.first().id, attempts.last().id)
        assertEquals(receipts, attempts.last().uploaded)
    }

    @Test fun rapidSendsKeepEveryAttachmentQuoteAndRecipientThroughIndependentRetry() {
        val answers = List(3) { CompletableDeferred<Boolean>() }
        val sent = mutableListOf<OutgoingDraft>()
        val outbox = ChatOutbox(CoroutineScope(Dispatchers.Unconfined)) { item, _ ->
            sent.add(item.draft)
            answers[sent.lastIndex].await()
        }
        val file = PendingAttachment(Uri.parse("content://yoke/image/1"), "one.jpg")
        val quote = DraftQuote("id", "alice", "first quote")
        val draft = OutgoingDraft(destination, "original", listOf(file), quote, DeliveryMode.QUEUE, "bob")
        val attachments = mutableListOf(file)
        outbox.send(draft.copy(files = attachments))
        attachments.clear()
        val second = OutgoingDraft(destination, "literal @name", mode = DeliveryMode.STEER)
        outbox.send(second)
        assertEquals(listOf(draft, second), outbox.messages.value.map { it.draft })
        assertEquals(listOf(draft), sent)
        assertTrue(outbox.messages.value.all { it.status == DeliveryStatus.SENDING })

        answers[0].complete(false)
        val failed = outbox.messages.value.first()
        assertEquals(DeliveryStatus.FAILED, failed.status)
        assertEquals(listOf(draft, second), sent)
        answers[1].complete(true)
        assertEquals(failed, outbox.messages.value.single())

        outbox.retry(failed)
        outbox.retry(failed)
        outbox.discard(failed)
        assertEquals(DeliveryStatus.SENDING, outbox.messages.value.single().status)
        assertEquals(listOf(draft, second, draft), sent)
        answers[2].complete(true)
        assertTrue(outbox.messages.value.isEmpty())
    }

    @Test fun independentDestinationsDiscardAndLogoutNeverResurrectFailedMessages() {
        val wait = CompletableDeferred<Boolean>()
        val sent = mutableListOf<OutgoingDraft>()
        val outbox = ChatOutbox(CoroutineScope(Dispatchers.Unconfined)) { item, _ ->
            sent.add(item.draft)
            if (item.draft.destination == destination) wait.await() else error("upload failed")
        }
        val first = OutgoingDraft(destination, "first")
        val other = OutgoingDraft(destination.copy(workspaceId = "second"), "second")
        val third = OutgoingDraft(destination.copy(origin = "https://two.example"), "third")
        listOf(first, other, third).forEach(outbox::send)
        assertEquals(listOf(first, other, third), sent)
        val failed = outbox.messages.value.last()
        assertEquals(DeliveryStatus.FAILED, failed.status)
        outbox.discard(failed)
        outbox.retry(failed)
        assertEquals(listOf(first, other), outbox.messages.value.map { it.draft })
        outbox.send(first.copy(text = "same chat"))
        outbox.clear()
        wait.complete(false)
        assertEquals(listOf(first, other, third), sent)
        assertTrue(outbox.messages.value.isEmpty())
    }
}
