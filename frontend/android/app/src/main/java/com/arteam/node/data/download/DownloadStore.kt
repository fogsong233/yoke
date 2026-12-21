package com.arteam.node.data.download

import com.arteam.node.core.UiText
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.webkit.MimeTypeMap
import androidx.core.content.FileProvider
import com.arteam.node.core.CenterAddress
import com.arteam.node.data.model.CenterUiState
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.util.Locale
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import okhttp3.Call
import okhttp3.CookieJar
import okhttp3.OkHttpClient
import okhttp3.Request

internal enum class DownloadStatus(val wire: String, private val display: () -> String) {
    QUEUED("queued", { UiText.waiting }),
    DOWNLOADING("downloading", { UiText.downloading }),
    PAUSED("paused", { UiText.paused }),
    COMPLETED("completed", { UiText.completed }),
    FAILED("failed", { UiText.failed }),
    CANCELLED("cancelled", { UiText.cancelled });

    companion object {
        fun parse(value: String?) = entries.firstOrNull { it.wire == value } ?: FAILED
    }

    val label get() = display()
}

internal data class DownloadEntry(
    val id: String,
    val fileName: String,
    val mimeType: String,
    val url: String,
    val sourceLabel: String = "",
    val totalBytes: Long = -1L,
    val downloadedBytes: Long = 0L,
    val status: DownloadStatus = DownloadStatus.QUEUED,
    val error: String? = null,
    val localPath: String? = null,
    val contentUri: String? = null,
    val createdAt: Long = System.currentTimeMillis(),
    val updatedAt: Long = createdAt,
) {
    val progress: Float?
        get() = if (totalBytes > 0L) (downloadedBytes.toDouble() / totalBytes).toFloat().coerceIn(0f, 1f) else null
    val isActive: Boolean get() = status == DownloadStatus.QUEUED || status == DownloadStatus.DOWNLOADING
    val canRetry: Boolean get() = status == DownloadStatus.FAILED || status == DownloadStatus.CANCELLED || status == DownloadStatus.PAUSED
}

internal object DownloadFileHelper {
    private val EXTENSION_MIME = mapOf(
        "png" to "image/png",
        "jpg" to "image/jpeg",
        "jpeg" to "image/jpeg",
        "gif" to "image/gif",
        "webp" to "image/webp",
        "svg" to "image/svg+xml",
        "pdf" to "application/pdf",
        "txt" to "text/plain",
        "log" to "text/plain",
        "md" to "text/markdown",
        "json" to "application/json",
        "jsonl" to "application/json",
        "csv" to "text/csv",
        "xml" to "application/xml",
        "html" to "text/html",
        "css" to "text/css",
        "js" to "application/javascript",
        "ts" to "text/plain",
        "kt" to "text/plain",
        "py" to "text/plain",
        "zip" to "application/zip",
        "gz" to "application/gzip",
        "tar" to "application/x-tar",
        "mp4" to "video/mp4",
        "mp3" to "audio/mpeg",
        "apk" to "application/vnd.android.package-archive",
    )

    private val MIME_EXTENSION = mapOf(
        "image/png" to "png",
        "image/jpeg" to "jpg",
        "image/gif" to "gif",
        "image/webp" to "webp",
        "image/svg+xml" to "svg",
        "application/pdf" to "pdf",
        "text/plain" to "txt",
        "text/markdown" to "md",
        "text/csv" to "csv",
        "text/html" to "html",
        "application/json" to "json",
        "application/zip" to "zip",
        "video/mp4" to "mp4",
        "audio/mpeg" to "mp3",
    )

    fun sanitizeFileName(raw: String?, mimeType: String? = null): String {
        val cleaned = raw.orEmpty()
            .substringAfterLast('/')
            .substringAfterLast('\\')
            .replace(Regex("[\\x00-\\x1F\\x7F:*?\"<>|]"), "_")
            .trim('.', ' ')
            .take(120)
        val base = if (cleaned.isEmpty() || cleaned == "." || cleaned == "..") {
            "arteam-${System.currentTimeMillis()}"
        } else cleaned
        if ('.' in base) return base
        val cleanMime = mimeType?.substringBefore(';')?.trim()?.lowercase(Locale.ROOT)
        val ext = cleanMime?.let {
            MIME_EXTENSION[it] ?: runCatching { MimeTypeMap.getSingleton().getExtensionFromMimeType(it) }.getOrNull()
        }
        return if (!ext.isNullOrBlank()) "$base.$ext" else base
    }

