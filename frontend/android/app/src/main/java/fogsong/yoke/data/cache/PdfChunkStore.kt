package fogsong.yoke.data.cache

import android.content.Context
import android.os.Handler
import android.os.HandlerThread
import android.os.ParcelFileDescriptor
import android.os.ProxyFileDescriptorCallback
import android.os.storage.StorageManager
import android.system.ErrnoException
import android.system.OsConstants
import java.io.Closeable
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONArray
import org.json.JSONObject

internal data class PdfCacheProgress(
    val cachedBytes: Long,
    val totalBytes: Long,
    val complete: Boolean,
)

internal class PdfDocumentChangedException : IOException("PDF changed on disk")

/**
 * Sparse 64 KB disk chunk cache backed by HTTP Range requests and ETag validation.
 * Supports both Android `StorageManager.openProxyFileDescriptor` (for zero-copy
 * on-demand `PdfRenderer`) and PDFBox `RandomAccessRead` (for outline/text extraction).
 */
internal class PdfChunkStore(
    private val cacheRoot: File,
    private val url: String,
    private val docKey: String,
    private val origin: String,
    private val httpClient: OkHttpClient,
    val chunkSize: Int = DEFAULT_CHUNK_SIZE,
    private val maxTotalBytes: Long = DEFAULT_MAX_TOTAL_BYTES,
    private val onProgress: ((PdfCacheProgress) -> Unit)? = null,
) : Closeable {
    private val lock = Any()
    private val docDir = File(cacheRoot, sha256Hex(docKey))
    private val metaFile = File(docDir, "meta.json")
    private val cachedIndices = LinkedHashSet<Int>()
    private val closed = AtomicBoolean(false)

    @Volatile var totalSize: Long = 0L
        private set
    @Volatile var etag: String = ""
        private set
    @Volatile var supportsRange: Boolean = false
        private set
    @Volatile var cachedBytes: Long = 0L
        private set

    private var proxyThread: HandlerThread? = null
    private var materializedTemp: File? = null

    fun open(): PdfCacheProgress {
        synchronized(lock) {
            docDir.mkdirs()
            val probeEnd = (chunkSize - 1).toLong()
            val req = Request.Builder()
                .url(url)
                .header("Origin", origin)
                .header("Range", "bytes=0-$probeEnd")
                .get()
                .build()
            httpClient.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) throw IOException("HTTP ${resp.code}")
                val headerEtag = resp.header("ETag").orEmpty()
                val body = resp.body ?: throw IOException("Empty PDF response")
                val bytes = body.bytes()
                if (resp.code == 206) {
                    val total = parseContentRangeTotal(resp.header("Content-Range"))
                        ?: resp.header("X-File-Size")?.toLongOrNull()
                        ?: throw IOException("Missing Content-Range total")
                    val resolvedEtag = headerEtag.ifEmpty { "size-$total" }
                    prepareLocked(resolvedEtag, total)
                    supportsRange = true
                    storeBytesLocked(0L, bytes)
                } else {
                    val total = bytes.size.toLong()
                    val resolvedEtag = headerEtag.ifEmpty { "size-$total" }
                    prepareLocked(resolvedEtag, total)
                    supportsRange = false
                    storeBytesLocked(0L, bytes)
                }
            }
            val progress = progressLocked()
            onProgress?.invoke(progress)
            return progress
        }
    }

    fun readAt(offset: Long, buffer: ByteArray, dstOffset: Int, length: Int): Int {
        if (closed.get() || length <= 0) return 0
        if (offset < 0L || offset >= totalSize) return 0
        val toRead = minOf(length.toLong(), totalSize - offset).toInt()
        val firstChunk = (offset / chunkSize).toInt()
        val lastChunk = ((offset + toRead - 1L) / chunkSize).toInt()
        val missing = ArrayList<Int>()
        synchronized(lock) {
            for (idx in firstChunk..lastChunk) {
                if (!cachedIndices.contains(idx) || !chunkFile(idx).isFile) {
                    cachedIndices.remove(idx)
                    missing.add(idx)
                }
            }
        }
        if (missing.isNotEmpty()) {
            val spans = coalesceSpans(missing, totalSize, chunkSize)
            for ((start, end) in spans) {
                fetchSpan(start, end)
            }
        }
        var copied = 0
        synchronized(lock) {
            for (idx in firstChunk..lastChunk) {
                val file = chunkFile(idx)
                if (!file.isFile) throw IOException("Missing cached PDF chunk $idx")
                val chunkBytes = file.readBytes()
                val chunkStart = idx.toLong() * chunkSize
                val copyStart = maxOf(offset, chunkStart)
                val copyEnd = minOf(offset + toRead, chunkStart + chunkBytes.size)
                val count = (copyEnd - copyStart).toInt()
                if (count > 0) {
                    System.arraycopy(
                        chunkBytes,
                        (copyStart - chunkStart).toInt(),
                        buffer,
                        dstOffset + (copyStart - offset).toInt(),
                        count,
                    )
                    copied += count
                }
            }
        }
        return copied
    }

    fun openPdfFileDescriptor(context: Context): ParcelFileDescriptor {
        val storage = runCatching { context.getSystemService(StorageManager::class.java) }.getOrNull()
        if (storage != null && supportsRange && totalSize > 0L) {
            val thread = HandlerThread("yoke-pdf-proxy-${System.nanoTime()}").apply { start() }
            proxyThread = thread
            val handler = Handler(thread.looper)
            val callback = object : ProxyFileDescriptorCallback() {
                override fun onGetSize(): Long = totalSize
                override fun onRead(offset: Long, size: Int, data: ByteArray): Int {
                    return try {
                        readAt(offset, data, 0, size)
                    } catch (e: IOException) {
                        throw ErrnoException("onRead", OsConstants.EIO, e)
                    }
                }
                override fun onRelease() {
                    // Closed alongside PdfChunkStore.
                }
            }
            val pfd = runCatching {
                storage.openProxyFileDescriptor(ParcelFileDescriptor.MODE_READ_ONLY, callback, handler)
            }.getOrNull()
            if (pfd != null) return pfd
            thread.quitSafely()
            proxyThread = null
        }
        // Fallback when StorageManager proxy descriptors are unavailable (e.g. legacy 200 or unit tests).
        val temp = File(docDir, "materialized.pdf")
        materializeTo(temp)
        materializedTemp = temp
        return ParcelFileDescriptor.open(temp, ParcelFileDescriptor.MODE_READ_ONLY)
    }

    fun openRandomAccessRead(): com.tom_roush.pdfbox.io.RandomAccessRead = ChunkRandomAccessRead(this)

    fun materializeTo(destination: File) {
        val buf = ByteArray(chunkSize)
        FileOutputStream(destination).use { out ->
            var pos = 0L
            while (pos < totalSize) {
                val n = readAt(pos, buf, 0, buf.size)
                if (n <= 0) break
                out.write(buf, 0, n)
                pos += n
            }
        }
    }

    override fun close() {
        if (!closed.compareAndSet(false, true)) return
        proxyThread?.quitSafely()
        proxyThread = null
        materializedTemp?.delete()
        materializedTemp = null
    }

    private fun fetchSpan(start: Long, end: Long) {
        if (closed.get()) throw IOException("PDF store closed")
        val req = Request.Builder()
            .url(url)
            .header("Origin", origin)
            .header("Range", "bytes=$start-$end")
            .get()
            .build()
        httpClient.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) throw IOException("HTTP ${resp.code}")
            val resEtag = resp.header("ETag")
            val currentEtag = etag
            if (currentEtag.startsWith("W/") && !resEtag.isNullOrEmpty() && resEtag != currentEtag) {
                throw PdfDocumentChangedException()
            }
            val bytes = resp.body?.bytes() ?: throw IOException("Empty PDF range response")
            val baseOffset = if (resp.code == 206) start else 0L
            val reportedTotal = parseContentRangeTotal(resp.header("Content-Range")) ?: totalSize
            if (reportedTotal != totalSize) throw PdfDocumentChangedException()
            synchronized(lock) {
                storeBytesLocked(baseOffset, bytes)
                val progress = progressLocked()
                onProgress?.invoke(progress)
            }
        }
    }

    private fun prepareLocked(newEtag: String, newSize: Long) {
        val existing = readMeta(metaFile)
        if (
            existing != null &&
            existing.optString("etag") == newEtag &&
            existing.optLong("size", -1L) == newSize &&
            existing.optInt("chunkSize", -1) == chunkSize
        ) {
            etag = newEtag
            totalSize = newSize
            cachedIndices.clear()
            val arr = existing.optJSONArray("chunks") ?: JSONArray()
            var total = 0L
            for (i in 0 until arr.length()) {
                val idx = arr.getInt(i)
                val file = chunkFile(idx)
                if (file.isFile) {
                    cachedIndices.add(idx)
                    total += file.length()
                }
            }
            cachedBytes = minOf(newSize, total)
            saveMetaLocked()
            return
        }
        // Document changed or uncached: wipe stale chunks cleanly.
        docDir.listFiles()?.forEach { file ->
            if (file.name.startsWith("chunk_") || file.name == "materialized.pdf") {
                file.delete()
            }
        }
        cachedIndices.clear()
        cachedBytes = 0L
        etag = newEtag
        totalSize = newSize
        saveMetaLocked()
    }

    private fun storeBytesLocked(baseOffset: Long, data: ByteArray) {
        var offset = 0
        var changed = false
        while (offset < data.size) {
            val absStart = baseOffset + offset
            val idx = (absStart / chunkSize).toInt()
            val chunkStart = idx.toLong() * chunkSize
            val expectedLen = minOf(chunkSize.toLong(), totalSize - chunkStart).toInt()
            val availEnd = minOf(data.size.toLong(), chunkStart + expectedLen - baseOffset).toInt()
            if (absStart == chunkStart && availEnd - offset == expectedLen && !cachedIndices.contains(idx)) {
                val tmp = File(docDir, "chunk_$idx.tmp")
                val target = chunkFile(idx)
                FileOutputStream(tmp).use { it.write(data, offset, expectedLen) }
                if (!tmp.renameTo(target)) {
                    target.delete()
                    tmp.renameTo(target)
                }
                cachedIndices.add(idx)
                cachedBytes = minOf(totalSize, cachedBytes + expectedLen)
                changed = true
            }
            offset = if (availEnd > offset) availEnd else offset + chunkSize
        }
        if (changed) {
            saveMetaLocked()
            evictOtherDocsLocked()
        }
    }

    private fun saveMetaLocked() {
        val json = JSONObject()
            .put("docKey", docKey)
            .put("etag", etag)
            .put("size", totalSize)
            .put("chunkSize", chunkSize)
            .put("cachedBytes", cachedBytes)
            .put("lastAccessAt", System.currentTimeMillis())
            .put("chunks", JSONArray(cachedIndices.sorted()))
        val tmp = File(docDir, "meta.tmp")
        tmp.writeText(json.toString(), Charsets.UTF_8)
        if (!tmp.renameTo(metaFile)) {
            metaFile.delete()
            tmp.renameTo(metaFile)
        }
    }

    private fun evictOtherDocsLocked() {
        val dirs = cacheRoot.listFiles()?.filter { it.isDirectory } ?: return
        data class Entry(val dir: File, val bytes: Long, val lastAccess: Long)
        val entries = dirs.mapNotNull { dir ->
            val meta = readMeta(File(dir, "meta.json")) ?: return@mapNotNull null
            Entry(dir, meta.optLong("cachedBytes", 0L), meta.optLong("lastAccessAt", 0L))
        }
        var total = entries.sumOf { it.bytes }
        if (total <= maxTotalBytes) return
        val victims = entries
            .filter { it.dir.canonicalPath != docDir.canonicalPath }
            .sortedBy { it.lastAccess }
        for (victim in victims) {
            if (total <= maxTotalBytes) break
            victim.dir.deleteRecursively()
            total -= victim.bytes
        }
    }

    private fun progressLocked() = PdfCacheProgress(
        cachedBytes = cachedBytes,
        totalBytes = totalSize,
        complete = totalSize <= 0L || cachedBytes >= totalSize,
    )

    private fun chunkFile(idx: Int) = File(docDir, "chunk_$idx.bin")

    private fun readMeta(file: File): JSONObject? =
        if (!file.isFile) null else runCatching { JSONObject(file.readText(Charsets.UTF_8)) }.getOrNull()

    private class ChunkRandomAccessRead(
        private val store: PdfChunkStore,
    ) : com.tom_roush.pdfbox.io.RandomAccessRead {
        private var pos = 0L
        private var isClosedFlag = false
        private val oneByte = ByteArray(1)

        override fun read(): Int {
            if (isClosedFlag || pos >= store.totalSize) return -1
            val n = store.readAt(pos, oneByte, 0, 1)
            if (n <= 0) return -1
            pos += n
            return oneByte[0].toInt() and 0xFF
        }

        override fun read(b: ByteArray): Int = read(b, 0, b.size)

        override fun read(b: ByteArray, offset: Int, length: Int): Int {
            if (isClosedFlag) throw IOException("Closed")
            if (pos >= store.totalSize) return -1
            val n = store.readAt(pos, b, offset, length)
            if (n <= 0) return -1
            pos += n
            return n
        }

        override fun getPosition(): Long = pos

        override fun seek(position: Long) {
            if (isClosedFlag) throw IOException("Closed")
            pos = position.coerceIn(0L, store.totalSize)
        }

        override fun length(): Long = store.totalSize

        override fun isClosed(): Boolean = isClosedFlag

        override fun rewind(bytes: Int) {
            seek(pos - bytes)
        }

        override fun readFully(length: Int): ByteArray {
            val out = ByteArray(length)
            var total = 0
            while (total < length) {
                val n = read(out, total, length - total)
                if (n < 0) throw IOException("Unexpected EOF")
                total += n
            }
            return out
        }

        override fun peek(): Int {
            val saved = pos
            val next = read()
            pos = saved
            return next
        }

        override fun isEOF(): Boolean = pos >= store.totalSize

        override fun available(): Int = (store.totalSize - pos).coerceIn(0L, Int.MAX_VALUE.toLong()).toInt()

        override fun close() {
            isClosedFlag = true
        }
    }

    companion object {
        const val DEFAULT_CHUNK_SIZE = 64 * 1024
        const val DEFAULT_MAX_SPAN_BYTES = 1024 * 1024
        const val DEFAULT_MAX_TOTAL_BYTES = 128L * 1024L * 1024L

        fun cacheDir(context: Context): File = File(context.cacheDir, "pdf_study_cache")

        fun parseContentRangeTotal(header: String?): Long? {
            if (header == null) return null
            val match = Regex("""^bytes\s+\d+-\d+/(\d+)$""", RegexOption.IGNORE_CASE).matchEntire(header.trim())
            return match?.groupValues?.get(1)?.toLongOrNull()
        }

        fun coalesceSpans(
            missingIndices: List<Int>,
            totalSize: Long,
            chunkSize: Int = DEFAULT_CHUNK_SIZE,
            maxSpanBytes: Int = DEFAULT_MAX_SPAN_BYTES,
        ): List<Pair<Long, Long>> {
            if (missingIndices.isEmpty()) return emptyList()
            val sorted = missingIndices.distinct().sorted()
            val maxChunks = maxOf(1, maxSpanBytes / chunkSize)
            val spans = ArrayList<Pair<Long, Long>>()
            var runStart = sorted[0]
            var runEnd = sorted[0]
            for (i in 1 until sorted.size) {
                val idx = sorted[i]
                if (idx == runEnd + 1 && (idx - runStart + 1) <= maxChunks) {
                    runEnd = idx
                } else {
                    spans.add(
                        runStart.toLong() * chunkSize to minOf(totalSize - 1L, (runEnd + 1L) * chunkSize - 1L),
                    )
                    runStart = idx
                    runEnd = idx
                }
            }
            spans.add(
                runStart.toLong() * chunkSize to minOf(totalSize - 1L, (runEnd + 1L) * chunkSize - 1L),
            )
            return spans
        }

        private fun sha256Hex(value: String): String {
            val digest = MessageDigest.getInstance("SHA-256").digest(value.toByteArray(Charsets.UTF_8))
            return digest.joinToString("") { "%02x".format(it) }
        }
    }
}
