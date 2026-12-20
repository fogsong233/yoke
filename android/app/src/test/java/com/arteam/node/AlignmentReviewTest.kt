package com.arteam.node

import com.arteam.node.data.model.*
import com.arteam.node.data.remote.CenterApiClient
import com.arteam.node.logic.markdown.MarkdownParser
import com.arteam.node.logic.markdown.MdBlock
import com.arteam.node.ui.components.PendingRemoval
import com.arteam.node.ui.components.iconResource
import com.arteam.node.ui.screens.board.expandNoteFolder
import com.arteam.node.ui.screens.board.noteChild
import com.arteam.node.ui.screens.chat.*
import com.arteam.node.ui.screens.chat.components.modelChoices
import com.arteam.node.ui.screens.chat.components.SentPortalMath
import com.arteam.node.ui.screens.files.FilesUiState
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class AlignmentReviewTest {
    private val ws = WorkspaceInfo("w", "Work", "p", "h", messagesLoaded = true)
    private val first = AgentInfo("a", "First", "model", "", "", busy = true)
    private val second = first.copy(id = "b", name = "Second")

    @Test fun archiveAndAgentRemovalRequireExplicitConfirmationOnce() {
        val sent = mutableListOf<String?>()
        for (scope in listOf("project", null)) {
            val cancelled = PendingRemoval.archive(scope, "Work") { sent.add(it) }
            cancelled.resolve(false)
            cancelled.resolve(true)
            val removal = PendingRemoval.archive(scope, "Work") { sent.add(it) }
            assertFalse(sent.contains(scope))
            assertTrue(removal.message.contains("cannot be undone"))
            removal.resolve(true)
            removal.resolve(true)
        }
        assertEquals(listOf("project", null), sent)
        PendingRemoval("Remove?", "Agent") { sent.add("agent") }.resolve(false)
        assertFalse(sent.contains("agent"))
    }

    @Test fun agentChoicesStayOnCurrentBackendWhenCatalogChanges() {
        val models = listOf(ModelOption("gpt-x", "X", "codex"), ModelOption("claude", "C", "claude"))
        assertEquals(models.take(1), modelChoices(first.copy(model = "gpt-old"), models))
        assertEquals(models.takeLast(1), modelChoices(first.copy(model = "claude"), models))
        assertTrue(modelChoices(first.copy(model = "cursor/old"), models).isEmpty())
    }

    @Test fun stoppingAllNeverTargetsDefaultAgent() {
        val live = ws.copy(agents = listOf(first, second))
        assertEquals(listOf(null, "a"), live.stopActions(first).map { it.agentId })
        assertEquals(listOf(null, "b"), live.stopActions(second).map { it.agentId })
        val idle = first.copy(busy = false)
        assertEquals(StopTurn(null, "Stop all"), ws.copy(agents = listOf(idle, second)).stopActions(idle).single())
        val queued = ws.copy(agents = listOf(first, second.copy(busy = false)),
            messages = listOf(ChatMessage("m", "user", queuedFor = "b", status = MessageStatus.QUEUED)))
        assertNull(queued.stopActions(first).first().agentId)
        assertEquals("a", ws.copy(agents = listOf(first)).stopActions(first).single().agentId)
        assertTrue(ws.copy(agents = listOf(idle)).stopActions(idle).isEmpty())
    }

    @Test fun olderSearchHitPagesUntilFoundOrExhausted() {
        fun page(id: String, at: Long, more: Boolean = true) =
            ws.copy(messages = listOf(ChatMessage(id, "user", timestamp = at)), hasMore = more)
        assertEquals(SearchLanding.Waiting, ws.copy(messagesLoaded = false).searchLanding("old", null))
        assertEquals(SearchLanding.Earlier(30), page("new", 30).searchLanding("old", null))
        assertEquals(SearchLanding.Waiting, page("new", 30).copy(loadingOlder = true).searchLanding("old", 30))
        assertEquals(SearchLanding.Earlier(10), page("mid", 10).searchLanding("old", 30))
        assertEquals(SearchLanding.Found(1), page("old", 5).searchLanding("old", 10))
        assertEquals(SearchLanding.Found(0), page("old", 5, false).searchLanding("old", 10))
        assertEquals(SearchLanding.Missing, page("mid", 10).searchLanding("old", 10))
        assertEquals(SearchLanding.Missing, page("mid", 10, false).searchLanding("old", 30))
    }

    @Test fun staleSpeedCannotCommitShortPullInEitherDirection() {
        val math = SentPortalMath
        assertTrue(math.committed(45f, 400f, math.releaseSpeed(1f, 100, 130), 32f))
        assertFalse(math.committed(45f, 400f, math.releaseSpeed(1f, 100, 210), 32f))
        assertTrue(math.committed(130f, 400f, math.releaseSpeed(-2f, 100, 210), 32f))
    }

    @Test fun retryRetainsSuccessfulRunsButNeverReusesTheirExtractionPermission() {
        val folder = SharedFolder("share", "v", "Label")
        val targets = listOf("a", "b").map { SearchTarget(it, folder) }
        val file = SearchFile("file.pdf", 12, "revision", 0)
        val done = TaskSearch("w", "a", 5, targets, "done",
            listOf(SearchRun("a", "done", false, listOf(file)), SearchRun("b", "offline", false, emptyList())))
        assertEquals(listOf(targets.last()), done.retryTargets)
        val next = done.retry(6)
        assertEquals(file, next.runs.single().files.single())
        val reply = next.command("task_search_status").put("state", "done")
            .put("runs", JSONArray("""[{"device":"b","status":"done","result":{"files":[]}}]"""))
        val updated = next.update(reply)!!
        assertTrue(updated.retryTargets.isEmpty())
        assertFalse(updated.canExtract("a", file.revision))
        assertTrue(done.canExtract("a", file.revision))
        assertEquals("done", next.update(reply.put("state", "failed"))?.state)
    }

    @Test fun notesAndSearchResultsUseTheirOwnRoots() = runBlocking {
        MockWebServer().use { server ->
            server.start()
            val client = OkHttpClient()
            val api = CenterApiClient({ client }, { CenterAddress.parse(server.url("/").toString().trimEnd('/')) })
            server.enqueue(MockResponse().setBody("""{"kind":"dir","entries":[{"name":"topic","dir":true}],"truncated":true}"""))
            val root = api.fetchFile("p", "notes", true)
            assertTrue(root.truncated)
            assertEquals("/api/file?project=p&path=notes", server.takeRequest().path)
            val dir = noteChild("notes", root.entries.single())!!
            assertTrue(expandNoteFolder(dir))
            assertFalse(expandNoteFolder("notes/_archive"))
            assertNull(noteChild(dir, DirEntryItem("../bad", false)))
            val path = noteChild(dir, DirEntryItem("read.md", false))!!
            server.enqueue(MockResponse().setBody("""{"kind":"text","content":"# Notes"}"""))
            val note = api.fetchFile("p", path, true)
            assertEquals("/api/file?project=p&path=notes%2Ftopic%2Fread.md", server.takeRequest().path)
            assertTrue(MarkdownParser.parse(note.content!!).first() is MdBlock.Heading)
            val ref = SharedFile(SearchTarget("pc", SharedFolder("docs", "v", "Docs")),
                SearchFile("a + b.md", 7, "revision", 0))
            server.enqueue(MockResponse().setBody("""{"kind":"text","content":"preview"}"""))
            assertEquals("preview", api.fetchFile("w", ref.file.path, shared = ref).content)
            val query = "device=pc&share=docs&version=v&revision=revision&path=a+%2B+b.md"
            assertEquals("/api/file?$query", server.takeRequest().path)
            assertTrue(api.rawFileUrl("w", ref.file.path, shared = ref)!!.endsWith("/api/file/raw?$query"))
            server.enqueue(MockResponse().setBody("""{"diff":"patch","truncated":true}"""))
            assertTrue(api.fetchFileDiff("w", GitChangedFile("a", "M"), "HEAD").getOrThrow().truncated)
        }
    }

    @Test fun truncatedNoticesAndIconBounds() {
        assertEquals(0, intArrayOf(9).iconResource(-1))
        assertEquals(0, intArrayOf(9).iconResource(1))
        assertEquals(9, intArrayOf(9).iconResource(0))
        assertEquals(9, intArrayOf(9).iconResource(100, 0))
        assertEquals(8, intArrayOf(0, 8).iconResource(0, 1))
        val file = FileViewResult("file", "text", false, truncated = true)
        val view = FilesUiState(fileResult = file)
        assertTrue(view.truncationNotice!!.contains("file"))
        assertNull(view.copy(tab = 1).truncationNotice)
        val list = view.copy(tab = 1, changesTruncated = true)
        assertTrue(list.truncationNotice!!.contains("files"))
        val detail = list.copy(selectedDiffFile = GitChangedFile("a", "M"))
        assertNull(detail.truncationNotice)
        assertTrue(detail.copy(diffTruncated = true).truncationNotice!!.contains("diff"))
    }
}
