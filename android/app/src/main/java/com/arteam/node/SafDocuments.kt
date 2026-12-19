package com.arteam.node

import android.content.ContentResolver
import android.net.Uri
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import java.io.InputStream
import java.util.Base64
import org.json.JSONObject

internal data class GrantedDocument(val id: String, val name: String, val mime: String, val size: Long?) {
    val directory: Boolean get() = mime == Document.MIME_TYPE_DIR

    fun wire() = json("name" to name, "mimeType" to mime, "directory" to directory, "size" to size)
}

internal interface DocumentTree {
    val root: GrantedDocument
    fun <T> children(parent: GrantedDocument, read: (Sequence<GrantedDocument>) -> T): T
    fun open(document: GrantedDocument): InputStream
    fun checkGrant()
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

internal class ScopedDocuments(private val grant: () -> DocumentTree?) {
    fun list(path: String): JSONObject {
        val (tree, directory) = resolve(path)
        require(directory.directory) { "Document is not a directory" }
        val children = tree.children(directory) { it.filter { item -> safeDocumentName(item.name) }.take(257).toList() }
        tree.checkGrant()
        return json("entries" to jsonArray(children.take(256).map { it.wire() }), "truncated" to (children.size > 256))
    }

    fun read(path: String): JSONObject {
        val (tree, file) = resolve(path)
        require(!file.directory) { "Cannot read a directory" }
        require(file.size == null || file.size <= MAX_BYTES) { "Document exceeds the read limit" }
        val bytes = tree.open(file).use { stream ->
            val output = java.io.ByteArrayOutputStream()
            stream.copyExactlyUpTo(output, MAX_BYTES)
            output.toByteArray()
        }
        tree.checkGrant()
        val text = runCatching { bytes.decodeUtf8() }.getOrNull()?.takeIf {
            it.none { char -> char.isISOControl() && char !in "\t\r\n" }
        }
        return json(
            "name" to file.name, "mimeType" to file.mime, "size" to bytes.size,
            "encoding" to if (text == null) "base64" else "utf-8",
            "data" to (text ?: Base64.getEncoder().encodeToString(bytes)),
        )
    }

    private fun resolve(path: String): Pair<DocumentTree, GrantedDocument> {
        val components = documentPath(path)
        val tree = requireNotNull(grant()) { "Select a document tree in Android settings" }
        tree.checkGrant()
        var current = tree.root
        for (part in components) {
            require(current.directory) { "A path component is not a directory" }
            val matches = tree.children(current) { it.filter { item -> item.name == part }.take(2).toList() }
            current = requireNotNull(matches.singleOrNull()) { "Document missing or ambiguous" }
        }
        tree.checkGrant()
        return tree to current
    }

    companion object {
        const val MAX_BYTES = 64 * 1024
    }
}

private fun InputStream.copyExactlyUpTo(output: java.io.ByteArrayOutputStream, max: Int) {
    val buffer = ByteArray(8_192)
    while (true) {
        val read = read(buffer)
        if (read == -1) return
        require(output.size() + read <= max) { "Document exceeds the read limit" }
        output.write(buffer, 0, read)
    }
}

internal class SafTree(
    private val resolver: ContentResolver,
    private val uri: Uri,
    private val selected: () -> Boolean,
) : DocumentTree {
    override val root = GrantedDocument(DocumentsContract.getTreeDocumentId(uri), "", Document.MIME_TYPE_DIR, null)

    override fun checkGrant() {
        check(selected() && resolver.persistedUriPermissions.any { it.uri == uri && it.isReadPermission }) {
            "Document tree read permission was revoked"
        }
    }

    override fun <T> children(parent: GrantedDocument, read: (Sequence<GrantedDocument>) -> T): T {
        checkGrant()
        val childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(uri, parent.id)
        val columns = arrayOf(Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME, Document.COLUMN_MIME_TYPE, Document.COLUMN_SIZE)
        val cursor = resolver.query(childrenUri, columns, null, null, null) ?: return read(emptySequence())
        return cursor.use {
            read(sequence {
                while (cursor.moveToNext()) {
                    val id = cursor.getString(0) ?: continue
                    val name = cursor.getString(1) ?: continue
                    val mime = cursor.getString(2) ?: continue
                    if (id == parent.id || id == root.id) continue
                    yield(GrantedDocument(id, name, mime, if (cursor.isNull(3)) null else cursor.getLong(3)))
                }
            })
        }
    }

    override fun open(document: GrantedDocument): InputStream {
        checkGrant()
        return requireNotNull(resolver.openInputStream(DocumentsContract.buildDocumentUriUsingTree(uri, document.id))) {
            "Document could not be opened"
        }
    }
}
