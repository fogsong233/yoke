package com.arteam.node

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.Environment
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
import java.net.URLConnection
import java.util.Base64
import org.json.JSONObject

internal fun hasAllFilesAccess(context: Context): Boolean =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        Environment.isExternalStorageManager()
    } else {
        context.checkSelfPermission(Manifest.permission.READ_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED
    }

internal fun documentPath(path: String): List<String> {
    if (path.isEmpty()) return emptyList()
    require(path.length <= 2_048) { "Document path is too long" }
    val parts = path.split('/')
    require(parts.size <= 32 && parts.all(::safeDocumentName)) { "Invalid relative document path" }
    return parts
}

private fun safeDocumentName(name: String) =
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

internal class ScopedDocuments(
    private val rootDir: () -> File?,
    private val hasAccess: () -> Boolean,
) {
    fun list(path: String): JSONObject {
        val (root, directory) = resolve(path)
        require(directory.isDirectory) { "Document is not a directory" }
        val entries = (directory.listFiles() ?: emptyArray())
            .asSequence()
            .filter { safeDocumentName(it.name) }
            .filter { isWithinRoot(root, it) }
            .sortedWith(compareBy<File>({ !it.isDirectory }, { it.name.lowercase() }))
            .take(257)
            .toList()
        checkAccess()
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
        )
    }

    fun read(path: String): JSONObject {
        val (_, file) = resolve(path)
        require(file.isFile) { "Cannot read a directory or missing file" }
        require(file.length() <= MAX_BYTES) { "Document exceeds the read limit" }
        val bytes = file.inputStream().use { stream ->
            val output = ByteArrayOutputStream()
            stream.copyExactlyUpTo(output, MAX_BYTES)
            output.toByteArray()
        }
        checkAccess()
        val text = runCatching { bytes.decodeUtf8() }.getOrNull()?.takeIf {
            it.none { char -> char.isISOControl() && char !in "\t\r\n" }
        }
        return json(
            "name" to file.name,
            "mimeType" to guessMimeType(file),
            "size" to bytes.size,
            "encoding" to if (text == null) "base64" else "utf-8",
            "data" to (text ?: Base64.getEncoder().encodeToString(bytes)),
        )
    }

    private fun checkAccess() {
        check(hasAccess()) { "请在「本机设置」中开启所有文件访问权限" }
    }

    private fun realFile(file: File): File =
        runCatching { file.toPath().toRealPath().toFile() }.getOrElse { file.canonicalFile }

    private fun resolve(path: String): Pair<File, File> {
        val components = documentPath(path)
        checkAccess()
        val root = requireNotNull(rootDir()?.takeIf { it.isDirectory }?.let(::realFile)) {
            "External shared storage is unavailable"
        }
        var current = root
        for (part in components) {
            require(current.isDirectory) { "A path component is not a directory" }
            val next = File(current, part)
            require(next.exists()) { "Document not found" }
            val canonical = realFile(next)
            require(isWithinCanonicalRoot(root, canonical)) { "Path escapes shared storage root" }
            current = canonical
        }
        checkAccess()
        return root to current
    }

    private fun isWithinRoot(canonicalRoot: File, candidate: File): Boolean =
        runCatching { isWithinCanonicalRoot(canonicalRoot, realFile(candidate)) }.getOrDefault(false)

    private fun isWithinCanonicalRoot(canonicalRoot: File, canonicalCandidate: File): Boolean {
        val rootPath = canonicalRoot.path
        val candidatePath = canonicalCandidate.path
        if (candidatePath == rootPath) return true
        val prefix = if (rootPath.endsWith(File.separator)) rootPath else rootPath + File.separator
        return candidatePath.startsWith(prefix)
    }

    companion object {
        const val MAX_BYTES = 64 * 1024
    }
}

private fun InputStream.copyExactlyUpTo(output: ByteArrayOutputStream, max: Int) {
    val buffer = ByteArray(8_192)
    while (true) {
        val read = read(buffer)
        if (read == -1) return
        require(output.size() + read <= max) { "Document exceeds the read limit" }
        output.write(buffer, 0, read)
    }
}