    fun guessMimeType(fileName: String, serverMime: String?): String {
        val clean = serverMime?.substringBefore(';')?.trim()?.lowercase(Locale.ROOT)
        if (!clean.isNullOrBlank() && clean != "application/octet-stream") return clean
        val ext = fileName.substringAfterLast('.', "").lowercase(Locale.ROOT)
        if (ext.isNotEmpty()) {
            EXTENSION_MIME[ext]?.let { return it }
            runCatching { MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext) }.getOrNull()?.let { return it }
        }
        return clean ?: "application/octet-stream"
    }

    fun formatBytes(bytes: Long): String = when {
        bytes < 0L -> ""
        bytes < 1024L -> "$bytes B"
        bytes < 1024L * 1024L -> String.format(Locale.US, "%.1f KB", bytes / 1024.0)
        bytes < 1024L * 1024L * 1024L -> String.format(Locale.US, "%.2f MB", bytes / (1024.0 * 1024.0))
        else -> String.format(Locale.US, "%.2f GB", bytes / (1024.0 * 1024.0 * 1024.0))
    }

    fun isSameOriginOrHttps(url: String, allowedOrigin: String?): Boolean {
        val parsed = CenterAddress.parse(url) ?: return false
        if (allowedOrigin != null && parsed.origin == allowedOrigin) return true
        return parsed.origin.startsWith("https://")
    }
}

