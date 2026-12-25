package fogsong.yoke.ui

import fogsong.yoke.MainActivity
import fogsong.yoke.core.string
import fogsong.yoke.runtime.line

import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.unit.dp
import fogsong.yoke.data.auth.BloomTone
import fogsong.yoke.data.model.AgentInfo
import fogsong.yoke.data.model.ChatMessage
import fogsong.yoke.data.model.GitChangedFile
import fogsong.yoke.data.model.MessageStatus
import fogsong.yoke.data.model.NoticeLevel
import fogsong.yoke.data.model.QuotaCredits
import fogsong.yoke.data.model.QuotaEntry
import fogsong.yoke.data.model.QuotaWindow
import fogsong.yoke.data.model.RunState
import fogsong.yoke.data.model.StreamEvent
import fogsong.yoke.data.model.SubAgentInfo
import fogsong.yoke.logic.TimelineBlock
import fogsong.yoke.logic.TimelineEngine
import fogsong.yoke.logic.markdown.MarkdownParser
import fogsong.yoke.logic.markdown.MdBlock
import fogsong.yoke.logic.markdown.MdInline
import fogsong.yoke.logic.markdown.SyntaxHighlighter
import fogsong.yoke.ui.components.BloomArtPaths
import fogsong.yoke.ui.components.BloomPhase
import fogsong.yoke.ui.components.BloomSpriteEngine
import fogsong.yoke.ui.components.classifyActivityPhase
import fogsong.yoke.ui.components.orderedQuotaLimits
import fogsong.yoke.ui.screens.chat.components.SentPortalMath
import fogsong.yoke.ui.screens.files.ChangeTreeRow
import fogsong.yoke.ui.screens.files.ChangesTreeEngine
import fogsong.yoke.ui.screens.files.DiffRowKind
import fogsong.yoke.ui.theme.bloomPalette
import fogsong.yoke.ui.theme.bloomSplicedShape
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class BloomDesignSystemTest {
    private val originalLocale = java.util.Locale.getDefault()

    @org.junit.Before fun useEnglishLabels() = java.util.Locale.setDefault(java.util.Locale.US)
    @org.junit.After fun restoreLocale() = java.util.Locale.setDefault(originalLocale)


    @Test
    fun bloomPalettesMatchWebTokensAndSeparateBgFromPane() {
        for (tone in BloomTone.entries) {
            for (dark in listOf(false, true)) {
                val p = bloomPalette(tone, dark)
                assertNotEquals("$tone dark=$dark bg must differ from pane", p.bg, p.pane)
                assertNotEquals("$tone dark=$dark pane must differ from sel", p.pane, p.sel)
                assertNotEquals("$tone dark=$dark ink must differ from bg", p.ink, p.bg)
            }
        }
        val irisLight = bloomPalette(BloomTone.IRIS, dark = false)
        assertEquals(Color(0xFFF0F1FC), irisLight.bg)
        assertEquals(Color(0xFFFFFFFF), irisLight.pane)
        assertEquals(Color(0xFFDCE0FF), irisLight.sel)
        assertEquals(Color(0xFF5050D9), irisLight.accent)

        val jadeDark = bloomPalette(BloomTone.JADE, dark = true)
        assertEquals(Color(0xFF0B1D18), jadeDark.bg)
        assertEquals(Color(0xFF1F2523), jadeDark.pane)
        assertEquals(Color(0xFF34E5C0), jadeDark.accent)
    }

    @Test
    fun monoPaletteKeepsTextAndActionsAtHighContrastInBothModes() {
        assertEquals(BloomTone.MONO, BloomTone.fromIndex(4))
        for (dark in listOf(false, true)) {
            val palette = bloomPalette(BloomTone.MONO, dark)
            for ((foreground, background) in listOf(palette.ink to palette.pane, palette.on to palette.accent)) {
                val light = maxOf(foreground.luminance(), background.luminance())
                val shade = minOf(foreground.luminance(), background.luminance())
                assertTrue((light + 0.05f) / (shade + 0.05f) >= 7f)
            }
        }
    }

    @Test
    fun spriteEngineGeneratesFiniteContoursForEveryFormPhaseAndTransition() {
        for (formIdx in BloomSpriteEngine.forms.indices) {
            val idle = BloomSpriteEngine.spriteFrames(formIdx, BloomPhase.IDLE)[0]
            for (phase in BloomPhase.entries) {
                val strip = BloomSpriteEngine.spriteFrames(formIdx, phase)
                assertTrue("strip non-empty for $formIdx/$phase", strip.isNotEmpty())
                val sampled = BloomSpriteEngine.sample(strip, 0.37)
                val contours = BloomSpriteEngine.contours(sampled)
                assertTrue("contours non-empty for $formIdx/$phase", contours.isNotEmpty())
                for (coords in contours) {
                    assertTrue("even coordinate count >= 8", coords.size >= 8 && coords.size % 2 == 0)
                    for (v in coords) {
                        assertTrue("finite coord in $formIdx/$phase", v.isFinite())
                    }
                }
                for (t in listOf(0.0, 0.25, 0.5, 0.75, 1.0)) {
                    val blended = BloomSpriteEngine.transition(idle, sampled, t)
                    val bContours = BloomSpriteEngine.contours(blended)
                    assertTrue("transition contours non-empty", bContours.isNotEmpty())
                    for (coords in bContours) {
                        for (v in coords) assertTrue("finite transition coord", v.isFinite())
                    }
                }
            }
        }
        assertEquals(0, BloomSpriteEngine.formIndexFor("Kisara"))
        assertEquals(1, BloomSpriteEngine.formIndexFor("Isla"))
        assertEquals(2, BloomSpriteEngine.formIndexFor("Alice"))
    }

    @Test
    fun classifyActivityPhaseMatchesWebBloomRules() {
        val waitingAgent = AgentInfo(id = "a1", name = "Kisara", model = "gpt", avatar = "", color = "", isDefault = true, state = RunState.WAITING)
        assertEquals(BloomPhase.WAITING, classifyActivityPhase(waitingAgent, null))

        val workingAgent = AgentInfo(id = "a1", name = "Kisara", model = "gpt", avatar = "", color = "", isDefault = true, state = RunState.WORKING)
        val thinkMsg = ChatMessage(id = "m1", kind = "agent", content = "", status = MessageStatus.STREAMING, liveThinking = "hmm")
        assertEquals(BloomPhase.THINKING, classifyActivityPhase(workingAgent, thinkMsg))

        val mcpReadMsg = ChatMessage(
            id = "m2",
            kind = "agent",
            content = "",
            status = MessageStatus.STREAMING,
            events = listOf(StreamEvent(kind = "tool_use", toolName = "mcp__panel__read_issue")),
        )
        assertEquals(BloomPhase.READING, classifyActivityPhase(workingAgent, mcpReadMsg))

        val editMsg = ChatMessage(
            id = "m3",
            kind = "agent",
            content = "",
            status = MessageStatus.STREAMING,
            events = listOf(StreamEvent(kind = "tool_use", toolName = "edit_file")),
        )
        assertEquals(BloomPhase.WRITING, classifyActivityPhase(workingAgent, editMsg))

        val bashMsg = ChatMessage(
            id = "m4",
            kind = "agent",
            content = "",
            status = MessageStatus.STREAMING,
            events = listOf(StreamEvent(kind = "tool_use", toolName = "run_command")),
        )
        assertEquals(BloomPhase.RUNNING, classifyActivityPhase(workingAgent, bashMsg))
    }

    @Test
    fun bloomSplicedShapeComputesOuterAndInnerCorners() {
        val single = bloomSplicedShape(0, 1, outer = 22.dp, inner = 5.dp)
        val first = bloomSplicedShape(0, 3, outer = 22.dp, inner = 5.dp)
        val mid = bloomSplicedShape(1, 3, outer = 22.dp, inner = 5.dp)
        val last = bloomSplicedShape(2, 3, outer = 22.dp, inner = 5.dp)
        assertEquals(single.topStart, single.bottomEnd)
        assertNotEquals(first.topStart, first.bottomStart)
        assertEquals(mid.topStart, mid.bottomEnd)
        assertNotEquals(last.topStart, last.bottomStart)
        assertEquals(first.topStart, last.bottomStart)
    }

    @Test
    fun allVerbatimArtSvgPathsParseCleanly() {
        val customPaths = listOf(
            BloomArtPaths.MARK,
            BloomArtPaths.ALARM_STROKE,
            BloomArtPaths.WARNING_FILL,
            BloomArtPaths.WARNING_STROKE,
            BloomArtPaths.ERROR_EVENODD,
            BloomArtPaths.CHECKLIST_A,
            BloomArtPaths.CHECKLIST_B,
            BloomArtPaths.COMPACT,
            BloomArtPaths.EXPAND_MORE,
            BloomArtPaths.TUNE_LINES,
            BloomArtPaths.CONVERSATION_BACK,
            BloomArtPaths.CONVERSATION_FRONT,
            BloomArtPaths.PROJECT_BACK,
            BloomArtPaths.PROJECT_FRONT,
            BloomArtPaths.DEVICES_SCREEN,
            BloomArtPaths.DEVICES_MONITOR,
            BloomArtPaths.DEVICES_PHONE,
            BloomArtPaths.PALETTE_BLADE,
            BloomArtPaths.DARK_MOON,
            BloomArtPaths.DARK_SPARK,
            BloomArtPaths.STOP_ALL_STACK,
            BloomArtPaths.ATTACH_HILLS,
            BloomArtPaths.SEND,
            BloomArtPaths.QUEUE_PLANE,
            BloomArtPaths.QUEUE_TRAIL,
            BloomArtPaths.DRAWER_REPLY,
            BloomArtPaths.DRAWER_ARROW,
            BloomArtPaths.DRAWER_CLOUD,
        )
        for (d in customPaths) {
            assertTrue("custom path should parse to non-empty nodes", BloomArtPaths.parseNodes(d).isNotEmpty())
        }
        assertEquals(26, BloomArtPaths.symbols.size)
        for (required in listOf("chat_bubble", "download", "swap_horiz", "open_in_full", "close_fullscreen", "push_pin")) {
            assertTrue("symbol $required registered", required in BloomArtPaths.symbols)
        }
        for ((name, d) in BloomArtPaths.symbols) {
            assertTrue("symbol $name should parse to non-empty nodes", BloomArtPaths.parseNodes(d).isNotEmpty())
        }
    }

    @Test
    fun sentPortalMathMatchesWebPullAndAnchorSelection() {
        assertEquals(0f, SentPortalMath.pullPhase(0f, 1000f), 0.001f)
        assertEquals(0.5f, SentPortalMath.pullPhase(120f, 1000f), 0.001f)
        assertEquals(1f, SentPortalMath.pullPhase(400f, 1000f), 0.001f)

        val pullOpen = SentPortalMath.rubberBandPull(240f, 1000f, closing = false)
        assertTrue("rubber band pull stays bounded < 180px", pullOpen in 100f..180f)
        assertTrue("committed when > 24% width", SentPortalMath.committed(250f, 1000f, 0f, 96f))
        assertTrue("committed on fast flick", SentPortalMath.committed(120f, 1000f, 0.7f, 96f))
        assertFalse("not committed on short slow drag", SentPortalMath.committed(80f, 1000f, 0.1f, 96f))

        val rects = mapOf(
            "m1" to Rect(100f, 100f, 900f, 220f),
            "m2" to Rect(100f, 450f, 900f, 580f),
            "m3" to Rect(100f, 800f, 900f, 920f),
        )
        assertEquals("m2", SentPortalMath.findAnchorMessageId(listOf("m1", "m2", "m3"), rects, 500f))
        assertEquals("m1", SentPortalMath.findAnchorMessageId(listOf("m1", "m2", "m3"), rects, 150f))
        assertEquals("m3", SentPortalMath.findAnchorMessageId(listOf("m1", "m2", "m3"), rects, 880f))
    }

    @Test
    fun orderedQuotaLimitsSortsHighestUtilizationFirst() {
        val entries = listOf(
            QuotaEntry(
                label = "Claude",
                source = "claude",
                fiveHour = QuotaWindow(0.32, 1000L),
                sevenDay = QuotaWindow(0.84, 2000L),
            ),
            QuotaEntry(
                label = "Codex",
                source = "codex",
                credits = QuotaCredits(remaining = 25.0, total = 100.0, resetsAt = 3000L),
            ),
        )
        val ordered = orderedQuotaLimits(entries)
        assertEquals(3, ordered.size)
        assertEquals("7d", ordered[0].period)
        assertEquals("Credits", ordered[1].period)
        assertEquals("5h", ordered[2].period)
    }

    @Test
    fun changesTreeCompactsSingleChildDirsAndParsesUnifiedDiff() {
        val files = listOf(
            GitChangedFile(path = "android/app/src/MainActivity.kt", status = "modified", added = 12, removed = 3),
            GitChangedFile(path = "android/app/src/Settings.kt", status = "added", added = 40, removed = 0),
            GitChangedFile(path = "README.md", status = "modified", added = 2, removed = 1),
        )
        val tree = ChangesTreeEngine.buildTree(files)
        assertEquals(1, tree.dirs.size)
        assertEquals("android/app/src", tree.dirs[0].name)
        assertEquals(2, tree.dirs[0].files.size)
        assertEquals(1, tree.files.size)

        val openRows = ChangesTreeEngine.flattenVisible(tree, emptySet())
        assertEquals(4, openRows.size)
        assertTrue(openRows[0] is ChangeTreeRow.Folder)
        assertEquals(1, openRows[1].depth)

        val foldedRows = ChangesTreeEngine.flattenVisible(tree, setOf("android/app/src"))
        assertEquals(2, foldedRows.size)

        val diff = "@@ -10,3 +10,4 @@\n context\n-old line\n+new line 1\n+new line 2\n"
        val parsed = ChangesTreeEngine.parseUnifiedDiff(diff)
        assertEquals(5, parsed.size)
        assertEquals(DiffRowKind.HUNK, parsed[0].kind)
        assertEquals(DiffRowKind.CONTEXT, parsed[1].kind)
        assertEquals(10, parsed[1].oldLine)
        assertEquals(10, parsed[1].newLine)
        assertEquals(DiffRowKind.DEL, parsed[2].kind)
        assertEquals(11, parsed[2].oldLine)
        assertEquals(DiffRowKind.ADD, parsed[3].kind)
        assertEquals(11, parsed[3].newLine)
        assertEquals(12, parsed[4].newLine)
    }

    @Test
    fun timelineEngineInterleavesSegmentsFoldsSubagentsAndParsesPanelActions() {
        val msg = ChatMessage(
            id = "m1",
            kind = "agent",
            content = "First paragraph.Second paragraph.",
            status = MessageStatus.DONE,
            events = listOf(
                StreamEvent(kind = "thinking", content = "plan", contentOffset = 16),
                StreamEvent(kind = "tool_use", toolName = "Read", content = "**Read** `a.kt`", toolUseId = "t1", contentOffset = 16),
                StreamEvent(kind = "tool_use", toolName = "mcp__panel__message_session", content = "**message_session** `ws-123`\n> please check", toolUseId = "t2", contentOffset = 16),
                StreamEvent(kind = "tool_use", toolName = "Agent", content = "**Agent** spawn", toolUseId = "spawn-1", contentOffset = 16),
                StreamEvent(
                    kind = "subagent_start",
                    toolUseId = "spawn-1",
                    contentOffset = 16,
                    subagent = SubAgentInfo(taskId = "sa1", description = "Audit", agentType = "research", status = "running"),
                ),
                StreamEvent(
                    kind = "subagent_done",
                    contentOffset = 33,
                    subagent = SubAgentInfo(taskId = "sa1", description = "", status = "completed", summary = "All green"),
                ),
                StreamEvent(kind = "notice", level = NoticeLevel.WAKEUP, content = "Line 1\nLine 2\nLine 3", contentOffset = 33),
            ),
        )

        val (segments, liveAt) = TimelineEngine.segmentMessage(msg)
        assertEquals(-1, liveAt)
        assertEquals(2, segments.size)
        assertEquals("First paragraph.", segments[0].text)
        assertEquals("Second paragraph.", segments[1].text)

        // Subagent start + done fold together at start's offset, spawn tool_use is stripped, action & subagent split steps
        val blocks0 = TimelineEngine.timelineBlocks(segments[0].events)
        assertEquals(3, blocks0.size)
        assertTrue(blocks0[0] is TimelineBlock.Steps)
        assertEquals(2, (blocks0[0] as TimelineBlock.Steps).events.size)
        assertTrue(blocks0[1] is TimelineBlock.Action)
        val actionParts = TimelineEngine.parseActionParts((blocks0[1] as TimelineBlock.Action).ev, "message_session") { id ->
            if (id == "ws-123") "Worker A" else null
        }
        assertEquals("ws-123", actionParts.sessionId)
        assertEquals("Worker A", actionParts.targetLabel)
        assertEquals("please check", actionParts.quote)
        assertTrue(blocks0[2] is TimelineBlock.SubAgent)
        assertEquals("completed", (blocks0[2] as TimelineBlock.SubAgent).ev.subagent?.status)
        assertEquals("Audit", (blocks0[2] as TimelineBlock.SubAgent).ev.subagent?.description)

        val blocks1 = TimelineEngine.timelineBlocks(segments[1].events)
        assertEquals(1, blocks1.size)
        assertTrue(blocks1[0] is TimelineBlock.Banner)
        assertTrue(TimelineEngine.bannerFolds("wakeup", "Line 1\nLine 2\nLine 3"))
        assertEquals("Wake-up", TimelineEngine.chipLabelFor("ScheduleWakeup"))
        assertEquals("run", TimelineEngine.chipLabelFor("mcp__panel__run"))
    }

    @Test
    fun syntaxHighlighterMatchesBloomLightPaletteAndProtectsComments() {
        val py = "# def ignored(123):\nval = 42"
        val styled = SyntaxHighlighter.highlight(py, "python", isDark = false)
        // Comment span must cover "# def ignored(123):" with Bloom light comment color #626679 and not be overwritten
        val commentColor = SyntaxHighlighter.LightPalette.comment
        val commentEnd = py.indexOf('\n')
        val overlappingNonComment = styled.spanStyles.filter {
            it.start >= 0 && it.end <= commentEnd && it.start != 0 && it.item.color != commentColor
        }
        assertTrue("tokens inside Python # comment must not clobber comment color", overlappingNonComment.isEmpty())
        assertTrue("Bloom light keyword color must match styles.css #873B92", SyntaxHighlighter.LightPalette.keyword == Color(0xFF873B92))
        assertTrue("Bloom light function color must match styles.css #194DA8", SyntaxHighlighter.LightPalette.title == Color(0xFF194DA8))
        assertTrue("Bloom light string color must match styles.css #00695B", SyntaxHighlighter.LightPalette.string == Color(0xFF00695B))

        val md = MarkdownParser.parse(
            "<details>\n<summary>Trace</summary>\nLine A<br/>Line B\n<details><summary>Sub</summary>inline</details>\n</details>\n\nAfter paragraph",
        )
        assertEquals(2, md.size)
        val det = md[0] as MdBlock.Details
        assertEquals("Trace", det.summary)
        val para = det.blocks[0] as MdBlock.Paragraph
        assertTrue(para.inlines.any { it === MdInline.HardBreak })
        assertTrue("outer details must not swallow trailing content", md[1] is MdBlock.Paragraph)
    }
}
