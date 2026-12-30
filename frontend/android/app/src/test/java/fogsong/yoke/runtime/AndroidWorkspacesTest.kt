package fogsong.yoke.runtime

import fogsong.yoke.core.DocumentScope
import fogsong.yoke.core.ScopedDocuments
import fogsong.yoke.core.json
import fogsong.yoke.core.jsonArray

import java.io.File
import java.io.RandomAccessFile
import java.nio.file.Files
import java.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class AndroidWorkspacesTest {
    @get:Rule val temp = TemporaryFolder()
    private lateinit var files: File
    private lateinit var storage: File
    private lateinit var node: AndroidWorkspaces
    private var granted = false
    private var selected = CodexSelection()
    private var models = emptyList<CodexModel>()

    @Before fun setup() {
        files = temp.newFolder("files").toPath().toRealPath().toFile()
        storage = temp.newFolder("shared").toPath().toRealPath().toFile()
        node = AndroidWorkspaces(
            files, { storage }, { granted }, { selected },
            { change -> change(selected).also { selected = it } },
            { CodexCatalog(null, models) },
        )
    }

    private fun resolve(path: String, root: File? = null, create: Boolean = false) =
        node.call("resolve", json("cwd" to path, "root" to root?.absolutePath, "createIfMissing" to create)) as JSONObject

    private fun dirs(prefix: String) = (node.call("dirs", json("cwd" to prefix)) as JSONArray).let { results ->
        (0 until results.length()).map { results.getString(it) }
    }

    private fun file(cwd: File, path: String, raw: Boolean = false, project: Boolean = false) =
        node.call("file", json("op" to if (raw) "/api/file/raw" else "/api/file", "project" to project,
            "cwd" to cwd.absolutePath, "query" to json("path" to path))) as JSONObject

    @Test fun defaultsAndCompletionUseOnlyTheCurrentStorageGrant() {
        val privateRoot = File(files, "workspaces")
        assertEquals(privateRoot.absolutePath, resolve("").getString("cwd"))
        assertTrue(privateRoot.isDirectory)
        assertEquals(privateRoot, node.cwd("~/"))
        val privateProject = File(privateRoot, "My app").apply { mkdir() }
        val docs = File(storage, "Documents").apply { mkdir() }
        File(docs, "Deep").mkdir()
        File(storage, ".hidden").mkdir()
        File(storage, "Doc.txt").writeText("secret")
        assertEquals(listOf(privateProject.absolutePath + File.separator), dirs("~/"))
        assertTrue(dirs(storage.absolutePath + File.separator).isEmpty())
        assertThrows(IllegalArgumentException::class.java) { node.cwd(docs.absolutePath) }
        granted = true
        assertEquals(storage, node.cwd("~"))
        assertEquals(listOf(docs.absolutePath + File.separator), dirs(""))
        assertEquals(dirs(""), dirs("~/Doc"))
        assertEquals(listOf(File(storage, ".hidden").absolutePath + File.separator), dirs("~/.hi"))
        assertEquals(listOf(File(docs, "Deep").absolutePath + File.separator), dirs(docs.absolutePath + File.separator))
        assertEquals(privateProject, node.cwd(privateProject.absolutePath))
        repeat(55) { File(storage, "match-$it").mkdir() }
        assertEquals(50, dirs("match-").size)
        granted = false
        assertThrows(IllegalArgumentException::class.java) { file(docs, ".") }
        assertTrue(dirs("../").isEmpty())
    }

    @Test fun resolveCreatesOnlyAnExplicitProjectLeafAndCannotClimbOutOfItsParent() {
        granted = true
        val projects = File(storage, "Projects").apply { mkdir() }
        val child = File(projects, "Example")
        assertThrows(IllegalArgumentException::class.java) { resolve("Example", projects) }
        assertFalse(child.exists())
        val created = resolve("Example/", projects, create = true)
        assertTrue(child.isDirectory)
        assertTrue(created.isNull("root"))
        assertEquals(child.absolutePath, created.getString("cwd"))
        assertEquals(child.absolutePath, resolve("~/Projects/Example", create = true).getString("cwd"))
        assertEquals(child.absolutePath, resolve("./Example", projects).getString("cwd"))
        File(projects, "taken").writeText("keep")
        for (path in listOf(
            "../outside", "missing/child", "a//b", "taken", "bad\n", "escape\\x", "%2e%2e/x",
            File(storage, "sibling").absolutePath, File(files, "codex").absolutePath,
        )) {
            assertThrows(path, IllegalArgumentException::class.java) { resolve(path, projects, true) }
        }
        assertFalse(File(projects, "missing").exists())
        assertEquals("keep", File(projects, "taken").readText())
        assertFalse(File(storage, "sibling").exists())
        assertFalse(File(storage, "outside").exists())
    }

    @Test fun repositoryDiscoveryStopsAtStorageRootAndGitScansAreOptional() {
        granted = true
        File(temp.root, ".git").mkdir()
        val project = File(storage, "Project").apply { mkdir() }
        val inner = File(project, "src").apply { mkdir() }
        val data = json("cwd" to inner.absolutePath)
        assertTrue(resolve("src", project).isNull("root"))
        assertEquals(0, (node.call("trees", data) as JSONArray).length())
        for (method in listOf("git", "head", "since", "pr")) assertNull(node.call(method, data))
        File(project, ".git").mkdir()
        assertEquals(project.absolutePath, resolve("src", project).getString("root"))
        assertEquals(project.absolutePath, (node.call("trees", data) as JSONArray).getString(0))
    }

    @Test fun taskWorkingDirectoriesNeverExposeTheirPrivateCodexHomesThroughFileRpc() {
        val id = "agent-123"
        val home = node.privateTaskDir(id)
        assertEquals(File(files, "tasks"), home.parentFile)
        assertTrue(home.name.matches(Regex("[a-f0-9]{64}")))
        assertEquals(File(home, "workspace"), node.taskCwd(id))
        assertNotEquals(home, node.taskCwd("another"))
        assertThrows(IllegalArgumentException::class.java) { file(home, ".") }
        granted = true
        val task = node.taskCwd(id)
        assertEquals(File(storage, ".yoke/tasks/$id"), task)
        assertTrue(task.isDirectory)
        assertEquals(task.parentFile, node.taskCwd("../../codex").parentFile)
        assertEquals(home, node.privateTaskDir(id))
        assertThrows(IllegalArgumentException::class.java) { node.cwd(home.absolutePath) }
        granted = false
        assertEquals(File(home, "workspace"), node.taskCwd(id))
        assertThrows(IllegalArgumentException::class.java) { node.cwd(task.absolutePath) }
    }

    @Test fun existingSharedConversationKeepsItsOriginalWorkingDirectory() {
        granted = true
        val legacy = File(storage, "Arteam/conversations/previous")
        assertTrue(legacy.mkdirs())
        assertEquals(legacy, node.taskCwd("previous"))
        assertEquals(File(storage, ".yoke/tasks/fresh"), node.taskCwd("fresh"))
        assertFalse(File(storage, ".yoke/tasks/previous").exists())
    }

    @Test fun privateProjectToolsCanReadOnlyTheSelectedProjectEvenAfterAnExternalGrant() {
        val root = node.cwd("~/")
        val project = File(root, "sample").apply { mkdir() }
        val sibling = File(root, "sample-other").apply { mkdir() }
        val taskHome = node.privateTaskDir("chat")
        val secret = File(sibling, "secret").apply { writeText("hidden") }
        File(project, "memo").writeText("private")
        File(storage, "memo").writeText("shared")
        val docs = node.documents(project)
        assertEquals("memo", docs.list("").getJSONArray("entries").getJSONObject(0).getString("name"))
        assertEquals("private", docs.read("memo").getString("data"))
        for (path in listOf("../sample-other/secret", secret.absolutePath, "%2e%2e/secret", "secret")) {
            assertThrows(path, IllegalArgumentException::class.java) { docs.read(path) }
        }
        for (invalid in listOf(files, storage, taskHome)) {
            assertThrows(IllegalArgumentException::class.java) { node.documents(invalid) }
        }
        granted = true
        assertEquals("private", docs.read("memo").getString("data"))
        assertEquals("private", node.documents(project).read("memo").getString("data"))
        assertThrows(IllegalArgumentException::class.java) { node.documents(taskHome) }
        File(project, "large").writeBytes(ByteArray(ScopedDocuments.MAX_BYTES + 1))
        assertThrows(IllegalArgumentException::class.java) { docs.read("large") }
    }

    @Test fun sharedProjectToolsUseStorageRelativePathsAndStopOnRevocation() {
        granted = true
        val project = File(storage, "sample").apply { mkdir() }
        File(storage, "memo").writeText("shared")
        File(project, "memo").writeText("project")
        val docs = node.documents(project)
        assertEquals("shared", docs.read("memo").getString("data"))
        assertEquals("project", docs.read("sample/memo").getString("data"))
        granted = false
        assertThrows(IllegalStateException::class.java) { docs.read("memo") }
        assertThrows(IllegalStateException::class.java) { docs.list("") }
        assertThrows(IllegalArgumentException::class.java) { node.documents(project) }
    }

    @Test fun privateProjectToolsRejectRootReplacementAndLinkedChildren() {
        val project = File(node.cwd("~/"), "project").apply { mkdir() }
        val home = node.privateTaskDir("chat")
        File(home, "secret").writeText("hidden")
        val docs = node.documents(project)
        val link = File(project, "link").toPath()
        if (runCatching { Files.createSymbolicLink(link, home.toPath()) }.isFailure) return
        assertThrows(IllegalArgumentException::class.java) { docs.read("link/secret") }
        assertEquals(0, docs.list("").getJSONArray("entries").length())
        Files.delete(link)
        Files.delete(project.toPath())
        Files.createSymbolicLink(project.toPath(), home.toPath())
        assertThrows(IllegalArgumentException::class.java) { docs.read("secret") }
        assertThrows(IllegalArgumentException::class.java) { docs.list("") }
        assertThrows(IllegalArgumentException::class.java) { node.documents(project) }
    }

    @Test fun inspectorListsReadsAndReturnsProjectReferencesUnderTheSelectedDirectory() {
        val project = node.cwd("")
        val folder = File(project, "notes").apply { mkdir() }
        val note = File(folder, "memo.md").apply { writeText("你好") }
        val data = byteArrayOf(0, -1, 1)
        File(project, "A.bin").writeBytes(data)
        File(project, "pic.webp").writeBytes(data)
        val dir = file(project, ".")
        assertEquals("dir", dir.getString("kind"))
        assertEquals(project.absolutePath, dir.getString("path"))
        assertFalse(dir.getBoolean("truncated"))
        val first = dir.getJSONArray("entries").getJSONObject(0)
        assertTrue(first.getBoolean("dir"))
        assertEquals("notes", first.getString("name"))
        val preview = file(project, note.absolutePath, project = true)
        assertEquals("text", preview.getString("kind"))
        assertEquals("./notes/memo.md", preview.getString("ref"))
        assertEquals("你好", preview.getString("content"))
        assertEquals(6L, preview.getLong("size"))
        assertFalse(preview.getBoolean("truncated"))
        assertEquals("image", file(project, "pic.webp").getString("kind"))
        assertEquals("binary", file(project, "A.bin").getString("kind"))
        assertEquals(Base64.getEncoder().encodeToString(data), file(project, "A.bin", true).getString("raw"))
        assertTrue(file(project, "missing.txt").getBoolean("missing"))
        assertThrows(IllegalArgumentException::class.java) { file(project, "notes", raw = true) }
        assertThrows(IllegalArgumentException::class.java) { node.call("file", json("op" to "/api/open")) }
    }

    @Test fun inspectorBoundsFileSizeAndSeparatesTextTruncationFromRawDownloads() {
        val project = node.cwd("~/")
        val big = File(project, "large")
        big.writeText("A".repeat(1024 * 1024 + 1))
        val preview = file(project, big.name)
        assertTrue(preview.getBoolean("truncated"))
        assertEquals(1024 * 1024, preview.getString("content").length)
        RandomAccessFile(big, "rw").use { it.setLength(10L * 1024 * 1024) }
        assertThrows(IllegalArgumentException::class.java) { file(project, big.name, true) }
    }

    @Test fun inspectorRejectsAbsoluteAndRelativeEscapesAndRechecksPermission() {
        granted = true
        val root = File(storage, "project").apply { mkdir() }
        val other = File(storage, "project-other").apply { mkdir() }
        val secret = File(other, "secret").apply { writeText("hidden") }
        for (path in listOf(
            secret.absolutePath, "../project-other/secret", "x/../../project-other/secret",
            "content://provider/note", "nested\\file", "./%2e%2e/secret", "/etc/passwd",
            "x\u0000y", "A".repeat(256), "x/".repeat(33) + "y",
        )) {
            assertThrows(path, IllegalArgumentException::class.java) { file(root, path) }
        }
        val scope = DocumentScope(storage) { granted.also { granted = false } }
        assertThrows(IllegalStateException::class.java) { scope.bytes(secret, secret.length(), 100) }
    }

    @Test fun linkedFilesDirectoriesAndWorkspaceRootsCannotEscape() {
        granted = true
        val project = File(storage, "project").apply { mkdir() }
        val secret = File(files, "auth.json").apply { writeText("hidden") }
        val link = File(project, "link")
        if (runCatching { Files.createSymbolicLink(link.toPath(), files.toPath()) }.isFailure) return
        Files.createSymbolicLink(File(project, "secret").toPath(), secret.toPath())
        assertThrows(IllegalArgumentException::class.java) { file(project, "secret") }
        assertThrows(IllegalArgumentException::class.java) { file(project, "link/auth.json", true) }
        assertThrows(IllegalArgumentException::class.java) { resolve("link/child", project, true) }
        assertFalse(File(files, "child").exists())
        assertEquals(0, file(project, ".").getJSONArray("entries").length())
        assertTrue(dirs("~/project/").isEmpty())
        Files.createSymbolicLink(File(storage, "Arteam").toPath(), files.toPath())
        assertThrows(IllegalArgumentException::class.java) { node.taskCwd("danger") }
        assertFalse(File(files, "conversations").exists())
    }

    @Test fun settingsAreScopedVersionedAndValidateEachSelectedModelsEfforts() {
        fun snapshot() = node.call("settings", json()) as JSONObject
        fun patch(snapshot: JSONObject, values: JSONObject, section: String = "projects") =
            node.call("settings", json("body" to json(
                "version" to snapshot.getString("version"),
                "changes" to jsonArray(listOf(json("section" to section, "values" to values))),
            ))) as JSONObject
        val original = snapshot()
        val group = original.getJSONArray("groups").getJSONObject(0)
        assertEquals("projects", group.getString("section"))
        assertEquals(0, group.getJSONObject("values").length())
        val updated = patch(original, json("model" to "gpt-6.3-astra", "effort" to "medium"))
        assertEquals(CodexSelection("gpt-6.3-astra", "medium"), selected)
        assertEquals("medium", node.projects().getString("effort"))
        assertNotEquals(original.getString("version"), updated.getString("version"))
        assertThrows(IllegalArgumentException::class.java) { patch(original, json("effort" to "low")) }
        assertThrows(IllegalArgumentException::class.java) { patch(updated, json("model" to "claude-other")) }
        assertThrows(IllegalArgumentException::class.java) { patch(updated, json("token" to "secret")) }
        assertThrows(IllegalArgumentException::class.java) { patch(updated, json(), "auth") }
        assertThrows(IllegalArgumentException::class.java) { patch(updated, json("model" to false)) }
        models = listOf(CodexModel("gpt-6.3-astra", "Astra", true, listOf("medium", "high"), "medium"))
        assertThrows(IllegalArgumentException::class.java) { patch(updated, json("effort" to "low")) }
        val high = patch(updated, json("effort" to "high"))
        assertEquals(CodexSelection("gpt-6.3-astra", "high"), selected)
        patch(high, json("model" to null, "effort" to null))
        assertEquals(CodexSelection(), selected)
        assertEquals(0, node.projects().length())
    }
}
