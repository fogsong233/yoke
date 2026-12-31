package fogsong.yoke.ui

import fogsong.yoke.core.json

import fogsong.yoke.data.model.*
import fogsong.yoke.ui.components.FileIconTable
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.io.File

class WorkspaceCreationTest {
    @Test fun connectedProjectFoldersKeepThePathAndDeviceTogether() {
        val project = ProjectInfo.parse(JSONObject(
            """{"id":"p","name":"Review","hostId":"desktop","root":"/src","folders":[
                {"hostId":"phone","path":"/src"},{"hostId":"desktop","path":"/docs"}]}"""
        ))!!
        assertEquals(listOf(ProjectFolder("desktop", "/src"), ProjectFolder("phone", "/src"),
            ProjectFolder("desktop", "/docs")), project.allFolders)
        assertTrue(ProjectInfo.parse(JSONObject("""{"id":"p","root":""}"""))!!.allFolders.isEmpty())
    }
    private val folder = ProjectInfo("p", "wintest", "D:\\wintest", "h", "lead")
    private val task = folder.copy(id = "t", taskProject = true)
    private val lead = WorkspaceInfo("lead", "Lead", "wintest", "h", task = true)
    private val host = HostInfo("h", "PC", "remote", true, taskChat = true)

    @Test fun autoOpenRequiresMatchingHostKindNameAndProject() {
        val target = fogsong.yoke.ui.screens.main.CreationTarget("weather", "h", true)
        val created = lead.copy(id = "new", name = "weather")
        assertTrue(target.matches(created))
        assertFalse(target.matches(created.copy(hostId = "another")))
        assertFalse(target.matches(created.copy(name = "another")))
        assertFalse(target.matches(created.copy(task = false)))
        assertFalse(target.matches(created.copy(archivedAt = 1)))
        val worker = created.copy(projectLink = ProjectLink("t", "worker"))
        assertFalse(target.matches(worker))
        assertTrue(target.copy(project = "t").matches(worker))
        val folderTarget = fogsong.yoke.ui.screens.main.CreationTarget("sub", "h", false, "p")
        val folderWorker = lead.copy(id = "fw", name = "sub", task = false, projectLink = ProjectLink("p", "worker"))
        assertTrue(folderTarget.matches(folderWorker))
        assertFalse(folderTarget.matches(folderWorker.copy(projectLink = ProjectLink("other", "worker"))))
    }

    @Test fun projectGroupsKeepTaskProjectsAndOnlyFoldersUseWorkspaceCreation() {
        val state = CenterUiState(projects = listOf(folder, task, task.copy(id = "old", archivedAt = 1L)))
        assertEquals(listOf("p", "t"), state.drawerProjects(false).map { it.id })
        assertEquals("old", state.drawerProjects(true).single().id)
        assertEquals(FolderStart("D:\\wintest", "h", "p", "wintest"), folder.workerFolder(emptyList()))
        assertEquals("h", folder.copy(hostId = null).workerFolder(listOf(lead))?.hostId)
        assertNull(task.workerFolder(listOf(lead)))
        assertTrue(state.copy(hosts = listOf(host)).taskHosts("p").isEmpty())
        val other = host.copy(id = "other")
        val wsState = state.copy(hosts = listOf(host, other), workspaces = listOf(lead))
        assertEquals(listOf(host, other), wsState.workspaceHosts("p"))
        assertEquals(listOf(host, other), wsState.copy(workspaces = listOf(lead.copy(portable = true))).workspaceHosts("p"))
        assertEquals(
            listOf(host, other),
            wsState.copy(workspaces = listOf(lead, lead.copy(id = "foreign", hostId = "other", portable = true))).workspaceHosts("p"),
        )
        assertEquals("D:\\", parentFolder("D:\\wintest\\"))
        assertEquals("~/", parentFolder("~/app"))
        assertEquals("/", parentFolder("/"))
    }