private class DownloadsDb(context: Context) : SQLiteOpenHelper(context, "arteam_downloads.db", null, 1) {
    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS downloads (
                id TEXT PRIMARY KEY,
                file_name TEXT NOT NULL,
                mime_type TEXT NOT NULL,
                url TEXT NOT NULL,
                source_label TEXT NOT NULL DEFAULT '',
                total_bytes INTEGER NOT NULL DEFAULT -1,
                downloaded_bytes INTEGER NOT NULL DEFAULT 0,
                status TEXT NOT NULL,
                error TEXT,
                local_path TEXT,
                content_uri TEXT,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            )
            """.trimIndent(),
        )
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_downloads_created ON downloads(created_at DESC)")
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) = Unit
}

internal class DownloadStore(
    private val context: Context,
    private val httpClient: () -> OkHttpClient,
    private val centerOrigin: () -> String?,
    private val downloadDir: File = File(context.filesDir, "downloads"),
    private val exportToPublicDownloads: Boolean = true,
    private val centerState: () -> CenterUiState? = { null },
    private val dial: DialDownload = ::dialDownload,
    private val publicHttpClient: () -> OkHttpClient = {
        OkHttpClient.Builder()
            .cookieJar(CookieJar.NO_COOKIES)
            .followRedirects(false)
            .followSslRedirects(false)
            .build()
    },
) {
    private val db = DownloadsDb(context.applicationContext)
    private val executor = Executors.newFixedThreadPool(3)
    private val activeCalls = ConcurrentHashMap<String, Call>()
    private val pauseFlags = ConcurrentHashMap.newKeySet<String>()
    private val cancelFlags = ConcurrentHashMap.newKeySet<String>()
    private val mutableEntries = MutableStateFlow<List<DownloadEntry>>(emptyList())
    val entries: StateFlow<List<DownloadEntry>> = mutableEntries.asStateFlow()

    init {
        if (!downloadDir.isDirectory) downloadDir.mkdirs()
        recoverInterrupted()
        mutableEntries.value = readAll()
    }

    private fun recoverInterrupted() {
        val now = System.currentTimeMillis()
        val values = ContentValues().apply {
            put("status", DownloadStatus.PAUSED.wire)
            put("error", UiText.paused_when_the_app_restarted_tap_to)
            put("updated_at", now)
        }
        db.writableDatabase.update(
            "downloads",
            values,
            "status IN (?, ?)",
            arrayOf(DownloadStatus.QUEUED.wire, DownloadStatus.DOWNLOADING.wire),
        )
    }

    internal fun safeDownloadFile(rawPath: String?): File? {
        if (rawPath.isNullOrBlank()) return null
        return runCatching {
            val base = downloadDir.canonicalPath + File.separator
            val candidate = File(rawPath)
            if (candidate.canonicalPath.startsWith(base)) candidate else null
        }.getOrNull()
    }

    private fun readAll(): List<DownloadEntry> {
        val result = ArrayList<DownloadEntry>()
        db.readableDatabase.query(
            "downloads",
            null,
            null,
            null,
            null,
            null,
            "created_at DESC",
        ).use { c ->
            while (c.moveToNext()) {
                val storedPath = c.getString(c.getColumnIndexOrThrow("local_path"))
                val safePath = safeDownloadFile(storedPath)?.absolutePath
                result.add(
                    DownloadEntry(
                        id = c.getString(c.getColumnIndexOrThrow("id")),
                        fileName = c.getString(c.getColumnIndexOrThrow("file_name")),
                        mimeType = c.getString(c.getColumnIndexOrThrow("mime_type")),
                        url = c.getString(c.getColumnIndexOrThrow("url")),
                        sourceLabel = c.getString(c.getColumnIndexOrThrow("source_label")),
                        totalBytes = c.getLong(c.getColumnIndexOrThrow("total_bytes")),
                        downloadedBytes = c.getLong(c.getColumnIndexOrThrow("downloaded_bytes")),
                        status = DownloadStatus.parse(c.getString(c.getColumnIndexOrThrow("status"))),
                        error = c.getString(c.getColumnIndexOrThrow("error")),
                        localPath = safePath,
                        contentUri = c.getString(c.getColumnIndexOrThrow("content_uri")),
                        createdAt = c.getLong(c.getColumnIndexOrThrow("created_at")),
                        updatedAt = c.getLong(c.getColumnIndexOrThrow("updated_at")),
                    ),
                )
            }
        }
        return result
    }

    @Synchronized
    private fun upsert(entry: DownloadEntry) {
        val values = ContentValues().apply {
            put("id", entry.id)
            put("file_name", entry.fileName)
            put("mime_type", entry.mimeType)
            put("url", entry.url)
            put("source_label", entry.sourceLabel)
            put("total_bytes", entry.totalBytes)
            put("downloaded_bytes", entry.downloadedBytes)
            put("status", entry.status.wire)
            put("error", entry.error)
            put("local_path", entry.localPath)
            put("content_uri", entry.contentUri)
            put("created_at", entry.createdAt)
            put("updated_at", entry.updatedAt)
        }
        db.writableDatabase.insertWithOnConflict("downloads", null, values, SQLiteDatabase.CONFLICT_REPLACE)
        val cur = mutableEntries.value.toMutableList()
        val idx = cur.indexOfFirst { it.id == entry.id }
        if (idx >= 0) cur[idx] = entry else cur.add(0, entry)
        mutableEntries.value = cur.sortedByDescending { it.createdAt }
    }

    fun enqueue(
        url: String,
        suggestedName: String? = null,
        mimeType: String? = null,
        sourceLabel: String = "",
        size: Long = -1L,
    ): DownloadEntry {
        val allowedOrigin = centerOrigin()
        require(DownloadFileHelper.isSameOriginOrHttps(url, allowedOrigin)) {
            UiText.use_https_or_download_from_the_current
        }
        val safeName = DownloadFileHelper.sanitizeFileName(
            suggestedName ?: url.substringBefore('?').substringAfterLast('/'),
            mimeType,
        )
        val mime = DownloadFileHelper.guessMimeType(safeName, mimeType)
        val now = System.currentTimeMillis()
        val entry = DownloadEntry(
            id = UUID.randomUUID().toString(),
            fileName = safeName,
            mimeType = mime,
            url = url,
            sourceLabel = sourceLabel,
            totalBytes = size,
            status = DownloadStatus.QUEUED,
            localPath = File(downloadDir, "${now}_${safeName}").absolutePath,
            createdAt = now,
            updatedAt = now,
        )
        upsert(entry)
        executor.execute { runDownload(entry.id) }
        return entry
    }

    fun saveBytes(
        bytes: ByteArray,
        suggestedName: String,
        mimeType: String? = null,
        sourceLabel: String = "",
    ): DownloadEntry {
        val safeName = DownloadFileHelper.sanitizeFileName(suggestedName, mimeType)
        val mime = DownloadFileHelper.guessMimeType(safeName, mimeType)
        val now = System.currentTimeMillis()
        if (!downloadDir.isDirectory) downloadDir.mkdirs()
        val target = File(downloadDir, "${now}_${safeName}")
        FileOutputStream(target).use { it.write(bytes) }
        val publicUri = if (exportToPublicDownloads) exportToDownloads(target, safeName, mime) else null
        val entry = DownloadEntry(
            id = UUID.randomUUID().toString(),
            fileName = safeName,
            mimeType = mime,
            url = "local://$safeName",
            sourceLabel = sourceLabel,
            totalBytes = bytes.size.toLong(),
            downloadedBytes = bytes.size.toLong(),
            status = DownloadStatus.COMPLETED,
            localPath = target.absolutePath,
            contentUri = publicUri?.toString(),
            createdAt = now,
            updatedAt = now,
        )
        upsert(entry)
        return entry
    }

    fun pause(id: String) {
        pauseFlags.add(id)
        activeCalls[id]?.cancel()
    }

    fun cancel(id: String) {
        cancelFlags.add(id)
        val call = activeCalls[id]
        if (call != null) {
            call.cancel()
        } else {
            val cur = findById(id) ?: return
            if (cur.status != DownloadStatus.COMPLETED) {
                safeDownloadFile(cur.localPath)?.let { runCatching { it.delete() } }
                upsert(cur.copy(status = DownloadStatus.CANCELLED, error = null, updatedAt = System.currentTimeMillis()))
            }
        }
    }

    fun retry(id: String) {
        val cur = findById(id) ?: return
        if (!cur.canRetry || cur.url.startsWith("local://")) return
        pauseFlags.remove(id)
        cancelFlags.remove(id)
        upsert(cur.copy(status = DownloadStatus.QUEUED, error = null, updatedAt = System.currentTimeMillis()))
        executor.execute { runDownload(id) }
    }

    @Synchronized
    fun delete(id: String, deleteFile: Boolean = true) {
        val cur = findById(id) ?: return
        cancelFlags.add(id)
        activeCalls.remove(id)?.cancel()
        if (deleteFile) {
            safeDownloadFile(cur.localPath)?.let { runCatching { it.delete() } }
            cur.contentUri?.let { uriStr ->
                runCatching { context.contentResolver.delete(Uri.parse(uriStr), null, null) }
            }
        }
        db.writableDatabase.delete("downloads", "id = ?", arrayOf(id))
        mutableEntries.value = mutableEntries.value.filterNot { it.id == id }
    }

    @Synchronized
    fun clearFinished(deleteFiles: Boolean = false) {
        val targets = mutableEntries.value.filter {
            it.status == DownloadStatus.COMPLETED || it.status == DownloadStatus.FAILED || it.status == DownloadStatus.CANCELLED
        }
        for (entry in targets) {
            if (deleteFiles) {
                safeDownloadFile(entry.localPath)?.let { runCatching { it.delete() } }
                entry.contentUri?.let { uriStr ->
                    runCatching { context.contentResolver.delete(Uri.parse(uriStr), null, null) }
                }
            }
            db.writableDatabase.delete("downloads", "id = ?", arrayOf(entry.id))
        }
        val removed = targets.mapTo(HashSet()) { it.id }
        mutableEntries.value = mutableEntries.value.filterNot { it.id in removed }
    }

    fun openUri(entry: DownloadEntry): Uri? {
        entry.contentUri?.let { return runCatching { Uri.parse(it) }.getOrNull() }
        val file = safeDownloadFile(entry.localPath)?.takeIf { it.isFile } ?: return null
        return runCatching {
            FileProvider.getUriForFile(context, "${context.packageName}.files", file)
        }.getOrNull()
    }

    fun buildOpenIntent(entry: DownloadEntry): Intent? {
        val uri = openUri(entry) ?: return null
        return Intent(Intent.ACTION_VIEW)
            .setDataAndType(uri, entry.mimeType)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
    }

    fun buildShareIntent(entry: DownloadEntry): Intent? {
        val uri = openUri(entry) ?: return null
        return Intent(Intent.ACTION_SEND)
            .setType(entry.mimeType)
            .putExtra(Intent.EXTRA_STREAM, uri)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            .let { Intent.createChooser(it, entry.fileName).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) }
    }

    fun totalCompletedBytes(): Long =
        mutableEntries.value.filter { it.status == DownloadStatus.COMPLETED }.sumOf {
            if (it.totalBytes > 0L) it.totalBytes else it.downloadedBytes
        }

    private fun findById(id: String): DownloadEntry? = mutableEntries.value.firstOrNull { it.id == id }

    private fun runDownload(id: String) {
        val startEntry = findById(id) ?: return
        if (cancelFlags.remove(id)) {
            upsert(startEntry.copy(status = DownloadStatus.CANCELLED, error = null, updatedAt = System.currentTimeMillis()))
            return
        }
        pauseFlags.remove(id)
        if (!downloadDir.isDirectory) downloadDir.mkdirs()
        val destFile = safeDownloadFile(startEntry.localPath)
            ?: File(downloadDir, "${startEntry.createdAt}_${DownloadFileHelper.sanitizeFileName(startEntry.fileName, startEntry.mimeType)}")
        val existingBytes = if (destFile.isFile) destFile.length() else 0L
        val origin = centerOrigin()
        val targetOrigin = CenterAddress.parse(startEntry.url)?.origin
        val sameOrigin = origin != null && targetOrigin == origin

        val reqBuilder = Request.Builder().url(startEntry.url).get()
        // Only use the authenticated CookieJar client and Origin header for paired Center same-origin requests.
        if (sameOrigin) {
            reqBuilder.header("Origin", origin!!)
        }
        if (existingBytes > 0L) {
            reqBuilder.header("Range", "bytes=$existingBytes-")
        }

        val client = if (sameOrigin) httpClient() else publicHttpClient()
        val call = client.newCall(reqBuilder.build())
        activeCalls[id] = call
        upsert(
            startEntry.copy(
                status = DownloadStatus.DOWNLOADING,
                localPath = destFile.absolutePath,
                downloadedBytes = existingBytes,
                error = null,
                updatedAt = System.currentTimeMillis(),
            ),
        )

        try {
            val target = if (sameOrigin) TransferTarget.from(call.request().url, centerState()) else null
            if (target != null && startEntry.totalBytes >= RAW_LIMIT) {
                downloadPeer(startEntry, destFile, client, requireNotNull(origin), target)
                return
            }
            call.execute().use { response ->
                if (response.code == 413 && target != null) {
                    response.close()
                    downloadPeer(startEntry, destFile, client, requireNotNull(origin), target)
                    return
                }
                val append = response.code == 206 && existingBytes > 0L
                if (!response.isSuccessful && response.code != 206) {
                    throw IOException("HTTP ${response.code}")
                }
                val body = response.body ?: throw IOException(UiText.empty_response)
                val bodyLen = body.contentLength()
                val totalBytes = when {
                    append && bodyLen > 0L -> existingBytes + bodyLen
                    !append && bodyLen > 0L -> bodyLen
                    else -> startEntry.totalBytes
                }
                val dispositionName = parseContentDispositionName(response.header("Content-Disposition"))
                val finalName = if (dispositionName != null) {
                    DownloadFileHelper.sanitizeFileName(dispositionName, response.header("Content-Type"))
                } else startEntry.fileName
                val finalMime = DownloadFileHelper.guessMimeType(finalName, response.header("Content-Type") ?: startEntry.mimeType)
                var written = if (append) existingBytes else 0L
                var lastEmit = 0L

                FileOutputStream(destFile, append).use { out ->
                    val buffer = ByteArray(16 * 1024)
                    val input = body.byteStream()
                    while (true) {
                        if (pauseFlags.contains(id) || cancelFlags.contains(id)) {
                            throw InterruptedException("stopped")
                        }
                        val read = input.read(buffer)
                        if (read == -1) break
                        out.write(buffer, 0, read)
                        written += read
                        val now = System.currentTimeMillis()
                        if (now - lastEmit >= 150L) {
                            lastEmit = now
                            upsert(
                                startEntry.copy(
                                    fileName = finalName,
                                    mimeType = finalMime,
                                    localPath = destFile.absolutePath,
                                    totalBytes = totalBytes,
                                    downloadedBytes = written,
                                    status = DownloadStatus.DOWNLOADING,
                                    error = null,
                                    updatedAt = now,
                                ),
                            )
                        }
                    }
                    out.flush()
                }
                val publicUri = if (exportToPublicDownloads) exportToDownloads(destFile, finalName, finalMime) else null
                val doneAt = System.currentTimeMillis()
                upsert(
                    startEntry.copy(
                        fileName = finalName,
                        mimeType = finalMime,
                        localPath = destFile.absolutePath,
                        contentUri = publicUri?.toString(),
                        totalBytes = if (totalBytes > 0L) totalBytes else written,
                        downloadedBytes = written,
                        status = DownloadStatus.COMPLETED,
                        error = null,
                        updatedAt = doneAt,
                    ),
                )
            }
        } catch (failure: Exception) {
            val now = System.currentTimeMillis()
            val curLen = if (destFile.isFile) destFile.length() else 0L
            when {
                cancelFlags.remove(id) -> {
                    runCatching { destFile.delete() }
                    upsert(
                        startEntry.copy(
                            status = DownloadStatus.CANCELLED,
                            downloadedBytes = 0L,
                            error = null,
                            updatedAt = now,
                        ),
                    )
                }
                pauseFlags.remove(id) -> {
                    upsert(
                        startEntry.copy(
                            status = DownloadStatus.PAUSED,
                            downloadedBytes = curLen,
                            error = null,
                            updatedAt = now,
                        ),
                    )
                }
                else -> {
                    val last = findById(id) ?: startEntry
                    if (last.status != DownloadStatus.COMPLETED) {
                        upsert(
                            last.copy(
                                status = DownloadStatus.FAILED,
                                downloadedBytes = curLen,
                                error = (failure as? TransferFailure)?.message ?: UiText.download_failed_check_the_network_and_sign,
                                updatedAt = now,
                            ),
                        )
                    }
                }
            }
        } finally {
            activeCalls.remove(id)
        }
    }

    private fun downloadPeer(entry: DownloadEntry, file: File, client: OkHttpClient, origin: String, target: TransferTarget) {
        val id = entry.id
        fun checkActive() {
            if (id in pauseFlags || id in cancelFlags || centerOrigin() != origin || executor.isShutdown)
                throw InterruptedException("stopped")
        }
        // A new transfer has its own running hash and must start at offset zero.
        val transfer = PeerDownload(context, client, origin, target, dial, ::checkActive)
        var last = 0L
        val size = transfer.save(file) { written, total ->
            val now = System.currentTimeMillis()
            if (now - last >= 150L) {
                last = now
                upsert(entry.copy(status = DownloadStatus.DOWNLOADING, localPath = file.absolutePath,
                    totalBytes = total, downloadedBytes = written, updatedAt = now, error = null))
            }
        }
        checkActive()
        val uri = if (exportToPublicDownloads) exportToDownloads(file, entry.fileName, entry.mimeType) else null
        upsert(entry.copy(status = DownloadStatus.COMPLETED, localPath = file.absolutePath,
            contentUri = uri?.toString(), totalBytes = size, downloadedBytes = size,
            updatedAt = System.currentTimeMillis(), error = null))
    }

    private fun exportToDownloads(source: File, fileName: String, mimeType: String): Uri? {
        if (Build.VERSION.SDK_INT < 29) return null
        return runCatching {
            val values = ContentValues().apply {
                put(MediaStore.Downloads.DISPLAY_NAME, fileName)
                put(MediaStore.Downloads.MIME_TYPE, mimeType)
                put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/Yoke")
                put(MediaStore.Downloads.IS_PENDING, 1)
            }
            val resolver = context.contentResolver
            val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: return null
            try {
                resolver.openOutputStream(uri)?.use { out ->
                    source.inputStream().use { input -> input.copyTo(out) }
                } ?: throw IOException("cannot open MediaStore output")
                values.clear()
                values.put(MediaStore.Downloads.IS_PENDING, 0)
                resolver.update(uri, values, null, null)
                uri
            } catch (e: Exception) {
                resolver.delete(uri, null, null)
                throw e
            }
        }.getOrNull()
    }

    private fun parseContentDispositionName(header: String?): String? {
        if (header.isNullOrBlank()) return null
        val utf8Match = Regex("filename\\*\\s*=\\s*UTF-8''([^;]+)", RegexOption.IGNORE_CASE).find(header)
        if (utf8Match != null) {
            return runCatching { java.net.URLDecoder.decode(utf8Match.groupValues[1].trim(), "UTF-8") }.getOrNull()
        }
        val plainMatch = Regex("filename\\s*=\\s*\"?([^\";]+)\"?", RegexOption.IGNORE_CASE).find(header)
        return plainMatch?.groupValues?.get(1)?.trim()
    }

    fun close() {
        activeCalls.values.forEach { it.cancel() }
        executor.shutdownNow()
        db.close()
    }
}
