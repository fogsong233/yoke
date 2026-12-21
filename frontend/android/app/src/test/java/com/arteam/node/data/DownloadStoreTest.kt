package com.arteam.node.data

import com.arteam.node.runtime.http
import com.arteam.node.runtime.stream

import com.arteam.node.data.download.DownloadFileHelper
import com.arteam.node.data.download.DownloadStatus
import com.arteam.node.data.download.DownloadStore
import java.io.File
import java.util.concurrent.TimeUnit
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], manifest = Config.NONE)
class DownloadStoreTest {
    @Test
    fun filenameMimeAndOriginGuardsWorkSafely() {
        assertEquals("report.csv", DownloadFileHelper.sanitizeFileName("../../report.csv", "text/csv"))
        assertEquals("photo.png", DownloadFileHelper.sanitizeFileName("photo", "image/png"))
        assertEquals("application/pdf", DownloadFileHelper.guessMimeType("doc.pdf", "application/octet-stream"))
        assertEquals("1.5 KB", DownloadFileHelper.formatBytes(1536))

        assertTrue(DownloadFileHelper.isSameOriginOrHttps("https://other.example/a.zip", "https://center.example"))
        assertTrue(DownloadFileHelper.isSameOriginOrHttps("http://127.0.0.1:9800/a.txt", "http://127.0.0.1:9800"))
        assertFalse(DownloadFileHelper.isSameOriginOrHttps("http://evil.example/a.apk", "https://center.example"))
        assertFalse(DownloadFileHelper.isSameOriginOrHttps("file:///etc/passwd", "https://center.example"))
    }

    @Test
    fun downloadsFileSavesPersistsAndDeletesCleanly() {
        val server = MockWebServer()
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setHeader("Content-Type", "text/plain")
                .setHeader("Content-Disposition", "attachment; filename=\"hello.txt\"")
                .setBody("hello arteam native"),
        )
        server.start()
        val ctx = RuntimeEnvironment.getApplication()
        val tempDir = File(ctx.cacheDir, "dl-test-${System.nanoTime()}").apply { mkdirs() }
        val baseUrl = server.url("/api/file/raw").toString()
        val origin = server.url("/").toString().trimEnd('/')
        val store = DownloadStore(
            context = ctx,
            httpClient = { OkHttpClient() },
            centerOrigin = { origin },
            downloadDir = tempDir,
            exportToPublicDownloads = false,
        )
        try {
            val entry = store.enqueue(baseUrl, suggestedName = "fallback.bin", sourceLabel = "demo")
            val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
            while (System.nanoTime() < deadline) {
                val cur = store.entries.value.firstOrNull { it.id == entry.id }
                if (cur?.status == DownloadStatus.COMPLETED || cur?.status == DownloadStatus.FAILED) break
                Thread.sleep(25)
            }
            val done = store.entries.value.first { it.id == entry.id }
            assertEquals(DownloadStatus.COMPLETED, done.status)
            assertEquals("hello.txt", done.fileName)
            assertEquals("hello arteam native", File(done.localPath!!).readText())
            assertEquals(19L, store.totalCompletedBytes())

            store.delete(done.id, deleteFile = true)
            assertTrue(store.entries.value.isEmpty())
            assertFalse(File(done.localPath!!).exists())
        } finally {
            store.close()
            tempDir.deleteRecursively()
            server.shutdown()
        }
    }
}
