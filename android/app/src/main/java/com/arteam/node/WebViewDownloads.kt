package com.arteam.node

import android.app.Activity
import android.app.DownloadManager
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.webkit.CookieManager
import android.webkit.MimeTypeMap
import android.webkit.URLUtil
import android.webkit.WebChromeClient
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.OutputStream
import java.net.URLDecoder
import java.util.Base64
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

internal object WebViewFileHelper {
    private val EXTENSION_MIME = mapOf(
        "png" to "image/png",
        "jpg" to "image/jpeg",
        "jpeg" to "image/jpeg",
        "gif" to "image/gif",
        "webp" to "image/webp",
        "svg" to "image/svg+xml",
        "pdf" to "application/pdf",
        "txt" to "text/plain",
        "md" to "text/markdown",
        "json" to "application/json",
        "csv" to "text/csv",
        "zip" to "application/zip",
        "mp4" to "video/mp4",
        "mp3" to "audio/mpeg",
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

    fun normalizeAcceptTypes(acceptTypes: Array<String>?): List<String> {
        if (acceptTypes == null) return emptyList()
        val result = linkedSetOf<String>()
        for (entry in acceptTypes) {
            for (token in entry.split(',')) {
                val trimmed = token.trim().lowercase(Locale.ROOT)
                if (trimmed.isEmpty()) continue
                if (trimmed == "*/*") return emptyList()
                val mime = if (trimmed.startsWith(".")) {
                    val ext = trimmed.removePrefix(".")
                    MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext) ?: EXTENSION_MIME[ext]
                } else if ('/' in trimmed) {
                    trimmed
                } else null
                if (!mime.isNullOrBlank()) result.add(mime)
            }
        }
        return result.toList()
    }

    fun buildFileChooserIntent(acceptTypes: Array<String>?, mode: Int): Intent {
        val mimes = normalizeAcceptTypes(acceptTypes)
        val intent = Intent(Intent.ACTION_GET_CONTENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            when (mimes.size) {
                0 -> type = "*/*"
                1 -> type = mimes[0]
                else -> {
                    type = "*/*"
                    putExtra(Intent.EXTRA_MIME_TYPES, mimes.toTypedArray())
                }
            }
            if (mode == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE) {
                putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
            }
        }
        return intent
    }

    fun parseFileChooserResult(resultCode: Int, data: Intent?): Array<Uri>? {
        if (resultCode != Activity.RESULT_OK || data == null) return null
        val clip = data.clipData
        if (clip != null && clip.itemCount > 0) {
            val uris = ArrayList<Uri>(clip.itemCount)
            for (i in 0 until clip.itemCount) {
                clip.getItemAt(i)?.uri?.let(uris::add)
            }
            return uris.takeIf { it.isNotEmpty() }?.toTypedArray()
        }
        val single = data.data
        return if (single != null) arrayOf(single) else null
    }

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
            MIME_EXTENSION[it] ?: MimeTypeMap.getSingleton().getExtensionFromMimeType(it)
        }
        return if (!ext.isNullOrBlank()) "$base.$ext" else base
    }

    fun isAllowedDownload(url: String, pageUrl: String?, allowedOrigin: String): Boolean {
        val currentOrigin = pageUrl?.let(CenterAddress::parse)?.origin ?: return false
        if (currentOrigin != allowedOrigin) return false
        return when {
            url.startsWith("http://", ignoreCase = true) || url.startsWith("https://", ignoreCase = true) -> {
                CenterAddress.parse(url)?.origin == allowedOrigin
            }
            url.startsWith("blob:", ignoreCase = true) -> {
                val inner = url.substring(5)
                inner.lowercase(Locale.ROOT).startsWith("${allowedOrigin.lowercase(Locale.ROOT)}/") &&
                    CenterAddress.parse(inner)?.origin == allowedOrigin
            }
            url.startsWith("data:", ignoreCase = true) -> true
            else -> false
        }
    }

    fun parseDataUrl(url: String, maxBytes: Int = 32 * 1024 * 1024): Pair<String, ByteArray> {
        require(url.startsWith("data:", ignoreCase = true)) { "Not a data URL" }
        val comma = url.indexOf(',')
        require(comma > 4) { "Invalid data URL" }
        val meta = url.substring(5, comma)
        val payload = url.substring(comma + 1)
        val parts = meta.split(';').filter { it.isNotBlank() }
        val isBase64 = parts.any { it.equals("base64", ignoreCase = true) }
        val mime = parts.firstOrNull { !it.equals("base64", ignoreCase = true) && '=' !in it }
            ?.lowercase(Locale.ROOT)
            ?.takeIf { '/' in it }
            ?: "application/octet-stream"
        val bytes = if (isBase64) {
            val compact = payload.replace(Regex("\\s+"), "")
            require((compact.length * 3L) / 4L <= maxBytes) { "File exceeds download limit" }
            Base64.getDecoder().decode(compact)
        } else {
            val decoded = URLDecoder.decode(payload, "UTF-8").toByteArray(Charsets.UTF_8)
            require(decoded.size <= maxBytes) { "File exceeds download limit" }
            decoded
        }
        require(bytes.size <= maxBytes) { "File exceeds download limit" }
        return mime to bytes
    }
}

