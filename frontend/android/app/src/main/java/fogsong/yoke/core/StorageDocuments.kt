package fogsong.yoke.core

import fogsong.yoke.runtime.stream

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.Environment
import java.io.File
import java.net.URLConnection
import java.nio.ByteBuffer
import java.nio.file.Files
import java.nio.file.LinkOption.NOFOLLOW_LINKS
import java.nio.file.StandardOpenOption.READ
import java.nio.file.attribute.BasicFileAttributes
import java.util.Base64
import java.util.PriorityQueue
import org.json.JSONObject

// Environment may have no primary volume yet (for example before unlock).
// Treat unavailable storage exactly like a missing grant.
internal fun hasAllFilesAccess(context: Context): Boolean = try {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        Environment.isExternalStorageManager()
    } else {
        context.checkSelfPermission(Manifest.permission.READ_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED
    }
} catch (_: RuntimeException) {
    false
}

internal fun documentPath(path: String): List<String> {
    if (path.isEmpty()) return emptyList()
    require(path.length <= 2_048) { "Document path is too long" }
    val parts = path.split('/')
    require(parts.size <= 32 && parts.all(::safeDocumentName)) { "Invalid relative document path" }
    return parts
}

internal fun safeDocumentName(name: String) =
    name.isNotEmpty() && name.length <= 255 && name !in listOf(".", "..") &&
        name.none { it in "/\\:%" || it.isISOControl() }

private fun guessMimeType(file: File): String {
    if (file.isDirectory) return "inode/directory"
    val guessed = runCatching { URLConnection.guessContentTypeFromName(file.name) }.getOrNull()
    if (!guessed.isNullOrBlank()) return guessed
    return when (file.extension.lowercase()) {
        "md", "markdown" -> "text/markdown"
        "json" -> "application/json"
        "kt", "java", "py", "js", "ts", "tsx", "jsx", "rs", "go", "c", "cpp", "h", "sh", "yaml", "yml", "toml", "log", "csv" -> "text/plain"
        "webp" -> "image/webp"
        else -> "application/octet-stream"
    }
}

// Both the local MCP and the Center Inspector traverse a single canonical root.
// A narrower scope (one workspace) cannot follow links into its siblings.
internal class DocumentScope(val root: File, private val hasAccess: () -> Boolean) {
    fun checkAccess() {
        if (!hasAccess()) throw FailedOperation(FailureCode.DENIED, UiText.enable_all_files_access_in_local_settings)
        require(root.isDirectory && root.toPath().toRealPath().toFile() == root) { "Invalid storage root" }
    }

    fun find(path: String, createLeaf: Boolean = false): File? {
        val parts = documentPath(path)
        checkAccess()
        var current = root
        for ((index, part) in parts.withIndex()) {
            require(current.isDirectory) { "A path component is not a directory" }
            val next = File(current, part)
            require(!Files.isSymbolicLink(next.toPath())) { "Linked paths are unavailable" }
            if (!next.exists()) {
                checkAccess()
                if (!createLeaf || index != parts.lastIndex) return null
                require(current.toPath().toRealPath().toFile() == current)
                require(next.mkdir() || next.isDirectory) { "Cannot create directory" }
            }
            require(next.toPath().toRealPath().toFile() == next) { "Path escapes storage root" }
            current = next
        }
        checkAccess()
        return current
    }

    fun entries(directory: File, limit: Int, prefix: String? = null): List<File> {
        checkAccess()
        require(directory.isDirectory && directory.toPath().startsWith(root.toPath()) &&
            directory.toPath().toRealPath().toFile() == directory) { "Invalid document directory" }
        // Cache the sort keys: calling File.isDirectory in the comparator would issue
        // a filesystem query for every comparison while scrolling a large folder.
        class Entry(val file: File, val directory: Boolean, val key: String)
        val order = compareBy<Entry>({ !it.directory }, { it.key }, { it.file.name })
        // Bound memory even in a camera folder with tens of thousands of photos.
        val kept = PriorityQueue(limit, order.reversed())
        Files.newDirectoryStream(directory.toPath()).use { stream ->
            for (path in stream) {
                val entry = path.toFile()
                val name = entry.name
                if (!safeDocumentName(name) || Files.isSymbolicLink(path)) continue
                if (prefix != null && (!name.startsWith(prefix) ||
                        (name.startsWith('.') && !prefix.startsWith('.')))) continue
                if (!runCatching { path.toRealPath() == path }.getOrDefault(false)) continue
                val isDir = entry.isDirectory
                if (prefix != null && !isDir) continue
                kept.add(Entry(entry, isDir, if (prefix == null) name.lowercase() else name))
                if (kept.size > limit) kept.poll()
            }
        }
        return kept.sortedWith(order).map { it.file }.also { checkAccess() }
    }

