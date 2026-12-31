package fogsong.yoke.ui

import android.graphics.Bitmap
import android.os.Looper
import android.os.SystemClock
import android.view.MotionEvent
import android.view.View
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Recomposer
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsOwner
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import androidx.compose.ui.unit.dp
import fogsong.yoke.data.auth.AppearancePrefs
import fogsong.yoke.data.auth.BloomTone
import fogsong.yoke.data.media.ImageLoader
import fogsong.yoke.data.model.AgentInfo
import fogsong.yoke.data.model.CenterUiState
import fogsong.yoke.data.model.ChatMessage
import fogsong.yoke.data.model.HostInfo
import fogsong.yoke.data.model.MessageOrigin
import fogsong.yoke.data.model.MessageStatus
import fogsong.yoke.data.model.WorkspaceInfo
import fogsong.yoke.ui.components.MarkdownView
import fogsong.yoke.ui.components.Typeset
import fogsong.yoke.ui.components.formula
import fogsong.yoke.ui.components.formulaInk
import fogsong.yoke.ui.components.layoutFormulas
import fogsong.yoke.ui.screens.chat.ChatScreen
import fogsong.yoke.ui.screens.chat.ChatOutbox
import fogsong.yoke.ui.screens.chat.components.AgentMessageCard
import fogsong.yoke.ui.screens.chat.components.MessageSelection
import fogsong.yoke.ui.screens.drawer.BloomDrawerState
import fogsong.yoke.ui.screens.drawer.rememberRotaryDrawerController
import fogsong.yoke.ui.screens.files.BloomCodeView
import fogsong.yoke.ui.screens.main.DualStageWorkspaceLayout
import fogsong.yoke.ui.screens.stage.DualStageFace
import fogsong.yoke.ui.screens.stage.StageSide
import fogsong.yoke.ui.theme.BloomExpressiveTheme
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.android.asCoroutineDispatcher
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w360dp-h800dp-xhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class FileLinkTouchTest {
    private val agent = AgentInfo("a", "Lead", "model", "", "", isDefault = true)
    private val fullPath = "D:/yoke/server/local/library/library.ts"
    private val rangePath = "D:/yoke/server/core/workspace/cwd-tracker.ts#L10-L20"
    private val sampleMd =
        "Open [`library.ts`](file:///$fullPath) and [**`cwd-tracker.ts`**](file:///$rangePath) now."

    private val loader by lazy {
        ImageLoader(RuntimeEnvironment.getApplication(), { OkHttpClient() }, { null })
    }

    @Test
    fun realTouchOnBacktickLinkInMarkdownViewOpensFullPath() {
        val opened = mutableListOf<String>()
        runTouchTest(after = { view ->
            val target = findTextCenter(view, "library.ts")
            tap(view, target)
            settle(view)
            val rangeTarget = findTextCenter(view, "cwd-tracker.ts")
            tap(view, rangeTarget)
            settle(view)
            assertEquals(listOf(fullPath, rangePath), opened)
        }) {
            Box(Modifier.fillMaxSize().padding(16.dp)) {
                MarkdownView(markdown = sampleMd, selectable = true, onOpenFile = { opened.add(it) })
            }
        }
    }

    @Test
    fun realTouchOnBacktickLinkInAgentMessageCardAndMessageSelection() {
        val opened = mutableListOf<String>()
        val msg = ChatMessage("m1", "agent", agentId = "a", content = sampleMd, status = MessageStatus.DONE, timestamp = 1L)
        runTouchTest(after = { view ->
            val pt = findTextCenter(view, "library.ts")
            tap(view, pt)
            settle(view)
            val pt2 = findTextCenter(view, "cwd-tracker.ts")
            tap(view, pt2)
            settle(view)
            assertEquals(listOf(fullPath, rangePath), opened)
        }) {
            MessageSelection(onQuote = {}, onCopyAll = {}) {
                AgentMessageCard(
                    message = msg,
                    agent = agent,
                    compact = false,
                    imageLoader = loader,
                    onOpenFile = { opened.add(it) },
                    onDownloadUrl = { _, _ -> },
                    onLoadDetails = {},
                    onLoadSubagent = {},
                    onCancelSubagent = {},
                    onCopied = {},
                )
            }
        }
    }

    @Test
    fun realTouchOnBacktickLinkInsideDualStageWorkspaceLayout() {
        for (hasStage in listOf(false, true)) {
            val opened = mutableListOf<String>()
            val msg = ChatMessage("m1", "agent", agentId = "a", content = sampleMd, status = MessageStatus.DONE, timestamp = 1L)
            runTouchTest(after = { view ->
                val pt = findTextCenter(view, "library.ts")
                tap(view, pt)
                settle(view)
                val pt2 = findTextCenter(view, "cwd-tracker.ts")
                tap(view, pt2)
                settle(view)
                assertEquals("hasStage=$hasStage", listOf(fullPath, rangePath), opened)
            }) {
                val drawerState = remember { BloomDrawerState() }
                val rotary = rememberRotaryDrawerController()
                DualStageWorkspaceLayout(
                    hasStage = hasStage,
                    standalone = false,
                    stageSide = StageSide.RIGHT,
                    stageMaximized = false,
                    mobileFace = DualStageFace.CHAT,
                    onMobileFaceChange = {},
                    drawerState = drawerState,
                    rotaryController = rotary,
                    gesturesEnabled = true,
                    drawerContent = { _, _ -> Box(Modifier.fillMaxSize()) },
                    chatContent = { _, _ ->
                        Box(Modifier.fillMaxSize().padding(16.dp)) {
                            MessageSelection(onQuote = {}, onCopyAll = {}) {
                                AgentMessageCard(
                                    message = msg,
                                    agent = agent,
                                    compact = false,
                                    imageLoader = loader,
                                    onOpenFile = { opened.add(it) },
                                    onDownloadUrl = { _, _ -> },
                                    onLoadDetails = {},
                                    onLoadSubagent = {},
                                    onCancelSubagent = {},
                                    onCopied = {},
                                )
                            }
                        }
                    },
                    stageContent = { _, _, _ -> Box(Modifier.fillMaxSize()) },
                )
            }
        }
    }

    @Test
    fun linkAnnotationSurvivesLayoutFormulasAndRespondsToRealTouch() {
        val opened = mutableListOf<String>()
        val bitmap = Bitmap.createBitmap(120, 40, Bitmap.Config.ARGB_8888)
        val typeset = Typeset(bitmap, "a+b", listOf(0.3f, 0.65f, 1f))
        val raw = buildAnnotatedString {
            append("Formula ")
            formula("a+b")
            append(" then ")
            withLink(
                LinkAnnotation.Clickable(
                    tag = "file:$rangePath",
                    styles = TextLinkStyles(SpanStyle(color = Color.Blue, textDecoration = TextDecoration.Underline)),
                    linkInteractionListener = { opened.add(rangePath) },
                ),
            ) {
                append(" cwd-tracker.ts ")
            }
            append(" end.")
        }
        val prepared = layoutFormulas(raw, mapOf("\$a+b\$" to typeset), 20f)
        assertTrue(
            "Expected LinkAnnotation to survive layoutFormulas",
            prepared.text.getLinkAnnotations(0, prepared.text.length).any {
                (it.item as? LinkAnnotation.Clickable)?.tag == "file:$rangePath"
            },
        )
        runTouchTest(after = { view ->
            val pt = findTextCenter(view, "cwd-tracker.ts")
            tap(view, pt)
            settle(view)
            assertEquals(listOf(rangePath), opened)
        }) {
            var measured: TextLayoutResult? = null
            MessageSelection(onQuote = {}, onCopyAll = {}) {
                SelectionContainer {
                    Text(
                        prepared.text,
                        onTextLayout = { measured = it },
                        modifier = Modifier.padding(16.dp).formulaInk(prepared, Color.Black) { measured },
                    )
                }
            }
        }
    }

    @Test
    fun handoffBubbleUsesSourceWorkspaceIdWhenKnownAndFallsBackOtherwise() {
        val opened = mutableListOf<Pair<String, String?>>()
        val srcWs = WorkspaceInfo("ws-src", "Source", "proj", "pc", cwd = "D:/yoke")
        val curWs = WorkspaceInfo(
            id = "ws-cur",
            name = "Current",
            project = "proj",
            hostId = "pc",
            cwd = "D:/other",
            messagesLoaded = true,
            agents = listOf(agent),
            messages = listOf(
                ChatMessage(
                    id = "h1",
                    kind = "user",
                    content = "Known [`library.ts`](file:///$fullPath)",
                    from = MessageOrigin(workspaceId = "ws-src", name = "Source", role = "worker", projectId = "proj"),
                    timestamp = 10L,
                ),
                ChatMessage(
                    id = "h2",
                    kind = "user",
                    content = "Missing [`cwd-tracker.ts`](file:///$rangePath)",
                    from = MessageOrigin(workspaceId = "ws-deleted", name = "Old", role = "worker"),
                    timestamp = 20L,
                ),
            ),
        )
        val state = CenterUiState(
            connected = true,
            initialized = true,
            hosts = listOf(HostInfo("pc", "PC", "remote", true)),
            workspaces = listOf(srcWs, curWs),
        )
        runTouchTest(after = { view ->
            tap(view, findTextCenter(view, "library.ts"))
            settle(view)
            tap(view, findTextCenter(view, "cwd-tracker.ts"))
            settle(view)
            assertEquals(
                listOf("ws-src" to fullPath, "ws-cur" to rangePath),
                opened,
            )
        }) {
            val scope = androidx.compose.runtime.rememberCoroutineScope()
            ChatScreen(
                state = state,
                workspace = curWs,
                prefs = AppearancePrefs(),
                imageLoader = loader,
                draftText = "",
                onDraftChange = {},
                onDraftSubmitted = {},
                onOpenDrawer = {},
                onOpenBoard = {},
                onOpenFiles = { wsId, path, _ -> opened.add(wsId to path) },
                onNewChat = {},
                onNewProject = {},
                onLoadOlder = { _, _ -> },
                onRefreshMessages = {},
                onLoadMessageDetails = { _, _ -> },
                onLoadSubagentEvents = { _, _, _ -> },
                onCancelSubagent = { _, _, _ -> },
                outbox = androidx.compose.runtime.remember { ChatOutbox(scope) { _, _ -> true } },
                onForwardMessage = { _, _, _ -> },
                onAddAgent = { _, _, _, _, _, _ -> },
                onRemoveAgent = { _, _ -> },
                onClearContext = { _, _ -> },
                onGrantSearch = { _, _, _ -> },
                onCancelSearch = {},
                onRetrySearch = {},
                onOpenShared = { _, _ -> },
                onExtractImages = { _, _, _ -> },
                onAgentCommand = { _, _, _ -> },
                onRefreshModels = {},
                onCancelWakeup = { _, _ -> },
                onInterrupt = { _, _ -> },
                onAbort = { _, _ -> },
                onCancelQueued = { _, _ -> },
                onToggleArchive = {},
                onDownloadUrl = { _, _ -> },
            )
        }
    }

    @Test
    fun bloomCodeViewScrollsToTargetLineAndRespondsToJumpNonce() {
        val content = (1..120).joinToString("\n") { "val item$it = $it" }
        val targetLine = mutableIntStateOf(95)
        val jumpNonce = mutableIntStateOf(0)
        runTouchTest(after = { view ->
            assertTrue("Expected line 95 visible", hasTextNode(view, "val item95 = 95"))
            targetLine.intValue = 12
            jumpNonce.intValue = 1
            settle(view)
            assertTrue("Expected line 12 visible after jumpNonce update", hasTextNode(view, "val item12 = 12"))
        }) {
            BloomCodeView(
                content = content,
                extension = "kt",
                isDark = false,
                filePath = "Sample.kt",
                onQuoteLines = null,
                targetLine = targetLine.intValue,
                targetEndLine = targetLine.intValue + 2,
                jumpNonce = jumpNonce.intValue,
            )
        }
    }

    private fun hasTextNode(view: View, needle: String): Boolean {
        val root = (view as ComposeView).getChildAt(0)
        val owner = root.javaClass.getMethod("getSemanticsOwner").invoke(root) as SemanticsOwner
        var found = false
        fun walk(n: SemanticsNode) {
            if (found) return
            if (n.config.getOrNull(SemanticsProperties.Text)?.any { needle in it.text } == true) {
                found = true
                return
            }
            n.children.forEach(::walk)
        }
        walk(owner.unmergedRootSemanticsNode)
        return found
    }

    private fun findTextCenter(view: View, needle: String): Offset {
        val root = (view as ComposeView).getChildAt(0)
        val owner = root.javaClass.getMethod("getSemanticsOwner").invoke(root) as SemanticsOwner
        val nodes = mutableListOf<SemanticsNode>()
        fun walk(n: SemanticsNode) {
            nodes.add(n)
            n.children.forEach(::walk)
        }
        walk(owner.unmergedRootSemanticsNode)
        val match = nodes.firstOrNull { node ->
            node.config.getOrNull(SemanticsProperties.Text)?.any { needle in it.text } == true
        }
        assertNotNull("Expected semantics node containing '$needle'", match)
        val text = match!!.config.getOrNull(SemanticsProperties.Text)!!.first { needle in it.text }
        val idx = text.text.indexOf(needle)
        val results = mutableListOf<TextLayoutResult>()
        val getLayout = match.config.getOrNull(SemanticsActions.GetTextLayoutResult)?.action
        assertNotNull("Expected GetTextLayoutResult on node for '$needle'", getLayout)
        assertTrue(getLayout!!.invoke(results))
        val layout = results.single()
        val charBox = layout.getBoundingBox(idx + (needle.length / 2))
        val topLeft = match.boundsInRoot.topLeft
        return Offset(topLeft.x + charBox.center.x, topLeft.y + charBox.center.y)
    }

    private fun tap(view: View, point: Offset) {
        val downTime = SystemClock.uptimeMillis()
        val down = MotionEvent.obtain(downTime, downTime, MotionEvent.ACTION_DOWN, point.x, point.y, 0)
        view.dispatchTouchEvent(down)
        down.recycle()
        shadowOf(Looper.getMainLooper()).idleFor(40, TimeUnit.MILLISECONDS)
        val up = MotionEvent.obtain(downTime, downTime + 40, MotionEvent.ACTION_UP, point.x, point.y, 0)
        view.dispatchTouchEvent(up)
        up.recycle()
    }

    private fun settle(view: View, frames: Int = 18) {
        val looper = shadowOf(Looper.getMainLooper())
        repeat(frames) {
            androidx.compose.runtime.snapshots.Snapshot.sendApplyNotifications()
            looper.idleFor(16, TimeUnit.MILLISECONDS)
            (view as? ComposeView)?.getChildAt(0)?.forceLayout()
            view.requestLayout()
            view.measure(
                View.MeasureSpec.makeMeasureSpec(720, View.MeasureSpec.EXACTLY),
                View.MeasureSpec.makeMeasureSpec(1600, View.MeasureSpec.EXACTLY),
            )
            view.layout(0, 0, 720, 1600)
        }
    }

    private fun runTouchTest(after: (View) -> Unit, content: @Composable () -> Unit) {
        val controller = Robolectric.buildActivity(ComponentActivity::class.java).setup()
        val main = android.os.Handler(Looper.getMainLooper()).asCoroutineDispatcher()
        val clock = object : androidx.compose.runtime.MonotonicFrameClock {
            override suspend fun <R> withFrameNanos(onFrame: (Long) -> R): R {
                delay(16)
                return onFrame(SystemClock.uptimeMillis() * 1_000_000L)
            }
        }
        val scope = CoroutineScope(SupervisorJob() + main + clock)
        val recomposer = Recomposer(scope.coroutineContext)
        scope.launch { recomposer.runRecomposeAndApplyChanges() }
        try {
            val activity = controller.get()
            val compose = ComposeView(activity)
            compose.setParentCompositionContext(recomposer)
            activity.setContentView(compose)
            compose.setContent { BloomExpressiveTheme(AppearancePrefs(tone = BloomTone.JADE), false, content) }
            shadowOf(Looper.getMainLooper()).idleFor(400, TimeUnit.MILLISECONDS)
            compose.measure(
                View.MeasureSpec.makeMeasureSpec(720, View.MeasureSpec.EXACTLY),
                View.MeasureSpec.makeMeasureSpec(1600, View.MeasureSpec.EXACTLY),
            )
            compose.layout(0, 0, 720, 1600)
            settle(compose)
            after(compose)
        } finally {
            recomposer.cancel()
            scope.cancel()
            controller.pause().stop().destroy()
        }
    }
}