internal class WebViewDownloadManager(
    private val context: Context,
    private val onStatus: (String) -> Unit,
) : AutoCloseable {
    private class PendingBlob(
        val id: String,
        val fileName: String,
        val mimeType: String,
        val tempFile: File,
        val output: FileOutputStream,
        var bytes: Long = 0,
    )

    private val worker: ExecutorService = Executors.newSingleThreadExecutor()
    private val active = ConcurrentHashMap<String, PendingBlob>()

    fun handleDownload(
        url: String,
        userAgent: String?,
        contentDisposition: String?,
        mimeType: String?,
        pageUrl: String?,
        allowedOrigin: String,
        requestBlobFetch: (String, String, String) -> Unit,
    ): Boolean {
        if (!WebViewFileHelper.isAllowedDownload(url, pageUrl, allowedOrigin)) {
            onStatus("已拦截非当前 Center 同源的下载请求")
            return false
        }
        val guessed = runCatching { URLUtil.guessFileName(url, contentDisposition, mimeType) }.getOrNull()
        val fileName = WebViewFileHelper.sanitizeFileName(guessed, mimeType)
        val cleanMime = mimeType?.substringBefore(';')?.trim()?.ifBlank { null } ?: "application/octet-stream"
        when {
            url.startsWith("http://", ignoreCase = true) || url.startsWith("https://", ignoreCase = true) -> {
                enqueueHttpDownload(url, userAgent, fileName, cleanMime)
            }
            url.startsWith("data:", ignoreCase = true) -> {
                worker.execute {
                    val result = runCatching {
                        val (dataMime, bytes) = WebViewFileHelper.parseDataUrl(url)
                        val finalName = WebViewFileHelper.sanitizeFileName(guessed, dataMime)
                        saveToDownloads(finalName, dataMime) { it.write(bytes) }
                    }
                    result.onSuccess { onStatus("已保存到下载：$it") }
                        .onFailure { onStatus("保存下载失败：${it.message ?: "无法写入文件"}") }
                }
            }
            url.startsWith("blob:", ignoreCase = true) -> {
                requestBlobFetch(url, fileName, cleanMime)
            }
            else -> {
                onStatus("暂不支持此下载链接")
                return false
            }
        }
        return true
    }

    private fun enqueueHttpDownload(url: String, userAgent: String?, fileName: String, mimeType: String) {
        runCatching {
            val manager = requireNotNull(context.getSystemService(DownloadManager::class.java)) {
                "系统下载服务不可用"
            }
            val request = DownloadManager.Request(Uri.parse(url)).apply {
                setTitle(fileName)
                setDescription("Arteam 下载")
                setMimeType(mimeType)
                setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, fileName)
                val cookies = runCatching { CookieManager.getInstance().getCookie(url) }.getOrNull()
                if (!cookies.isNullOrBlank()) addRequestHeader("Cookie", cookies)
                if (!userAgent.isNullOrBlank()) addRequestHeader("User-Agent", userAgent)
            }
            manager.enqueue(request)
            onStatus("开始下载：$fileName")
        }.onFailure {
            onStatus("无法启动下载：${it.message ?: "请检查存储权限"}")
        }
    }

    fun startBlob(id: String, rawFileName: String?, mimeType: String?) {
        if (id.isBlank() || id.length > 64 || active.size >= 4) return
        worker.execute {
            runCatching {
                val cleanMime = mimeType?.substringBefore(';')?.trim()?.ifBlank { null } ?: "application/octet-stream"
                val fileName = WebViewFileHelper.sanitizeFileName(rawFileName, cleanMime)
                val dir = File(context.cacheDir, "downloads").apply { mkdirs() }
                val temp = File.createTempFile("blob-", ".tmp", dir)
                val stream = FileOutputStream(temp)
                active.put(id, PendingBlob(id, fileName, cleanMime, temp, stream))?.let(::cleanup)
            }.onFailure {
                onStatus("无法准备文件下载")
            }
        }
    }

    fun appendBlobChunk(id: String, base64Chunk: String) {
        worker.execute {
            val entry = active[id] ?: return@execute
            runCatching {
                val bytes = Base64.getDecoder().decode(base64Chunk)
                check(entry.bytes + bytes.size <= MAX_BLOB_BYTES) { "文件超过 50 MB 下载限制" }
                entry.output.write(bytes)
                entry.bytes += bytes.size
            }.onFailure { err ->
                active.remove(id)?.let(::cleanup)
                onStatus("保存下载失败：${err.message ?: "数据异常"}")
            }
        }
    }

    fun finishBlob(id: String) {
        worker.execute {
            val entry = active.remove(id) ?: return@execute
            val result = runCatching {
                entry.output.flush()
                entry.output.close()
                saveToDownloads(entry.fileName, entry.mimeType) { out ->
                    entry.tempFile.inputStream().use { input -> input.copyTo(out) }
                }
            }
            runCatching { entry.tempFile.delete() }
            result.onSuccess { onStatus("已保存到下载：$it") }
                .onFailure { onStatus("保存下载失败：${it.message ?: "无法写入下载目录"}") }
        }
    }

    fun abortBlob(id: String) {
        worker.execute {
            active.remove(id)?.let(::cleanup)
        }
    }

    internal fun saveToDownloads(fileName: String, mimeType: String, writer: (OutputStream) -> Unit): String {
        val safeName = WebViewFileHelper.sanitizeFileName(fileName, mimeType)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val resolver = context.contentResolver
            val values = ContentValues().apply {
                put(MediaStore.Downloads.DISPLAY_NAME, safeName)
                put(MediaStore.Downloads.MIME_TYPE, mimeType)
                put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
                put(MediaStore.Downloads.IS_PENDING, 1)
            }
            val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                ?: throw IOException("无法在下载目录创建文件")
            try {
                resolver.openOutputStream(uri)?.use(writer) ?: throw IOException("无法打开下载输出流")
                val done = ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }
                resolver.update(uri, done, null, null)
                return safeName
            } catch (error: Exception) {
                runCatching { resolver.delete(uri, null, null) }
                throw error
            }
        } else {
            @Suppress("DEPRECATION")
            val dir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
                ?.takeIf { it.isDirectory || it.mkdirs() }
                ?: context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS)
                ?: throw IOException("下载目录不可用")
            val target = uniqueFile(dir, safeName)
            FileOutputStream(target).use(writer)
            return target.name
        }
    }

    private fun uniqueFile(dir: File, name: String): File {
        var candidate = File(dir, name)
        if (!candidate.exists()) return candidate
        val dot = name.lastIndexOf('.')
        val stem = if (dot > 0) name.substring(0, dot) else name
        val ext = if (dot > 0) name.substring(dot) else ""
        for (i in 1..999) {
            candidate = File(dir, "$stem ($i)$ext")
            if (!candidate.exists()) return candidate
        }
        return File(dir, "$stem-${System.currentTimeMillis()}$ext")
    }

    private fun cleanup(entry: PendingBlob) {
        runCatching { entry.output.close() }
        runCatching { entry.tempFile.delete() }
    }

    override fun close() {
        worker.execute {
            active.values.toList().forEach(::cleanup)
            active.clear()
        }
        worker.shutdown()
    }

    companion object {
        const val MAX_BLOB_BYTES = 50L * 1024 * 1024
    }
}