    fun bytes(file: File, size: Long, limit: Int): ByteArray {
        checkAccess()
        val path = file.toPath()
        require(path.startsWith(root.toPath()) && path.toRealPath() == path)
        val before = Files.readAttributes(path, BasicFileAttributes::class.java, NOFOLLOW_LINKS)
        require(before.isRegularFile && before.size() == size) { "Not a regular file or source changed" }
        val output = ByteBuffer.allocate(minOf(size, limit.toLong()).toInt())
        Files.newByteChannel(path, READ, NOFOLLOW_LINKS).use { channel ->
            check(channel.size() == size)
            while (output.hasRemaining()) FailureCode.SOURCE_CHANGED.check(channel.read(output) > 0)
            check(channel.size() == size)
        }
        val after = Files.readAttributes(path, BasicFileAttributes::class.java, NOFOLLOW_LINKS)
        FailureCode.SOURCE_CHANGED.check(before.fileKey() == after.fileKey() && path.toRealPath() == path)
        checkAccess()
        return output.array()
    }
}

internal class ScopedDocuments private constructor(private val currentScope: () -> DocumentScope) {
    // An already validated root must never be re-resolved through a replacement symlink.
    constructor(scope: DocumentScope) : this({ scope })

    constructor(rootDir: () -> File?, hasAccess: () -> Boolean) : this({
        if (!hasAccess()) throw FailedOperation(FailureCode.DENIED, UiText.enable_all_files_access_in_local_settings)
        val root = requireNotNull(rootDir()?.takeIf { it.isDirectory }) { "External shared storage is unavailable" }
        DocumentScope(root.toPath().toRealPath().toFile(), hasAccess)
    })

    fun list(path: String): JSONObject {
        val scope = currentScope()
        val directory = requireNotNull(scope.find(path)) { "Document not found" }
        val entries = scope.entries(directory, 257)
        return json(
            "entries" to jsonArray(entries.take(256).map { entry ->
                json(
                    "name" to entry.name,
                    "mimeType" to guessMimeType(entry),
                    "directory" to entry.isDirectory,
                    "size" to if (entry.isDirectory) null else entry.length(),
                )
            }),
            "truncated" to (entries.size > 256),
        ).also { scope.checkAccess() }
    }

    fun write(path: String, text: String): JSONObject {
        val scope = currentScope()
        val parts = documentPath(path)
        require(parts.isNotEmpty())
        val bytes = text.toByteArray()
        require(bytes.size <= MAX_BYTES) { "File exceeds 64 KiB" }
        val dir = requireNotNull(scope.find(parts.dropLast(1).joinToString("/")))
        val target = File(dir, parts.last())
        require(scope.find(path)?.isFile != false)
        val temp = Files.createTempFile(dir.toPath(), ".arteam-", ".tmp")
        try {
            Files.write(temp, bytes, java.nio.file.StandardOpenOption.WRITE, NOFOLLOW_LINKS)
            scope.checkAccess()
            require(dir.toPath().toRealPath() == dir.toPath())
            Files.move(temp, target.toPath(), java.nio.file.StandardCopyOption.ATOMIC_MOVE,
                java.nio.file.StandardCopyOption.REPLACE_EXISTING)
        } finally {
            Files.deleteIfExists(temp)
        }
        return json("path" to path, "size" to bytes.size)
    }

    fun read(path: String): JSONObject {
        val scope = currentScope()
        val file = requireNotNull(scope.find(path)) { "Document not found" }
        require(file.isFile) { "Cannot read a directory or missing file" }
        val size = file.length()
        require(size <= MAX_BYTES) { "Document exceeds the read limit" }
        val bytes = scope.bytes(file, size, MAX_BYTES)
        val text = runCatching { bytes.decodeUtf8() }.getOrNull()?.takeIf {
            it.none { char -> char.isISOControl() && char !in "\t\r\n" }
        }
        return json(
            "name" to file.name,
            "mimeType" to guessMimeType(file),
            "size" to bytes.size,
            "encoding" to if (text == null) "base64" else "utf-8",
            "data" to (text ?: Base64.getEncoder().encodeToString(bytes)),
        ).also { scope.checkAccess() }
    }

    companion object {
        const val MAX_BYTES = 64 * 1024
    }
}