    @Test fun workersUseTheOnlineExecutorCapabilitiesInBothKindsOfProject() {
        val other = host.copy(id = "other")
        val state = CenterUiState(
            hosts = listOf(host, other, host.copy(id = "offline", connected = false), host.copy(id = "old", taskChat = false)),
            projects = listOf(task), workspaces = listOf(lead)
        )
        assertEquals(listOf(host, other), state.taskHosts(null))
        assertEquals(listOf(host, other), state.taskHosts("t"))
        val portable = state.copy(projects = listOf(task.copy(libraryHostId = "h")), workspaces = listOf(lead.copy(portable = true)))
        assertEquals(listOf(host, other), portable.taskHosts("t"))
        assertTrue(portable.copy(hosts = listOf(host.copy(connected = false), other)).taskHosts("t").isEmpty())
        assertEquals(listOf(host, other), state.copy(workspaces = listOf(lead,
            lead.copy(id = "foreign", hostId = "other", portable = true))).taskHosts("t"))
        assertTrue(state.copy(workspaces = listOf(lead.copy(archivedAt = 1))).taskHosts("t").isEmpty())
        val models = listOf("claude", "codex", "qoder").map { ModelOption(it, it, it) }
        assertEquals(models, host.taskModels(models))
        assertEquals("codex", host.copy(codexOnly = true).taskModels(models).single().id)
        assertEquals(models.takeLast(1), host.copy(models = models.takeLast(1)).taskModels(models))
        assertTrue(host.copy(modelsAdvertised = true).taskModels(models).isEmpty())
    }

    @Test fun fileIconsUseNameThenLongestSuffixAndDevicePaths() {
        val json = JSONObject(File("../../webview/src/panels/vscode-icons.json").readText())
        val icons = FileIconTable(json)
        for ((kind, dir) in listOf("names" to false, "folders" to true, "exts" to false)) {
            val entries = json.getJSONObject(kind)
            for (name in entries.keys()) {
                val path = (if (kind == "exts") "example." else "") + name
                assertEquals(path, entries.getInt(name), icons.index("C:\\repo\\$path", dir))
            }
        }
        assertEquals(json.getInt("file"), icons.index("no-extension-unknown", false))
        assertEquals(json.getInt("folder"), icons.index("unknown-folder/", true))
    }

    @Test fun taskSearchRejectsStaleResponsesAndKeepsCompletedRuns() {
        val host = HostInfo.parse(JSONObject("""{"id":"pc","connected":true,"shares":[{"id":"s","version":"v","label":"Docs"}]}"""))!!
        val target = SearchTarget(host.id, host.shares.single())
        val search = TaskSearch("w", "a", 7L, listOf(target))
        val frame = search.command("task_search_status").put("state", "ready")
        assertEquals(search, search.update(frame.put("requestId", 6)))
        val ready = search.update(frame.put("requestId", 7))!!
        assertEquals("ready", ready.state)
        val runs = org.json.JSONArray("""[{"device":"pc","status":"done","result":{"files":[{"path":"doc.pdf","size":10,"revision":"rev"}]}}]""")
        val done = ready.update(frame.put("state", "done").put("runs", runs))!!
        assertEquals("doc.pdf", done.runs.single().files.single().path)
        assertEquals(done, done.update(frame.put("state", "closed")))
        assertNull(ready.update(frame))
        val sending = done.copy(destination = "b", pdf = "sending")
        val pdf = search.command("task_pdf_status").put("state", "done")
        assertEquals(sending, sending.update(pdf.put("destination", "c")))
        assertEquals("done", sending.update(pdf.put("destination", "b"))?.pdf)
    }

    @Test fun compactMessagesFollowTurnBoundariesEvenAcrossLongDelays() {
        val msg = ChatMessage("id", "agent", "a", turnId = "one")
        assertTrue(msg.continuesTurn(msg.copy(timestamp = 600000L)))
        assertFalse(msg.continuesTurn(msg.copy(turnId = "two")))
        assertFalse(msg.continuesTurn(msg.copy(kind = "user")))
        assertFalse(msg.copy(turnId = null).continuesTurn(msg.copy(turnId = null)))
    }
}
