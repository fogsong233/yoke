package fogsong.yoke.data.cache

import fogsong.yoke.data.model.FileDiff
import fogsong.yoke.data.model.FileViewResult
import fogsong.yoke.data.model.GitChangesResult
import fogsong.yoke.data.model.SharedFile

internal data class CachedValue<T>(
    val value: T,
    val fetchedAtMs: Long,
) {
    fun isFresh(nowMs: Long, ttlMs: Long): Boolean = (nowMs - fetchedAtMs) < ttlMs
}

internal data class FileCacheKey(
    val rootId: String,
    val path: String,
    val isProject: Boolean,
    val sharedKey: String?,
)

internal data class FileDiffCacheKey(
    val workspaceId: String,
    val path: String,
    val against: String,
    val status: String,
)

/**
 * Bounded, thread-safe in-memory LRU cache for workspace files, directory listings,
 * git change lists, unified diffs, and raw PDFs.
 *
 * Designed for 0 ms instant re-display across drawer close/open, conversation switching,
 * and stage tab reopen, paired with stale-while-revalidate refresh and automatic git
 * invalidation on `workspace_git_update`.
 */
internal class WorkspaceContentCache(
    private val clockMs: () -> Long = { System.currentTimeMillis() },
    val fileTtlMs: Long = DEFAULT_FILE_TTL_MS,
    val diffListTtlMs: Long = DEFAULT_DIFF_LIST_TTL_MS,
    val fileDiffTtlMs: Long = DEFAULT_FILE_DIFF_TTL_MS,
    private val maxFileEntries: Int = 120,
    private val maxFileTextChars: Int = 4 * 1024 * 1024,
    private val maxDiffListEntries: Int = 32,
    private val maxFileDiffEntries: Int = 64,
    private val maxFileDiffChars: Int = 2 * 1024 * 1024,
    private val maxPdfEntries: Int = 6,
    private val maxPdfBytes: Int = 12 * 1024 * 1024,
) {
    private val lock = Any()

    private val files = object : LinkedHashMap<FileCacheKey, CachedValue<FileViewResult>>(32, 0.75f, true) {}
    private var fileTextChars = 0

    private val diffLists = object : LinkedHashMap<String, CachedValue<GitChangesResult>>(16, 0.75f, true) {}

    private val fileDiffs = object : LinkedHashMap<FileDiffCacheKey, CachedValue<FileDiff>>(32, 0.75f, true) {}
    private var fileDiffChars = 0

    private val pdfs = object : LinkedHashMap<String, CachedValue<ByteArray>>(8, 0.75f, true) {}
    private var pdfTotalBytes = 0

    fun fileKey(rootId: String, path: String, isProject: Boolean = false, shared: SharedFile? = null): FileCacheKey =
        FileCacheKey(
            rootId = rootId,
            path = normalizePath(path),
            isProject = isProject,
            sharedKey = shared?.query(),
        )

    fun peekFile(
        rootId: String,
        path: String,
        isProject: Boolean = false,
        shared: SharedFile? = null,
    ): CachedValue<FileViewResult>? = synchronized(lock) {
        files[fileKey(rootId, path, isProject, shared)]
    }

    fun isFileFresh(entry: CachedValue<FileViewResult>?): Boolean =
        entry != null && entry.isFresh(clockMs(), fileTtlMs)

    fun putFile(
        rootId: String,
        path: String,
        result: FileViewResult,
        isProject: Boolean = false,
        shared: SharedFile? = null,
    ) {
        if (result.error != null) return
        val key = fileKey(rootId, path, isProject, shared)
        val weight = estimateFileChars(result)
        synchronized(lock) {
            files.remove(key)?.let { fileTextChars -= estimateFileChars(it.value) }
            files[key] = CachedValue(result, clockMs())
            fileTextChars += weight
            val it = files.entries.iterator()
            while (it.hasNext() && (files.size > maxFileEntries || (files.size > 1 && fileTextChars > maxFileTextChars))) {
                val eldest = it.next()
                fileTextChars -= estimateFileChars(eldest.value.value)
                it.remove()
            }
            if (fileTextChars < 0) fileTextChars = 0
        }
    }

    fun peekDiffList(workspaceId: String): CachedValue<GitChangesResult>? = synchronized(lock) {
        diffLists[workspaceId]
    }

    fun isDiffListFresh(entry: CachedValue<GitChangesResult>?): Boolean =
        entry != null && entry.isFresh(clockMs(), diffListTtlMs)

    fun putDiffList(workspaceId: String, result: GitChangesResult) {
        synchronized(lock) {
            diffLists[workspaceId] = CachedValue(result, clockMs())
            val it = diffLists.entries.iterator()
            while (it.hasNext() && diffLists.size > maxDiffListEntries) {
                it.next()
                it.remove()
            }
        }
    }

    fun peekFileDiff(workspaceId: String, path: String, against: String, status: String): CachedValue<FileDiff>? =
        synchronized(lock) {
            fileDiffs[FileDiffCacheKey(workspaceId, path, against, status)]
        }

    fun isFileDiffFresh(entry: CachedValue<FileDiff>?): Boolean =
        entry != null && entry.isFresh(clockMs(), fileDiffTtlMs)

    fun putFileDiff(workspaceId: String, path: String, against: String, status: String, diff: FileDiff) {
        val key = FileDiffCacheKey(workspaceId, path, against, status)
        val weight = diff.text.length
        synchronized(lock) {
            fileDiffs.remove(key)?.let { fileDiffChars -= it.value.text.length }
            fileDiffs[key] = CachedValue(diff, clockMs())
            fileDiffChars += weight
            val it = fileDiffs.entries.iterator()
            while (it.hasNext() && (fileDiffs.size > maxFileDiffEntries || (fileDiffs.size > 1 && fileDiffChars > maxFileDiffChars))) {
                val eldest = it.next()
                fileDiffChars -= eldest.value.value.text.length
                it.remove()
            }
            if (fileDiffChars < 0) fileDiffChars = 0
        }
    }

    fun peekPdf(url: String): CachedValue<ByteArray>? = synchronized(lock) {
        pdfs[url]
    }

    fun putPdf(url: String, bytes: ByteArray) {
        if (bytes.size > maxPdfBytes) return
        synchronized(lock) {
            pdfs.remove(url)?.let { pdfTotalBytes -= it.value.size }
            pdfs[url] = CachedValue(bytes, clockMs())
            pdfTotalBytes += bytes.size
            val it = pdfs.entries.iterator()
            while (it.hasNext() && (pdfs.size > maxPdfEntries || (pdfs.size > 1 && pdfTotalBytes > maxPdfBytes))) {
                val eldest = it.next()
                pdfTotalBytes -= eldest.value.value.size
                it.remove()
            }
            if (pdfTotalBytes < 0) pdfTotalBytes = 0
        }
    }

    /**
     * Marks cached git lists and diffs for [workspaceId] stale/evicted when `workspace_git_update` arrives.
     */
    fun invalidateGit(workspaceId: String) {
        synchronized(lock) {
            diffLists.remove(workspaceId)
            val it = fileDiffs.entries.iterator()
            while (it.hasNext()) {
                val entry = it.next()
                if (entry.key.workspaceId == workspaceId) {
                    fileDiffChars -= entry.value.value.text.length
                    it.remove()
                }
            }
            if (fileDiffChars < 0) fileDiffChars = 0
        }
    }

    fun invalidateWorkspace(workspaceId: String) {
        invalidateGit(workspaceId)
        synchronized(lock) {
            val it = files.entries.iterator()
            while (it.hasNext()) {
                val entry = it.next()
                if (entry.key.rootId == workspaceId) {
                    fileTextChars -= estimateFileChars(entry.value.value)
                    it.remove()
                }
            }
            if (fileTextChars < 0) fileTextChars = 0
        }
    }

    fun clear() {
        synchronized(lock) {
            files.clear()
            fileTextChars = 0
            diffLists.clear()
            fileDiffs.clear()
            fileDiffChars = 0
            pdfs.clear()
            pdfTotalBytes = 0
        }
    }

    private fun estimateFileChars(result: FileViewResult): Int =
        (result.content?.length ?: 0) + result.entries.size * 48

    private fun normalizePath(path: String): String {
        val trimmed = path.trim().replace('\\', '/')
        if (trimmed.isEmpty() || trimmed == ".") return "."
        if (trimmed == "/" || trimmed == "~") return trimmed
        return trimmed.trimEnd('/')
    }

    companion object {
        const val DEFAULT_FILE_TTL_MS = 30_000L
        const val DEFAULT_DIFF_LIST_TTL_MS = 15_000L
        const val DEFAULT_FILE_DIFF_TTL_MS = 20_000L
    }
}
