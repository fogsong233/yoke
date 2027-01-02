package fogsong.yoke.runtime

import fogsong.yoke.core.FailureCode
import fogsong.yoke.kernel.DeviceKernel.RAW_LIMIT
import fogsong.yoke.kernel.DeviceKernel.STATE_CURRENT

import fogsong.yoke.core.DocumentScope
import fogsong.yoke.core.NodeStore
import fogsong.yoke.core.ScopedDocuments
import fogsong.yoke.core.documentPath
import fogsong.yoke.core.hasAllFilesAccess
import fogsong.yoke.core.json
import fogsong.yoke.core.jsonArray
import fogsong.yoke.core.requiredString
import fogsong.yoke.core.safeDocumentName
import fogsong.yoke.core.string

import android.content.Context
import android.os.Environment
import java.io.File
import java.security.MessageDigest
import java.util.Base64
import org.json.JSONArray
import org.json.JSONObject

internal class AndroidWorkspaces(
    private val filesDir: File,
    private val shared: () -> File,
    private val hasAccess: () -> Boolean,
    private val readSelection: () -> CodexSelection,
    private val updateSelection: ((CodexSelection) -> CodexSelection) -> CodexSelection,
    private val catalog: () -> CodexCatalog = { CodexCatalog(null, emptyList()) },
) {
    constructor(
        context: Context, store: NodeStore,
        catalog: () -> CodexCatalog = { CodexCatalog(null, emptyList()) },
    ) : this(
        context.filesDir, { Environment.getExternalStorageDirectory() }, { hasAllFilesAccess(context) },
        store::codexSelection, store::updateCodexSelection, catalog,
    )

    fun call(method: String, params: JSONObject): Any? = when (method) {
        "dirs" -> dirs(params.string("cwd").orEmpty())
        "resolve", "trees" -> {
            val (scope, dir) = directory(
                params.string("cwd").orEmpty(), params.string("root"),
                method == "resolve" && params.opt("createIfMissing") == true,
            )
            val repo = generateSequence(dir) { if (it == scope.root) null else it.parentFile }
                .firstOrNull { candidate ->
                    val marker = File(candidate, ".git")
                    marker.isDirectory && marker.toPath().toRealPath().toFile() == marker
                }
            scope.checkAccess()
            if (method == "trees") jsonArray(listOfNotNull(repo?.absolutePath))
            else json("cwd" to dir.absolutePath, "root" to repo?.absolutePath)
        }
        // Android has no bundled Git or GitHub CLI. Do not invent status or commit counts.
        "git", "pr", "head", "since" -> null
        "file" -> file(params)
        "settings" -> settings(params)
        else -> throw IllegalArgumentException("Unknown workspace request")
    }

    fun projects(): JSONObject = readSelection().projects()

    fun cwd(path: String): File = directory(path).second

    fun transferRoot(path: String): Pair<DocumentScope, File> {
        val input = normalized(path)
        val tasksRoot = privateScope().directory("tasks", true)
        val tasksPrefix = tasksRoot.invariantSeparatorsPath + "/"
        if (input.startsWith(tasksPrefix)) {
            val rest = input.removePrefix(tasksPrefix).removeSuffix("/")
            val parts = rest.split('/')
            FailureCode.PRIVATE_WORKSPACE.require(parts.size == 2 && HEX64.matches(parts[0]) && parts[1] == "workspace")
            val dir = privateScope().directory("tasks/${parts[0]}/workspace", false)
            return DocumentScope(dir) { true } to dir
        }
        return directory(input)
    }

    fun sharedRootOrNull(): Pair<DocumentScope, File>? {
        if (!hasAccess()) return null
        val dir = shared()?.takeIf { it.isDirectory }?.toPath()?.toRealPath()?.toFile() ?: return null
        return DocumentScope(dir, hasAccess) to dir
    }

    // Shared paths keep their storage-relative
    // meaning. A private project's root stays fixed even if permissions change.
    fun documents(workspace: File): ScopedDocuments {
        val (storage, project) = directory(workspace.absolutePath)
        require(project == workspace) { "Invalid Android workspace" }
        val privateRoot = File(privateScope().root, "workspaces")
        return ScopedDocuments(if (storage.root == privateRoot) DocumentScope(project) { true } else storage)
    }

    private fun privateScope() = DocumentScope(filesDir.toPath().toRealPath().toFile()) { true }

    // Home and Codex configuration always stay inside app storage.
    fun privateTaskDir(id: String): File {
        val scope = privateScope()
        scope.directory("tasks", true)
        return scope.directory("tasks/" + digest(id), true)
    }

    fun taskCwd(id: String): File {
        if (!hasAccess()) return DocumentScope(privateTaskDir(id)) { true }.directory("workspace", true)
        val scope = DocumentScope(shared(), hasAccess)
        val safeId = id.takeIf { TASK_ID.matches(it) } ?: digest(id)
        val target = "$STATE_CURRENT/tasks/$safeId"
        val current = scope.find(target)
        val legacy = scope.find("Arteam/conversations/$safeId")
        require(current == null || legacy == null) { "The task exists in both storage locations" }
        if (legacy != null) {
            require(legacy.isDirectory) { "Not a directory" }
            return legacy
        }
        scope.directory(STATE_CURRENT, true)
        scope.directory("$STATE_CURRENT/tasks", true)
        return scope.directory(target, true)
    }

    private fun DocumentScope.directory(path: String, create: Boolean = false): File =
        requireNotNull(find(path, create)?.takeIf { it.isDirectory }) { "Not a directory" }

    // Keep existing absolute private projects accessible if the user later grants storage access.
    private fun scope(path: String): DocumentScope {
        val workspaces = privateScope().directory("workspaces", true)
        val home = workspaces.invariantSeparatorsPath
        return if (path == home || path.startsWith("$home/") || !hasAccess()) DocumentScope(workspaces) { true }
            else DocumentScope(shared(), hasAccess)
    }

    private fun directory(
        path: String, root: String? = null, create: Boolean = false,
    ): Pair<DocumentScope, File> {
        val input = normalized(path)
        val base = root?.takeIf { it.isNotBlank() }?.let(::normalized)
        val relative = !File(input).isAbsolute && input != "~" && !input.startsWith("~/")
        val scope = scope(if (relative && base != null) base else input)
        val parent = if (base != null && (relative || create)) scope.directory(scope.relative(base)) else null
        val target = if (parent != null && relative) {
            val child = input.removePrefix("./").removeSuffix("/").takeUnless { it == "." }.orEmpty()
            documentPath(child)
            File(parent, child).invariantSeparatorsPath
        } else input
        val within = scope.relative(target)
        if (parent != null && create) {
            require(File(scope.root, within).toPath().startsWith(parent.toPath())) { "Outside project root" }
        }
        return scope to scope.directory(within, create)
    }

    private fun normalized(path: String): String {
        require(path.length <= 4096 && path.none(Char::isISOControl)) { "Invalid path" }
        val text = path.trim()
        return if (File.separatorChar == '\\' && File(text).isAbsolute) text.replace('\\', '/') else text
    }

    private fun DocumentScope.relative(path: String): String {
        val home = root.invariantSeparatorsPath
        val value = when {
            path == home || path == "~" || path == "." -> ""
            path.startsWith("$home/") -> path.drop(home.length + 1)
            File(path).isAbsolute -> throw IllegalArgumentException("Outside workspace")
            path.startsWith("~/") || path.startsWith("./") -> path.drop(2)
            else -> path
        }
        require(!value.startsWith('/')) { "Invalid relative path" }
        return value.removeSuffix("/")
    }

    private fun dirs(prefix: String): JSONArray = try {
        val path = normalized(prefix)
        val scope = scope(path)
        val relative = scope.relative(path)
        val listing = path.endsWith('/') || relative.isEmpty()
        val partial = if (listing) "" else relative.substringAfterLast('/')
        val parent = if (listing) relative else relative.substringBeforeLast('/', "")
        require(partial.isEmpty() || partial == "." || safeDocumentName(partial))
        val entries = scope.entries(scope.directory(parent), 50, partial)
        jsonArray(entries.map { it.absolutePath + File.separator })
    } catch (_: Exception) {
        // Completion is speculative while typing an incomplete or unavailable path.
        JSONArray()
    }

    private fun file(params: JSONObject): JSONObject {
        val op = params.requiredString("op")
        require(op == "/api/file" || op == "/api/file/raw") { "Unsupported file operation" }
        val (storage, base) = directory(params.requiredString("cwd", 4096))
        val workspace = DocumentScope(base) { storage.checkAccess(); true }
        val path = normalized(params.optJSONObject("query")?.string("path").orEmpty())
        val relative = workspace.relative(path)
        val target = workspace.find(relative)
            ?: return json("missing" to true, "candidates" to JSONArray())
        val view = when {
            op.endsWith("/raw") -> {
                require(target.isFile) { "Not a regular file" }
                val size = target.length()
                val mtimeMs = target.lastModified()
                val etag = "W/\"$size-$mtimeMs\""
                val head = params.optBoolean("head", false)
                val range = params.optJSONObject("range")
                if (head || range != null) {
                    FailureCode.RAW_TOO_LARGE.require(size <= 256L * 1024L * 1024L)
                    val isPdf = target.extension.equals("pdf", ignoreCase = true) && size > 0 &&
                        java.io.RandomAccessFile(target, "r").use { raf ->
                            val buf = ByteArray(minOf(size, 1024L).toInt())
                            val read = raf.read(buf)
                            if (read >= 5) {
                                (0..(read - 5)).any { i ->
                                    buf[i] == 0x25.toByte() &&
                                        buf[i + 1] == 0x50.toByte() &&
                                        buf[i + 2] == 0x44.toByte() &&
                                        buf[i + 3] == 0x46.toByte() &&
                                        buf[i + 4] == 0x2d.toByte()
                                }
                            } else false
                        }
                    if (head) {
                        json("head" to true, "size" to size, "mtimeMs" to mtimeMs, "etag" to etag, "isPdf" to isPdf)
                    } else {
                        val reqStart = range!!.optLong("start", -1L)
                        val reqEnd = range.optLong("end", -1L)
                        if (size == 0L || reqStart < 0L || reqEnd < reqStart || reqStart >= size) {
                            json("rangeUnsatisfiable" to true, "size" to size, "mtimeMs" to mtimeMs, "etag" to etag, "isPdf" to isPdf)
                        } else {
                            val end = minOf(reqEnd, size - 1L, reqStart + 2L * 1024L * 1024L - 1L)
                            val count = (end - reqStart + 1L).toInt()
                            val chunk = ByteArray(count)
                            java.io.RandomAccessFile(target, "r").use { raf ->
                                raf.seek(reqStart)
                                raf.readFully(chunk)
                            }
                            json(
                                "raw" to Base64.getEncoder().encodeToString(chunk),
                                "size" to size,
                                "start" to reqStart,
                                "end" to end,
                                "mtimeMs" to mtimeMs,
                                "etag" to etag,
                                "isPdf" to isPdf,
                            )
                        }
                    }
                } else {
                    FailureCode.RAW_TOO_LARGE.require(size < RAW_LIMIT)
                    json("raw" to Base64.getEncoder().encodeToString(workspace.bytes(target, size, RAW_LIMIT)))
                }
            }
            target.isDirectory -> {
                val entries = workspace.entries(target, DIR_LIMIT + 1)
                json(
                    "kind" to "dir", "path" to target.absolutePath,
                    "entries" to jsonArray(entries.take(DIR_LIMIT).map { child ->
                        json("name" to child.name, "dir" to child.isDirectory, "size" to child.length())
                    }),
                    "truncated" to (entries.size > DIR_LIMIT),
                )
            }
            else -> preview(workspace, target)
        }
        if (params.opt("project") == true && !op.endsWith("/raw")) {
            val ref = relative.ifEmpty { "." }
            view.put("ref", if (ref.substringBefore('/') in listOf("notes", "~")) "./$ref" else ref)
        }
        workspace.checkAccess()
        return view
    }

    private fun preview(scope: DocumentScope, target: File): JSONObject {
        require(target.isFile) { "Not a regular file" }
        val size = target.length()
        val view = json("path" to target.absolutePath, "size" to size)
        if (target.extension.lowercase() in IMAGES) return view.put("kind", "image")
        val bytes = scope.bytes(target, size, TEXT_LIMIT)
        val sample = minOf(bytes.size, 8192)
        var control = 0
        for (i in 0 until sample) {
            val b = bytes[i].toInt()
            if (b == 0) return view.put("kind", "binary")
            if (b in 1..8 || b in 14..31) control++
        }
        if (control * 10 > sample) return view.put("kind", "binary")
        return view.put("kind", "text").put("content", String(bytes, Charsets.UTF_8))
            .put("truncated", size > bytes.size)
    }

    private fun settings(params: JSONObject): JSONObject {
        val selection = if (!params.has("body")) readSelection() else {
            val patch = params.getJSONObject("body")
            val changes = patch.getJSONArray("changes")
            require(changes.length() == 1 && patch.length() == 2) { "Expected one project settings patch" }
            val change = changes.getJSONObject(0)
            require(change.string("section") == "projects" && change.length() == 2) { "Wrong configuration scope" }
            val values = change.getJSONObject("values")
            require(values.keys().asSequence().all { it == "model" || it == "effort" }) { "Unknown project setting" }
            updateSelection { current ->
                require(patch.string("version") == version(current)) { "Settings changed. Reload before saving." }
                fun field(key: String, previous: String?) = when {
                    !values.has(key) -> previous
                    values.isNull(key) -> null
                    else -> values.requiredString(key, 128)
                }
                val model = field("model", current.model)
                val effort = field("effort", current.effort)
                val next = CodexSelection(model, effort)
                val models = catalog().models
                val selected = models.find { it.name == next.baseModel }
                require(model == null || selected != null || (models.isEmpty() && CODEX_MODEL.matches(model))) {
                    "Unsupported Codex model"
                }
                require(effort == null || (model != null && effort in (selected?.efforts ?: EFFORTS))) {
                    "Invalid reasoning effort"
                }
                next
            }
        }
        return json(
            "version" to version(selection),
            "groups" to jsonArray(listOf(json("section" to "projects", "values" to selection.projects()))),
        )
    }

    private fun version(selection: CodexSelection) = digest(selection.wire().toString())

    private fun digest(value: String) = MessageDigest.getInstance("SHA-256").digest(value.toByteArray())
        .joinToString("") { "%02x".format(it) }

    companion object {
        private const val TEXT_LIMIT = 1024 * 1024
        private const val DIR_LIMIT = 2000
        private val IMAGES = setOf("png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico")
        private val TASK_ID = Regex("[A-Za-z0-9_-]{1,128}")
        private val HEX64 = Regex("[a-f0-9]{64}")
        private val CODEX_MODEL = Regex("gpt-[a-zA-Z0-9_.-]+(\\[1m])?")
        private val EFFORTS = listOf("none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra", "persistent")
    }
}
