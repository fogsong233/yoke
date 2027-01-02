package fogsong.yoke.data.cache

import android.content.Context
import com.tom_roush.pdfbox.android.PDFBoxResourceLoader
import com.tom_roush.pdfbox.pdmodel.PDDocument
import com.tom_roush.pdfbox.pdmodel.PDPage
import com.tom_roush.pdfbox.pdmodel.PDPageContentStream
import com.tom_roush.pdfbox.pdmodel.font.PDType1Font
import com.tom_roush.pdfbox.pdmodel.interactive.documentnavigation.destination.PDPageFitDestination
import com.tom_roush.pdfbox.pdmodel.interactive.documentnavigation.outline.PDDocumentOutline
import com.tom_roush.pdfbox.pdmodel.interactive.documentnavigation.outline.PDOutlineItem
import fogsong.yoke.data.model.ChatMessage
import fogsong.yoke.data.model.MessageStatus
import fogsong.yoke.ui.components.PdfDocumentMetadata
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okio.Buffer
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment

@RunWith(RobolectricTestRunner::class)
class PdfStudyTest {
    @get:Rule
    val temp = TemporaryFolder()

    private fun samplePdfBytes(): ByteArray {
        val doc = PDDocument()
        val page1 = PDPage()
        val page2 = PDPage()
        doc.addPage(page1)
        doc.addPage(page2)

        PDPageContentStream(doc, page1).use { cs ->
            cs.beginText()
            cs.setFont(PDType1Font.HELVETICA, 12f)
            cs.newLineAtOffset(72f, 700f)
            cs.showText("Hello from page one")
            cs.endText()
        }
        PDPageContentStream(doc, page2).use { cs ->
            cs.beginText()
            cs.setFont(PDType1Font.HELVETICA, 12f)
            cs.newLineAtOffset(72f, 700f)
            cs.showText("Details on page two")
            cs.endText()
        }

        val outline = PDDocumentOutline()
        doc.documentCatalog.documentOutline = outline
        val ch1 = PDOutlineItem().apply {
            title = "Chapter 1"
            destination = PDPageFitDestination().apply { page = page1 }
        }
        val ch2 = PDOutlineItem().apply {
            title = "Chapter 2"
            destination = PDPageFitDestination().apply { page = page2 }
        }
        outline.addLast(ch1)
        ch1.addLast(ch2)

        val out = ByteArrayOutputStream()
        doc.save(out)
        doc.close()
        return out.toByteArray()
    }

