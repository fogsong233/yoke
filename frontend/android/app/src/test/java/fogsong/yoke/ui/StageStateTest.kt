package fogsong.yoke.ui

import fogsong.yoke.data.model.GitChangedFile
import fogsong.yoke.data.model.WorkspaceInfo
import fogsong.yoke.data.model.WorkspaceView
import fogsong.yoke.ui.screens.stage.DualStageFace
import fogsong.yoke.ui.screens.stage.InMemoryStageSideStore
import fogsong.yoke.ui.screens.stage.SharedPrefsStageSideStore
import fogsong.yoke.ui.screens.stage.StageSide
import fogsong.yoke.ui.screens.stage.StageStateController
import fogsong.yoke.ui.screens.stage.StageStore
import fogsong.yoke.ui.screens.stage.StageTab
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], manifest = Config.NONE)
class StageStateTest {
    @Test
    fun pinnedScreensSurviveWithoutAChatAndPrivateTabsStayWithTheirOwner() {
        val app = RuntimeEnvironment.getApplication()
        val storage = StageStore(app, "https://layout.test")
        val controller = StageStateController()
        val screen = StageTab.Screen("workstation", "display-1", "Linux")
        val other = StageTab.Screen("workstation", "browser-1", "Review")
        val file = StageTab.File("w1", "Repo", "README.md")
        controller.openTab(null, screen)
        controller.togglePin(null, screen.key)
        controller.openTab("w1", file)
        controller.openTab("w1", other)
        controller.togglePin("w1", other.key)
        storage.save(controller.snapshot.value)

        val restored = StageStateController(initial = storage.load())
        assertEquals(listOf(screen.key, other.key), restored.stateFor("w2").tabs.map { it.key })
        assertEquals(other.key, restored.stateFor("w1").activeKey)
        assertEquals(file, restored.stateFor("w1").tabs.last())
        restored.closeTab("w2", screen.key)
        assertEquals(other.key, restored.stateFor(null).activeTab?.key)
        restored.togglePin(null, other.key)
        assertFalse(restored.stateFor("w2").hasTabs)
        assertEquals(file, restored.stateFor("w1").activeTab)
        assertTrue(StageStore(app, "https://second.test").load().pins.isEmpty())
    }

    @Test
    fun perWorkspaceIsolationAndDuplicateActivation() {
        val controller = StageStateController(InMemoryStageSideStore())
        val f1 = StageTab.File("w1", "Repo", "src/Main.kt")
        val f2 = StageTab.File("w1", "Repo", "src/Utils.kt")
        val w2File = StageTab.File("w2", "Other", "README.md")

        controller.openTab("w1", f1)
        controller.openTab("w1", f2)
        controller.openTab("w2", w2File)

        val s1 = controller.stateFor("w1")
        val s2 = controller.stateFor("w2")
        assertEquals(2, s1.tabs.size)
        assertEquals(f2.key, s1.activeKey)
        assertEquals(1, s2.tabs.size)
        assertEquals(w2File.key, s2.activeKey)

        // Re-opening an existing tab activates it without creating a duplicate.
        controller.openTab("w1", f1)
        val afterDup = controller.stateFor("w1")
        assertEquals(2, afterDup.tabs.size)
        assertEquals(f1.key, afterDup.activeKey)
    }

    @Test
    fun pinProtectsTabsDuringBulkCloseOperations() {
        val controller = StageStateController(InMemoryStageSideStore())
        val t1 = StageTab.File("w1", "Repo", "a.kt")
        val t2 = StageTab.File("w1", "Repo", "b.kt")
        val t3 = StageTab.Diff("w1", GitChangedFile("c.kt", "modified"), "HEAD")
        val t4 = StageTab.Board("p1", "Board")

        listOf(t1, t2, t3, t4).forEach { controller.openTab("w1", it) }

        // Pin t2 -> moves into pinned front group [t2, t1, t3, t4]
        controller.togglePin("w1", t2.key)
        assertEquals(listOf(t2.key, t1.key, t3.key, t4.key), controller.stateFor("w1").tabs.map { it.key })
        assertTrue(controller.stateFor("w1").tabs.first().pinned)

        // Close to left of t3 removes unpinned t1, but keeps pinned t2!
        controller.closeToLeft("w1", t3.key)
        assertEquals(listOf(t2.key, t3.key, t4.key), controller.stateFor("w1").tabs.map { it.key })

        // Close to right of t3 removes t4.
        controller.closeToRight("w1", t3.key)
        assertEquals(listOf(t2.key, t3.key), controller.stateFor("w1").tabs.map { it.key })

        // Add t1 back, then closeOthers keeping t1 -> retains pinned t2 and target t1, closes t3.
        controller.openTab("w1", t1)
        controller.closeOthers("w1", t1.key)
        assertEquals(listOf(t2.key, t1.key), controller.stateFor("w1").tabs.map { it.key })

        // Close all retains pinned t2 and clears unpinned t1.
        controller.closeAll("w1")
        assertEquals(listOf(t2.key), controller.stateFor("w1").tabs.map { it.key })

        // Unpin and close all empties stage and resets maximized & mobileFace.
        controller.toggleMaximized("w1")
        assertTrue(controller.stateFor("w1").maximized)
        controller.togglePin("w1", t2.key)
        controller.closeAll("w1")
        val empty = controller.stateFor("w1")
        assertTrue(empty.tabs.isEmpty())
        assertNull(empty.activeKey)
        assertFalse(empty.maximized)
        assertEquals(DualStageFace.CHAT, empty.mobileFace)
    }

