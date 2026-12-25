package fogsong.yoke.data

import fogsong.yoke.data.cache.WorkspaceContentCache
import fogsong.yoke.data.model.DirEntryItem
import fogsong.yoke.data.model.FileDiff
import fogsong.yoke.data.model.FileViewResult
import fogsong.yoke.data.model.GitChangedFile
import fogsong.yoke.data.model.GitChangesResult
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WorkspaceContentCacheTest {

    private fun textFile(path: String, content: String) = FileViewResult(
        path = path,
        kind = "file",
        isDirectory = false,
        content = content,
    )

    private fun errorFile(path: String, error: String) = FileViewResult(
        path = path,
        kind = "error",
        isDirectory = false,
        error = error,
    )

    @Test
    fun cachesFilesAndDirectoriesWithTtlAndSkipsErrors() {
        var now = 1_000L
        val cache = WorkspaceContentCache(clockMs = { now }, fileTtlMs = 30_000L)

        val dir = FileViewResult(
            path = ".",
            kind = "dir",
            isDirectory = true,
            entries = listOf(DirEntryItem("src", isDir = true, size = 0L)),
        )
        cache.putFile("ws-1", ".", dir)

        val hit = cache.peekFile("ws-1", ".")
        assertNotNull(hit)
        assertEquals(1, hit!!.value.entries.size)
        assertTrue(cache.isFileFresh(hit))

        // Trailing slash / backslash normalization shares the same cache entry.
        cache.putFile("ws-1", "src\\Main.kt", textFile("src/Main.kt", "hello world"))
        assertEquals("hello world", cache.peekFile("ws-1", "src/Main.kt")?.value?.content)

        // Error responses must never pollute the cache.
        cache.putFile("ws-1", "src/Main.kt", errorFile("src/Main.kt", "network timeout"))
        assertEquals("hello world", cache.peekFile("ws-1", "src/Main.kt")?.value?.content)

        // Stale after TTL (still peekable for stale-while-revalidate, but no longer fresh).
        now += 31_000L
        val stale = cache.peekFile("ws-1", "src/Main.kt")
        assertNotNull(stale)
        assertFalse(cache.isFileFresh(stale))
    }

    @Test
    fun enforcesEntryAndCharBudgetsViaLruEviction() {
        val cache = WorkspaceContentCache(maxFileEntries = 2, maxFileTextChars = 20)

        cache.putFile("ws", "a.txt", textFile("a.txt", "1234567890"))
        cache.putFile("ws", "b.txt", textFile("b.txt", "abcdefghij"))
        // Touch a.txt so b.txt becomes least-recently-used.
        assertNotNull(cache.peekFile("ws", "a.txt"))

        cache.putFile("ws", "c.txt", textFile("c.txt", "0123456789"))
        assertNotNull(cache.peekFile("ws", "a.txt"))
        assertNull(cache.peekFile("ws", "b.txt"))
        assertNotNull(cache.peekFile("ws", "c.txt"))
    }

    @Test
    fun invalidatesGitCachesPerWorkspaceWithoutTouchingFilesOrOtherWorkspaces() {
        val now = 5_000L
        val cache = WorkspaceContentCache(clockMs = { now }, diffListTtlMs = 15_000L, fileDiffTtlMs = 20_000L)

        val gitFile = GitChangedFile(path = "README.md", status = "modified", added = 2, removed = 1)
        val changes = GitChangesResult(against = "HEAD", top = "/repo", files = listOf(gitFile), branch = "main")
        cache.putDiffList("ws-1", changes)
        cache.putDiffList("ws-2", changes)
        cache.putFileDiff("ws-1", "README.md", "HEAD", "modified", FileDiff("@@ -1 +1 @@\n-old\n+new", truncated = false))
        cache.putFileDiff("ws-2", "README.md", "HEAD", "modified", FileDiff("@@ -1 +1 @@\n-a\n+b", truncated = false))
        cache.putFile("ws-1", "README.md", textFile("README.md", "# Title"))

        assertTrue(cache.isDiffListFresh(cache.peekDiffList("ws-1")))
        assertTrue(cache.isFileDiffFresh(cache.peekFileDiff("ws-1", "README.md", "HEAD", "modified")))

        cache.invalidateGit("ws-1")
        assertNull(cache.peekDiffList("ws-1"))
        assertNull(cache.peekFileDiff("ws-1", "README.md", "HEAD", "modified"))
        // Files in ws-1 and git caches in ws-2 remain intact.
        assertEquals("# Title", cache.peekFile("ws-1", "README.md")?.value?.content)
        assertNotNull(cache.peekDiffList("ws-2"))
        assertNotNull(cache.peekFileDiff("ws-2", "README.md", "HEAD", "modified"))

        cache.invalidateWorkspace("ws-1")
        assertNull(cache.peekFile("ws-1", "README.md"))
        assertNotNull(cache.peekDiffList("ws-2"))
    }

    @Test
    fun cachesPdfsAndRespectsByteBudgetAndClear() {
        val cache = WorkspaceContentCache(maxPdfEntries = 3, maxPdfBytes = 10)
        val p1 = byteArrayOf(1, 2, 3, 4, 5, 6)
        val p2 = byteArrayOf(7, 8, 9, 10, 11, 12)
        cache.putPdf("https://example/1.pdf", p1)
        assertArrayEquals(p1, cache.peekPdf("https://example/1.pdf")?.value)

        // Adding p2 exceeds 10 bytes total -> evicts eldest p1.
        cache.putPdf("https://example/2.pdf", p2)
        assertNull(cache.peekPdf("https://example/1.pdf"))
        assertArrayEquals(p2, cache.peekPdf("https://example/2.pdf")?.value)

        cache.clear()
        assertNull(cache.peekPdf("https://example/2.pdf"))
    }
}