    @Test
    fun chunkStoreCachesByteRangesInvalidatesOnEtagAndFeedsPdfBox() {
        val appContext = RuntimeEnvironment.getApplication()
        PDFBoxResourceLoader.init(appContext)
        val server = MockWebServer()
        val pdf = samplePdfBytes()
        val requests = CopyOnWriteArrayList<String>()
        var currentEtag = "W/\"v1\""
        var payload = pdf
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val range = request.getHeader("Range").orEmpty()
                requests.add(range)
                val match = Regex("""bytes=(\d+)-(\d+)""").matchEntire(range)
                    ?: return MockResponse().setResponseCode(200).setHeader("ETag", currentEtag)
                        .setBody(Buffer().write(payload))
                val start = match.groupValues[1].toInt()
                val end = minOf(match.groupValues[2].toInt(), payload.size - 1)
                val slice = payload.copyOfRange(start, end + 1)
                return MockResponse()
                    .setResponseCode(206)
                    .setHeader("Accept-Ranges", "bytes")
                    .setHeader("Content-Range", "bytes $start-$end/${payload.size}")
                    .setHeader("ETag", currentEtag)
                    .setBody(Buffer().write(slice))
            }
        }
        server.start()
        try {
            val url = server.url("/api/file/raw?path=paper.pdf").toString()
            val root = File(temp.root, "cache")
            val client = OkHttpClient()

            val first = PdfChunkStore(root, url, "doc-1", server.url("").toString(), client, chunkSize = 512)
            first.use { store ->
                val p = store.open()
                assertTrue(store.supportsRange)
                assertEquals(pdf.size.toLong(), p.totalBytes)

                val meta = PdfDocumentMetadata(appContext, store.openRandomAccessRead())
                meta.use {
                    val outline = it.extractOutline()
                    assertEquals(listOf("Chapter 1", "Chapter 2"), outline.map { e -> e.title })
                    assertEquals(listOf(1, 2), outline.map { e -> e.page })
                    assertEquals(listOf(0, 1), outline.map { e -> e.depth })

                    val p2 = it.extractPassages(2)
                    assertTrue(p2.any { passage -> passage.text.contains("Details on page two") })
                }

                val full = ByteArray(pdf.size)
                assertEquals(pdf.size, store.readAt(0L, full, 0, pdf.size))
                assertArrayEquals(pdf, full)
            }

            // Re-open with identical ETag: only probe runs, cached body reads hit disk.
            val beforeReopen = requests.size
            val second = PdfChunkStore(root, url, "doc-1", server.url("").toString(), client, chunkSize = 512)
            second.use { store ->
                store.open()
                val reRead = ByteArray(pdf.size)
                assertEquals(pdf.size, store.readAt(0L, reRead, 0, pdf.size))
                assertArrayEquals(pdf, reRead)
                assertEquals(beforeReopen + 1, requests.size)
            }

            // Changing ETag wipes stale cache and fetches fresh bytes.
            val changed = pdf.clone()
            currentEtag = "W/\"v2\""
            val third = PdfChunkStore(root, url, "doc-1", server.url("").toString(), client, chunkSize = 512)
            third.use { store ->
                val p = store.open()
                assertFalse(p.complete && changed.size > 512)
                assertEquals(currentEtag, store.etag)
            }
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun studyStorePersistsBookmarksAndBindsPendingAskMarkers() {
        val context = RuntimeEnvironment.getApplication()
        val prefs = context.getSharedPreferences("pdf_study_test", Context.MODE_PRIVATE)
        prefs.edit().clear().commit()
        val store = PdfStudyStore(prefs)
        val docKey = PdfStudyProtocol.docKey("local", "ws-1", "docs\\paper.pdf")

        store.setLastPage(docKey, 4)
        val bm = store.addBookmark(docKey, 4, "Main Theorem")
        store.renameBookmark(docKey, bm.id, "Theorem 3.2")
        assertEquals("Theorem 3.2", store.load(docKey).bookmarks.single().label)
        assertEquals(4, store.load(docKey).lastPage)

        val snippet = PdfStudyProtocol.formatAskSnippet("docs/paper.pdf", 4, "Let x > 0")
        store.queuePendingAsk(
            "ws-1",
            PdfPendingAsk(
                id = "ask-1",
                docKey = docKey,
                page = 4,
                yRatio = 0.3f,
                quote = "Let x > 0",
                snippet = snippet,
                createdAt = System.currentTimeMillis(),
            ),
        )
        val fullMessage = "$snippet\n\nExplain why this holds"
        store.commitPendingAsks("ws-1", fullMessage)
        val bound = store.bindPendingMarkers(
            "ws-1",
            listOf(
                ChatMessage(
                    id = "msg-7",
                    kind = "user",
                    agentId = null,
                    content = fullMessage,
                    timestamp = System.currentTimeMillis(),
                    status = MessageStatus.DONE,
                ),
            ),
        )
        assertEquals(1, bound)
        val marker = store.load(docKey).markers.single()
        assertEquals("msg-7", marker.messageId)
        assertEquals("ws-1", marker.workspaceId)
        assertEquals(4, marker.page)
        assertEquals("Explain why this holds", marker.promptPreview)

        store.removeBookmark(docKey, bm.id)
        assertTrue(store.load(docKey).bookmarks.isEmpty())
    }
}