    @Test
    fun stageSidePersistsPerConversationAndUpdatesGlobalDefault() {
        val context = RuntimeEnvironment.getApplication()
        val store = SharedPrefsStageSideStore.create(context)
        val controller = StageStateController(store)

        assertEquals(StageSide.RIGHT, controller.sideFor("ws-a"))
        assertEquals(DualStageFace.CHAT, controller.stateFor("ws-a").leftFace)
        assertEquals(DualStageFace.STAGE, controller.stateFor("ws-a").rightFace)

        // Swap ws-a -> LEFT, global default also follows LEFT for brand-new sessions.
        assertEquals(StageSide.LEFT, controller.toggleSide("ws-a"))
        assertEquals(StageSide.LEFT, controller.stateFor("ws-a").stageSide)
        assertEquals(DualStageFace.STAGE, controller.stateFor("ws-a").leftFace)
        assertEquals(DualStageFace.CHAT, controller.stateFor("ws-a").rightFace)

        // Explicitly pin ws-b back to RIGHT; ws-a must still remember LEFT across fresh controller reload!
        controller.setSide("ws-b", StageSide.RIGHT)
        val reloaded = StageStateController(SharedPrefsStageSideStore.create(context))
        assertEquals(StageSide.LEFT, reloaded.sideFor("ws-a"))
        assertEquals(StageSide.RIGHT, reloaded.sideFor("ws-b"))
        assertEquals(StageSide.RIGHT, reloaded.sideFor("ws-brand-new"))
    }

    @Test
    fun pluginViewSyncSupportsLauncherSplitFullscreenAndStandalone() {
        val controller = StageStateController(InMemoryStageSideStore())
        val launcherWs = WorkspaceInfo(
            id = "w-launch",
            name = "Launcher",
            project = "p",
            hostId = "h",
            view = WorkspaceView(viewId = "chart", mode = "launcher"),
        )
        controller.syncPluginView(launcherWs, "Chart View")
        val sLaunch = controller.stateFor("w-launch")
        assertEquals(1, sLaunch.tabs.size)
        assertTrue(sLaunch.activeTab is StageTab.PluginView)
        assertEquals(DualStageFace.CHAT, sLaunch.mobileFace)

        val standaloneWs = WorkspaceInfo(
            id = "w-solo",
            name = "Solo",
            project = "p",
            hostId = "h",
            view = WorkspaceView(viewId = "board", mode = "standalone"),
        )
        controller.syncPluginView(standaloneWs, "Solo View")
        val sSolo = controller.stateFor("w-solo")
        assertEquals(1, sSolo.tabs.size)
        assertEquals(DualStageFace.STAGE, sSolo.mobileFace)

        // Empty stage cannot focus STAGE face on mobile.
        controller.setMobileFace("w-empty", DualStageFace.STAGE)
        assertEquals(DualStageFace.CHAT, controller.stateFor("w-empty").mobileFace)
    }

    @Test
    fun fileTabsNormalizeLineTargetsAndBumpJumpNonceOnReuse() {
        val controller = StageStateController(InMemoryStageSideStore())
        val first = StageTab.File("w1", "Repo", "src/Main.kt#L10-L20")
        assertEquals("file:false:false:w1:src/Main.kt", first.key)
        assertEquals("Main.kt", first.title)

        controller.openTab("w1", first)
        val opened = controller.stateFor("w1").activeTab as StageTab.File
        assertEquals("src/Main.kt", opened.path)
        assertEquals(10, opened.line)
        assertEquals(20, opened.endLine)
        assertEquals(0, opened.jumpNonce)

        controller.togglePin("w1", opened.key)
        controller.openTab("w1", StageTab.File("w1", "Repo", "src/Main.kt", line = 50))
        val afterJump = controller.stateFor("w1")
        assertEquals(1, afterJump.tabs.size)
        val jumped = afterJump.activeTab as StageTab.File
        assertTrue(jumped.pinned)
        assertEquals(50, jumped.line)
        assertNull(jumped.endLine)
        assertEquals(1, jumped.jumpNonce)

        // Re-clicking the exact same line still bumps jumpNonce so scrolled views re-jump.
        controller.openTab("w1", StageTab.File("w1", "Repo", "src/Main.kt:50"))
        val jumpedAgain = controller.stateFor("w1").activeTab as StageTab.File
        assertEquals(50, jumpedAgain.line)
        assertEquals(2, jumpedAgain.jumpNonce)
    }
}
