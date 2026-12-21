package fogsong.yoke.ui

import fogsong.yoke.core.CenterAddress

import fogsong.yoke.data.model.*
import fogsong.yoke.data.remote.CenterApiClient
import fogsong.yoke.logic.markdown.MarkdownParser
import fogsong.yoke.logic.markdown.MdBlock
import fogsong.yoke.ui.components.PendingRemoval
import fogsong.yoke.ui.components.iconResource
import fogsong.yoke.ui.screens.board.expandNoteFolder
import fogsong.yoke.ui.screens.board.noteChild
import fogsong.yoke.ui.screens.board.resolveNoteLink
import fogsong.yoke.ui.screens.chat.*
import fogsong.yoke.ui.screens.chat.components.modelChoices
import fogsong.yoke.ui.screens.chat.components.SentPortalMath
import fogsong.yoke.ui.screens.files.FilesUiState
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class AlignmentReviewTest {
    private val originalLocale = java.util.Locale.getDefault()

    @org.junit.Before fun useEnglishLabels() = java.util.Locale.setDefault(java.util.Locale.US)
    @org.junit.After fun restoreLocale() = java.util.Locale.setDefault(originalLocale)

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
        assertEquals(SearchLanding.Found(0), page("old", 5).searchLanding("old", 10))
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

    @Test fun longToolsAndTallReplies() {
        val engine = fogsong.yoke.logic.TimelineEngine
        assertEquals("pwd", engine.commandBody("**Bash**\npwd", "Bash", ""))
        assertEquals("echo a\\nb", engine.rawCommand("**Bash**\n\u0060\u0060\u0060sh\necho a\\nb\n\u0060\u0060\u0060", "Bash"))
        assertEquals(-256, engine.collapsedOffset(0, 40, 300, 44))
        assertEquals(44, engine.collapsedOffset(-100, -200, 300, 44))
        assertTrue(engine.longToolBody("x".repeat(180), 180))
        assertTrue(engine.longToolBody("x\n".repeat(12), 24))
        assertTrue(engine.longToolBody("short", 4000))
        assertFalse(engine.longToolBody("pwd", 3))
        assertFalse(fogsong.yoke.ui.screens.chat.components.nearHistoryStart(6, 7, 3400, 120, true))
        assertTrue(fogsong.yoke.ui.screens.chat.components.nearHistoryStart(6, 7, 10, 120, true))
        assertFalse(fogsong.yoke.ui.screens.chat.components.nearHistoryStart(5, 7, 10, 120, true))
    }

    @Test fun fileReadRecoversAfterBodyDisconnectAndPreservesAuthorizationErrors() = runBlocking {
        MockWebServer().use { server ->
            server.start()
            val client = OkHttpClient()
            val api = CenterApiClient({ client }, { CenterAddress.parse(server.url("/").toString().trimEnd('/')) })
            server.enqueue(MockResponse().setBody("""{"kind":"text","content":"incomplete"}""")
                .setSocketPolicy(okhttp3.mockwebserver.SocketPolicy.DISCONNECT_DURING_RESPONSE_BODY))
            server.enqueue(MockResponse().setBody("""{"kind":"text","content":"complete"}"""))
            assertEquals("complete", api.fetchFile("w", "doc.md").content)
            assertEquals(server.takeRequest().path, server.takeRequest().path)
            server.enqueue(MockResponse().setResponseCode(403).setBody("""{"error":"Forbidden"}"""))
            assertEquals("Forbidden", api.fetchFile("w", "doc.md").error)
            assertEquals(3, server.requestCount)
            server.enqueue(MockResponse().setBody("""{"top":"/repo","branch":"dev","base":"main","against":"abc","files":[]}"""))
            val git = api.fetchDiffList("w").getOrThrow()
            assertEquals(listOf("/repo", "dev", "main", "abc"), listOf(git.top, git.branch, git.base, git.against))
        }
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

    @Test fun highlightsCannotPageAnotherWorkspace() {
        val target = HighlightTarget("w", "old")
        val other = ws.copy(id = "other", hasMore = true, messages = listOf(ChatMessage("new", "user", timestamp = 30)))
        assertNull(target.messageFor(null))
        assertNull(target.messageFor(other.id)?.let { other.searchLanding(it, null) })
        assertEquals("old", target.messageFor(ws.id))
    }

    @Test fun noteRelativeLinksStayWithinNotes() {
        val source = "notes/topic/a.md"
        assertEquals("notes/topic/sibling.md", resolveNoteLink(source, "./sibling.md"))
        assertEquals("notes/root.md", resolveNoteLink(source, "../root.md"))
        assertEquals("notes/else/b.md", resolveNoteLink(source, "notes/else/b.md#L2"))
        listOf("../../../etc/passwd", "../../file", "notes/../secret",
            "..\\..\\bad").forEach { assertNull(it, resolveNoteLink(source, it)) }
    }

    @Test fun noteRepositoryLinksPreservePathsAndLineNumbers() {
        val source = "notes/topic/a.md"
        assertEquals("notes/guide.md", resolveNoteLink(source, "notes/guide.md"))
        assertEquals("notes/other.md", resolveNoteLink(source, "../other.md"))
        assertNull(resolveNoteLink(source, "../../../escape.md"))
        listOf("src/Main.kt", "src/Main.kt#L15", "/repo/src/Main.kt", "D:/repo/src/Main.kt",
            "D:\\repo\\src\\Main.kt").forEach { assertEquals(it, resolveNoteLink(source, it)) }
    }

    @Test fun retryCanExcludeOfflineTargetsAndExplicitlyReplaceChangedShares() {
        val old = SharedFolder("docs", "1", "Docs")
        val fresh = old.copy(version = "2")
        val alternate = SharedFolder("other", "1", "Other")
        val devices = listOf("offline", "changed", "live", "done")
        val targets = devices.map { SearchTarget(it, old) }
        val hosts = devices.map { HostInfo(it, it, "remote", it != "offline",
            shares = if (it == "changed") listOf(fresh, alternate) else listOf(old)) }
        val search = TaskSearch("w", "ag", 1, targets, "done",
            devices.map { SearchRun(it, if (it == "done") "done" else "failed", false, emptyList()) })
        assertEquals(listOf(targets[2]), search.availableRetries(hosts))
        targets.filter { it.device != "live" }.forEach { assertFalse(search.acceptsRetry(listOf(it), hosts)) }
        val changed = SearchTarget("changed", fresh)
        val other = SearchTarget("changed", alternate)
        assertFalse(search.acceptsRetry(listOf(changed, other), hosts))
        assertTrue(search.acceptsRetry(listOf(other), hosts))
        val chosen = listOf(changed, targets[2])
        assertTrue(search.acceptsRetry(chosen, hosts))
        val next = search.retry(2, chosen)
        assertEquals(listOf(targets[3], changed, targets[2]), next.targets)
        val finished = next.update(next.command("task_search_status").put("state", "done")
            .put("runs", JSONArray("""[{"device":"changed","status":"failed"},{"device":"live","status":"done"}]""")))!!
        assertEquals(listOf(changed), finished.retryTargets)
        assertFalse(finished.runs.any { it.device == "offline" })
        assertEquals("done", next.runs.single().device)
        assertFalse(search.acceptsRetry(chosen, hosts.map { it.copy(connected = false) }))
    }
}
