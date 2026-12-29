package fogsong.yoke.logic

import fogsong.yoke.data.model.CenterUiState
import fogsong.yoke.data.model.HostInfo
import fogsong.yoke.data.model.ProjectInfo
import fogsong.yoke.data.model.ProjectLink
import fogsong.yoke.data.model.WorkspaceInfo
import fogsong.yoke.logic.markdown.ParsedFileRef
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class FileTargetResolverTest {
    private val winHostOnline = HostInfo("win", "Win PC", "remote", connected = true)
    private val winHostOffline = HostInfo("win-old", "Win Old", "remote", connected = false)
    private val linuxHostOnline = HostInfo("linux", "Linux Box", "remote", connected = true)

    private val mainWs = WorkspaceInfo(
        id = "ws-main",
        name = "agent-team",
        project = "agent-team",
        hostId = "win",
        cwd = "D:/agent-team",
        projectLink = ProjectLink("proj-a", "lead"),
    )
    private val worktreeWs = WorkspaceInfo(
        id = "ws-wt",
        name = "android-wt",
        project = "agent-team",
        hostId = "win",
        cwd = "D:/agent-team/worktrees/android",
        projectLink = ProjectLink("proj-a", "worker"),
    )
    private val offlineWs = WorkspaceInfo(
        id = "ws-offline",
        name = "offline-repo",
        project = "agent-team",
        hostId = "win-old",
        cwd = "D:/agent-team/sub",
        projectLink = ProjectLink("proj-a", "worker"),
    )
    private val taskWs = WorkspaceInfo(
        id = "ws-task",
        name = "Quick chat",
        project = "",
        hostId = "win",
        cwd = "",
        task = true,
        projectLink = ProjectLink("proj-a", "worker"),
    )
    private val linuxWs = WorkspaceInfo(
        id = "ws-linux",
        name = "linux-app",
        project = "linux-app",
        hostId = "linux",
        cwd = "/srv/linux-app",
    )
    private val projA = ProjectInfo(
        id = "proj-a",
        name = "Agent Team",
        root = "D:/agent-team",
        hostId = "win",
        leadWorkspaceId = "ws-main",
    )
    private val projOnly = ProjectInfo(
        id = "proj-only",
        name = "Docs Project",
        root = "D:/docs-only",
        hostId = "win",
    )

    private val state = CenterUiState(
        connected = true,
        hosts = listOf(winHostOnline, winHostOffline, linuxHostOnline),
        workspaces = listOf(mainWs, worktreeWs, offlineWs, taskWs, linuxWs),
        projects = listOf(projA, projOnly),
    )

    @Test
    fun outsideTheCheckoutPreferAnOnlineHostToAnOfflineSource() {
        val result = FileTargetResolver.resolve("C:/tmp/report.txt", "ws-offline", state)
        assertEquals("ws-wt", (result as ResolvedFileTarget.Open).rootId)
    }

    @Test
    fun absolutePathResolvesDeepestConnectedWorkspaceAcrossWorktreesAndHosts() {
        val mainTarget = FileTargetResolver.resolve(
            "d:\\agent-team\\server\\local\\library\\library.ts#L10-L20",
            sourceWorkspaceId = "ws-wt",
            state = state,
        )
        assertEquals(
            ResolvedFileTarget.Open(
                rootId = "ws-main",
                rootName = "agent-team",
                path = "D:/agent-team/server/local/library/library.ts",
                isProject = false,
                line = 10,
                endLine = 20,
            ),
            mainTarget,
        )

        // Worktree prefix is deeper than main repo -> picks worktree.
        val wtTarget = FileTargetResolver.resolve(
            "D:/agent-team/worktrees/android/app/Main.kt:42",
            sourceWorkspaceId = "ws-main",
            state = state,
        )
        assertEquals(
            ResolvedFileTarget.Open("ws-wt", "android-wt", "D:/agent-team/worktrees/android/app/Main.kt", false, 42, null),
            wtTarget,
        )

        // Offline deeper workspace loses to connected parent workspace.
        val offlineSkip = FileTargetResolver.resolve(
            "D:/agent-team/sub/file.ts",
            sourceWorkspaceId = "ws-task",
            state = state,
        )
        assertEquals(
            ResolvedFileTarget.Open("ws-main", "agent-team", "D:/agent-team/sub/file.ts", false, null, null),
            offlineSkip,
        )

        // Cross-OS link from Windows chat resolves to Linux workspace.
        val crossHost = FileTargetResolver.resolve(
            "/srv/linux-app/README.md",
            sourceWorkspaceId = "ws-main",
            state = state,
        )
        assertEquals(
            ResolvedFileTarget.Open("ws-linux", "linux-app", "/srv/linux-app/README.md", false, null, null),
            crossHost,
        )
    }

    @Test
    fun prefixBoundaryPreventsSiblingDirectoryFalseMatch() {
        assertFalse(FileTargetResolver.isPathInside("D:/agent-team-workbench/tmp/note.md", "D:/agent-team"))
        assertFalse(FileTargetResolver.isPathInside("/srv/linux-app-2/a.md", "/srv/linux-app"))
        assertTrue(FileTargetResolver.isPathInside("d:\\agent-team\\server\\a.ts", "D:/agent-team"))

        val isolatedProj = ProjectInfo("proj-other", "Other", "D:/other", "win")
        val isolatedWs = WorkspaceInfo("ws-other", "other", "other", "win", cwd = "D:/other")
        val res = FileTargetResolver.resolve(
            "D:/agent-team-workbench/tmp/note.md",
            sourceWorkspaceId = "ws-other",
            state = state.copy(workspaces = state.workspaces + isolatedWs, projects = state.projects + isolatedProj),
        )
        // Must not falsely match ws-main via "D:/agent-team" prefix; stays on source OS-matching workspace.
        assertEquals(
            ResolvedFileTarget.Open("ws-other", "other", "D:/agent-team-workbench/tmp/note.md", false, null, null),
            res,
        )
    }

    @Test
    fun projectRootFallbackAndOsMismatchUnavailable() {
        val projHit = FileTargetResolver.resolve(
            "D:/docs-only/guide.md#L5",
            sourceWorkspaceId = "ws-task",
            state = state,
        )
        assertEquals(
            ResolvedFileTarget.Open("proj-only", "Docs Project", "D:/docs-only/guide.md", true, 5, null),
            projHit,
        )

        // /tmp/report.md matches Linux host OS style even from a Windows source workspace.
        val posixTmp = FileTargetResolver.resolve(
            "/tmp/report.md",
            sourceWorkspaceId = "ws-main",
            state = state,
        )
        assertEquals(
            ResolvedFileTarget.Open("ws-linux", "linux-app", "/tmp/report.md", false, null, null),
            posixTmp,
        )

        // Windows-only path when only Linux hosts exist returns Unavailable.
        val linuxOnlyState = CenterUiState(
            connected = true,
            hosts = listOf(linuxHostOnline),
            workspaces = listOf(linuxWs),
        )
        val unavailable = FileTargetResolver.resolve(
            "C:/Users/Alice/notes.md",
            sourceWorkspaceId = "ws-linux",
            state = linuxOnlyState,
        )
        assertTrue(unavailable is ResolvedFileTarget.Unavailable)
    }

    @Test
    fun relativePathsHandleWorkspaceTaskAndProjectNotes() {
        val relWs = FileTargetResolver.resolve("src/Main.kt:8", sourceWorkspaceId = "ws-main", state = state)
        assertEquals(
            ResolvedFileTarget.Open("ws-main", "agent-team", "src/Main.kt", false, 8, null),
            relWs,
        )

        val relTaskWithProj = FileTargetResolver.resolve("notes/plan.md", sourceWorkspaceId = "ws-task", state = state)
        assertEquals(
            ResolvedFileTarget.Open("proj-a", "Agent Team", "notes/plan.md", true, null, null),
            relTaskWithProj,
        )

        val orphanTask = taskWs.copy(id = "ws-orphan", projectLink = null)
        val orphanState = state.copy(workspaces = state.workspaces + orphanTask)
        val unavailable = FileTargetResolver.resolve("src/Main.kt", sourceWorkspaceId = "ws-orphan", state = orphanState)
        assertTrue(unavailable is ResolvedFileTarget.Unavailable)
    }

    @Test
    fun resolveRelativeLinkHandlesDotSegmentsProjectNotesAndAbsoluteLinks() {
        assertEquals(
            ParsedFileRef("docs/other.md", 12, 18),
            FileTargetResolver.resolveRelativeLink("docs/intro.md", "./other.md#L12-L18"),
        )
        assertEquals(
            ParsedFileRef("server/index.ts", null, null),
            FileTargetResolver.resolveRelativeLink("docs/sub/intro.md", "../../server/index.ts"),
        )
        assertEquals(
            ParsedFileRef("D:/repo/bar.ts", 3, null),
            FileTargetResolver.resolveRelativeLink("D:/repo/docs/intro.md", "../bar.ts:3"),
        )
        assertEquals(
            ParsedFileRef("notes/design.md", null, null),
            FileTargetResolver.resolveRelativeLink("docs/intro.md", "notes/design.md", isProject = true),
        )
        assertEquals(
            ParsedFileRef("D:/other/lib.ts", 9, null),
            FileTargetResolver.resolveRelativeLink("docs/intro.md", "D:/other/lib.ts#L9"),
        )
        assertEquals(
            ParsedFileRef("escape.md", null, null),
            FileTargetResolver.resolveRelativeLink("docs/intro.md", "../../../escape.md", shared = true),
        )
    }
}
