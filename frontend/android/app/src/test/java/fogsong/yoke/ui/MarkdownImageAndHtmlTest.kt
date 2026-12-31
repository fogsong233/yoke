package fogsong.yoke.ui

import android.graphics.Bitmap
import android.os.Looper
import android.os.SystemClock
import android.view.MotionEvent
import android.view.View
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.MonotonicFrameClock
import androidx.compose.runtime.Recomposer
import androidx.compose.runtime.remember
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsOwner
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.unit.dp
import fogsong.yoke.core.CenterAddress
import fogsong.yoke.core.UiText
import fogsong.yoke.data.auth.AppearancePrefs
import fogsong.yoke.data.auth.BloomTone
import fogsong.yoke.data.auth.CenterCookieJar
import fogsong.yoke.data.auth.SessionCipher
import fogsong.yoke.data.download.DownloadFileHelper
import fogsong.yoke.data.media.ImageLoader
import fogsong.yoke.data.model.CenterUiState
import fogsong.yoke.data.model.WorkspaceInfo
import fogsong.yoke.logic.CenterClient
import fogsong.yoke.ui.components.HTML_PREVIEW_CSP
import fogsong.yoke.ui.components.LocalMarkdownImageResolver
import fogsong.yoke.ui.components.MarkdownView
import fogsong.yoke.ui.components.buildPreviewBaseUrl
import fogsong.yoke.ui.components.injectHtmlPreviewCsp
import fogsong.yoke.ui.components.isDirectImageUrl
import fogsong.yoke.ui.components.isHtmlPath
import fogsong.yoke.ui.components.parsePreviewRelativeLink
import fogsong.yoke.ui.components.parsePreviewVirtualPath
import fogsong.yoke.ui.components.previewAssetMime
import fogsong.yoke.ui.components.resolveImageDownloadName
import fogsong.yoke.ui.screens.files.FilesViewModel
import fogsong.yoke.ui.screens.stage.StageFileContent
import fogsong.yoke.ui.screens.stage.StageTab
import fogsong.yoke.ui.theme.BloomExpressiveTheme
import java.io.ByteArrayOutputStream
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.android.asCoroutineDispatcher
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okio.Buffer
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w360dp-h800dp-xhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class MarkdownImageAndHtmlTest {
    private val localPath = "D:/yoke/.yoke/design-studies/studio/light.jpg"
    private val altText = "新版浅色工作台"

    private fun createClient(): CenterClient = CenterClient(
        CenterCookieJar({ null }, {}, object : SessionCipher {
            override fun encrypt(plain: String) = plain
            override fun decrypt(encoded: String) = encoded
        }),
    )

    private fun pngBytes(width: Int, height: Int): ByteArray {
        val out = ByteArrayOutputStream()
        Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
            .compress(Bitmap.CompressFormat.PNG, 100, out)
        return out.toByteArray()
    }

    @Test
    fun directImageUrlAndDownloadNameHelpersWorkAsExpected() {
        assertTrue(isDirectImageUrl("http://example.com/a.png"))
        assertTrue(isDirectImageUrl("HTTPS://example.com/a.png"))
        assertTrue(isDirectImageUrl("/uploads/abc.png"))
        assertTrue(isDirectImageUrl("uploads/abc.png"))
        assertTrue(isDirectImageUrl("/api/library/item"))
        assertTrue(isDirectImageUrl("API/LIBRARY/item"))
        assertTrue(isDirectImageUrl("/api/file/raw?ws=w1&path=a.jpg"))
        assertTrue(isDirectImageUrl("api/file/raw?ws=w1&path=a.jpg"))

        assertFalse(isDirectImageUrl(localPath))
        assertFalse(isDirectImageUrl("file:///$localPath"))
        assertFalse(isDirectImageUrl("./shot.png"))
        assertFalse(isDirectImageUrl("../assets/pic.webp"))

        assertEquals(
            "light.jpg",
            resolveImageDownloadName(altText, localPath, "/api/file/raw?ws=w1&path=light.jpg"),
        )
        assertEquals(
            "custom.png",
            resolveImageDownloadName("custom.png", localPath, "/api/file/raw?ws=w1&path=light.jpg"),
        )
        assertEquals(
            "banner.png",
            resolveImageDownloadName("banner", null, "https://example.com/uploads/banner.png?v=1"),
        )
    }

    @Test
    fun markdownViewResolvesLocalImageViaCompositionLocalAndFetchesRawUrl() {
        val bytes = pngBytes(64, 48)
        val resolvedRefs = mutableListOf<String>()
        val downloads = mutableListOf<Pair<String, String?>>()
        MockWebServer().use { server ->
            server.enqueue(MockResponse().setHeader("Content-Type", "image/png").setBody(Buffer().write(bytes)))
            server.start()
            val origin = server.url("/").toString().trimEnd('/')
            val loader = ImageLoader(RuntimeEnvironment.getApplication(), { OkHttpClient() }, { origin })
            val resolvedPath = "/api/file/raw?ws=ws1&path=light.jpg"

            runUiTest(after = { view ->
                waitUntil(view) { hasContentDescription(view, altText) }
                val req = server.takeRequest(2, TimeUnit.SECONDS)
                assertNotNull("Expected MockWebServer request for resolved raw image URL", req)
                assertEquals(resolvedPath, req!!.path)
                assertEquals(listOf(localPath), resolvedRefs)
                assertFalse("Should not show Retry once resolved image loads", hasText(view, UiText.retry))

                val dlPt = findContentDescriptionCenter(view, UiText.save_to_downloads)
                tap(view, dlPt)
                settle(view)
                assertEquals(listOf("$origin$resolvedPath" to "light.jpg"), downloads)
            }) {
                CompositionLocalProvider(
                    LocalMarkdownImageResolver provides { ref ->
                        resolvedRefs.add(ref)
                        resolvedPath
                    },
                ) {
                    Box(Modifier.fillMaxSize().padding(16.dp)) {
                        MarkdownView(
                            markdown = "![$altText]($localPath)",
                            imageLoader = loader,
                            onDownloadUrl = { url, name -> downloads.add(url to name) },
                        )
                    }
                }
            }
        }
    }

    @Test
    fun unresolvedLocalMarkdownImageShowsOpenChipInsteadOfRetry() {
        val opened = mutableListOf<String>()
        val resolvedRefs = mutableListOf<String>()
        MockWebServer().use { server ->
            server.start()
            val origin = server.url("/").toString().trimEnd('/')
            val loader = ImageLoader(RuntimeEnvironment.getApplication(), { OkHttpClient() }, { origin })

            runUiTest(after = { view ->
                assertEquals(listOf(localPath), resolvedRefs)
                assertEquals(0, server.requestCount)
                assertFalse("Must not render Retry when resolver returns null", hasText(view, UiText.retry))
                assertTrue("Expected alt text in open chip", hasText(view, altText))
                assertTrue("Expected Open label in chip", hasText(view, UiText.label_open))

                tap(view, findTextCenter(view, UiText.label_open))
                settle(view)
                assertEquals(listOf(localPath), opened)
            }) {
                CompositionLocalProvider(
                    LocalMarkdownImageResolver provides { ref ->
                        resolvedRefs.add(ref)
                        null
                    },
                ) {
                    Box(Modifier.fillMaxSize().padding(16.dp)) {
                        MarkdownView(
                            markdown = "![$altText]($localPath)",
                            imageLoader = loader,
                            onOpenFile = { opened.add(it) },
                        )
                    }
                }
            }
        }
    }

    @Test
    fun inlineLocalImageInsideParagraphIsClickable() {
        val opened = mutableListOf<String>()
        runUiTest(after = { view ->
            val label = UiText.imageAlt("shot")
            assertTrue("Expected inline image placeholder '$label'", hasText(view, label))
            tap(view, findTextCenter(view, label))
            settle(view)
            assertEquals(listOf("./shot.png"), opened)
        }) {
            Box(Modifier.fillMaxSize().padding(16.dp)) {
                MarkdownView(
                    markdown = "Before ![shot](./shot.png) after.",
                    onOpenFile = { opened.add(it) },
                )
            }
        }
    }

    @Test
    fun galleryOccupiesTheDialogWindowInsteadOfZoomingInsideTheSourceThumbnail() {
        val bitmap = Bitmap.createBitmap(640, 360, Bitmap.Config.ARGB_8888)
        var dismissed = false
        runUiTest(after = { view ->
            val dialog = org.robolectric.shadows.ShadowDialog.getLatestDialog()
            assertTrue(dialog.isShowing)
            val decor = dialog.window!!.decorView
            settle(decor)
            assertEquals(view.width, decor.width)
            assertEquals(view.height, decor.height)
            fun composeRoot(node: View): View? {
                if (node.javaClass.simpleName == "AndroidComposeView") return node
                if (node !is android.view.ViewGroup) return null
                for (i in 0 until node.childCount) composeRoot(node.getChildAt(i))?.let { return it }
                return null
            }
            val canvas = composeRoot(decor)!!
            val owner = canvas.javaClass.getMethod("getSemanticsOwner").invoke(canvas) as SemanticsOwner
            fun find(node: SemanticsNode, description: String): SemanticsNode? {
                if (node.config.getOrNull(SemanticsProperties.ContentDescription)?.contains(description) == true) return node
                return node.children.firstNotNullOfOrNull { find(it, description) }
            }
            fun control(name: String) = find(owner.unmergedRootSemanticsNode, name)
            val image = control(altText)!!
            assertEquals(canvas.width.toFloat(), image.boundsInRoot.width, 1f)
            assertEquals(canvas.height.toFloat(), image.boundsInRoot.height, 1f)
            assertNotNull(control(UiText.zoom_in))
            tap(canvas, image.boundsInRoot.center)
            settle(decor, 32)
            assertNull(control(UiText.zoom_in))
            tap(canvas, image.boundsInRoot.center)
            settle(decor, 32)
            assertNotNull(control(UiText.zoom_in))
            val down = SystemClock.uptimeMillis()
            for (step in 0..10) {
                val action = when (step) {
                    0 -> MotionEvent.ACTION_DOWN
                    10 -> MotionEvent.ACTION_UP
                    else -> MotionEvent.ACTION_MOVE
                }
                val event = MotionEvent.obtain(down, SystemClock.uptimeMillis(), action,
                    canvas.width * (.9f - step * .08f), canvas.height * .5f, 0)
                canvas.dispatchTouchEvent(event)
                event.recycle()
                settle(decor, 1)
            }
            settle(decor, 32)
            assertTrue(dismissed)
        }) {
            Box(Modifier.size(120.dp)) {
                fogsong.yoke.ui.components.ImageLightboxDialog(bitmap, altText, null) { dismissed = true }
            }
        }
    }

    @Test
    fun imageLoaderDecodesNativeResolutionAt4096AndReusesDiskCache() = runBlocking {
        val bytes = pngBytes(2400, 1600)
        MockWebServer().use { server ->
            server.enqueue(MockResponse().setHeader("Content-Type", "image/png").setBody(Buffer().write(bytes)))
            server.start()
            val origin = server.url("/").toString().trimEnd('/')
            val loader = ImageLoader(RuntimeEnvironment.getApplication(), { OkHttpClient() }, { origin })

            val thumb = loader.load("/api/file/raw?ws=w1&path=hd.png", maxDimPx = 1280)
            assertNotNull(thumb)
            assertEquals(1200, thumb!!.width)
            assertEquals(800, thumb.height)

            val hd = loader.load("/api/file/raw?ws=w1&path=hd.png", maxDimPx = 4096)
            assertNotNull(hd)
            assertEquals(2400, hd!!.width)
            assertEquals(1600, hd.height)
            assertEquals(1, server.requestCount)
        }
    }

    @Test
    fun htmlPathAndZeroEgressCspInjectionWorkCorrectly() {
        assertTrue(isHtmlPath("index.html"))
        assertTrue(isHtmlPath("PAGE.HTML"))
        assertTrue(isHtmlPath("report.htm"))
        assertTrue(isHtmlPath("DIR/DEMO.HTM"))
        assertFalse(isHtmlPath("README.md"))
        assertFalse(isHtmlPath("notes.txt"))
        assertFalse(isHtmlPath("page.xhtml"))

        val meta = """<meta http-equiv="Content-Security-Policy" content="$HTML_PREVIEW_CSP">"""

        val withHead = """<html><HEAD lang="en"><title>Hi</title></HEAD><body>ok</body></html>"""
        val injectedHead = injectHtmlPreviewCsp(withHead)
        assertTrue(injectedHead.contains("""<HEAD lang="en">$meta<title>Hi</title>"""))

        val withDoctype = "<!DOCTYPE html>\n<div>Hello</div>"
        val injectedDoctype = injectHtmlPreviewCsp(withDoctype)
        assertEquals("<!DOCTYPE html>\n${meta}<div>Hello</div>", injectedDoctype)

        val bare = "<div>Bare</div>"
        assertEquals("${meta}<div>Bare</div>", injectHtmlPreviewCsp(bare))

        assertTrue(HTML_PREVIEW_CSP.contains("default-src 'none'"))
        assertTrue(HTML_PREVIEW_CSP.contains("connect-src 'none'"))
        assertTrue(HTML_PREVIEW_CSP.contains("form-action 'none'"))
        assertTrue(HTML_PREVIEW_CSP.contains("base-uri 'none'"))
    }

    @Test
    fun htmlPreviewVirtualPathAndRelativeLinkHelpersResolveSafelyAndBlockExternalHosts() {
        val relBase = buildPreviewBaseUrl("docs/demo/index.html")
        assertEquals("https://preview.invalid/doc/docs/demo/index.html", relBase)
        assertEquals(
            "docs/demo/style.css",
            parsePreviewVirtualPath(java.net.URI(relBase).resolve("./style.css").toString()),
        )
        assertEquals(
            "docs/assets/bg.png",
            parsePreviewVirtualPath(java.net.URI(relBase).resolve("../assets/bg.png").toString()),
        )
        assertNull(parsePreviewVirtualPath(java.net.URI(relBase).resolve("../../../etc/passwd").toString(), shared = true))

        val winBase = buildPreviewBaseUrl("D:\\projects\\yoke\\study\\my page.html")
        assertEquals("https://preview.invalid/win/D/projects/yoke/study/my%20page.html", winBase)
        assertEquals(
            "D:/projects/yoke/study/shot 1.png",
            parsePreviewVirtualPath(java.net.URI(winBase).resolve("./shot%201.png").toString()),
        )
        assertNull(parsePreviewVirtualPath(java.net.URI(winBase).resolve("./shot%201.png").toString(), shared = true))

        val posixBase = buildPreviewBaseUrl("/srv/site/index.html")
        assertEquals("https://preview.invalid/abs/srv/site/index.html", posixBase)
        assertEquals(
            "/srv/site/app.js",
            parsePreviewVirtualPath(java.net.URI(posixBase).resolve("./app.js").toString()),
        )

        val linkRef = parsePreviewRelativeLink(java.net.URI(relBase).resolve("./other.html#L12-L20").toString())
        assertEquals("docs/demo/other.html", linkRef?.path)
        assertEquals(12, linkRef?.line)
        assertEquals(20, linkRef?.endLine)

        assertNull(parsePreviewVirtualPath("https://evil.example/doc/a.js"))
        assertNull(parsePreviewVirtualPath("http://preview.invalid/doc/a.js"))
        assertEquals("text/css" to "UTF-8", previewAssetMime("docs/style.css"))
        assertEquals("application/javascript" to "UTF-8", previewAssetMime("app.mjs"))
        assertEquals("image/png" to null, previewAssetMime("pic.PNG"))
    }

    @Test
    fun stageFileContentShowsClickableCandidatesOn404() {
        val client = createClient()
        val openedTabs = mutableListOf<StageTab.File>()
        MockWebServer().use { server ->
            server.enqueue(
                MockResponse()
                    .setResponseCode(404)
                    .setBody(
                        JSONObject()
                            .put("error", "File not found")
                            .put("candidates", org.json.JSONArray(listOf("packages/a/service.rs", "packages/b/service.rs")))
                            .toString(),
                    ),
            )
            server.start()
            client.setForeground(false)
            shadowOf(Looper.getMainLooper()).idle()
            val origin = server.url("/").toString().trimEnd('/')
            client.configure(CenterAddress.parse(origin))
            val loader = ImageLoader(RuntimeEnvironment.getApplication(), { client.httpClient }, { origin })
            val ws = WorkspaceInfo("ws1", "WS", "proj", "pc", cwd = "D:/repo")
            val state = CenterUiState(connected = true, initialized = true, workspaces = listOf(ws))
            val tab = StageTab.File("ws1", "WS", "service.rs", line = 12)

            runUiTest(after = { view ->
                waitUntil(view) { hasText(view, "packages/b/service.rs") }
                assertTrue(hasText(view, UiText.matching_files))
                tap(view, findTextCenter(view, "packages/b/service.rs"))
                settle(view)
                assertEquals(1, openedTabs.size)
                assertEquals("packages/b/service.rs", openedTabs[0].path)
                assertEquals(12, openedTabs[0].line)
            }) {
                val vm = remember { FilesViewModel("ws1", "service.rs", client) }
                StageFileContent(
                    tab = tab,
                    workspace = ws,
                    centerState = state,
                    client = client,
                    imageLoader = loader,
                    cachedVm = vm,
                    onQuoteToChat = {},
                    onDownload = { _, _, _ -> },
                    onOpenFileTab = { openedTabs.add(it) },
                )
            }
        }
    }

    @Test
    fun stageFileContentOpensHtmlInPreviewTogglesSourceRespectsLineAndOversizeLimit() {
        val htmlBody = "<!DOCTYPE html><html><head></head><body><h1>Hello Preview</h1></body></html>"
        val bigSize = 12L * 1024L * 1024L
        val client = createClient()
        MockWebServer().use { server ->
            server.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    val path = request.requestUrl?.queryParameter("path")
                    return when (path) {
                        "demo.html" -> MockResponse().setBody(
                            JSONObject()
                                .put("kind", "text")
                                .put("path", "demo.html")
                                .put("content", htmlBody)
                                .put("truncated", false)
                                .put("size", htmlBody.toByteArray().size)
                                .toString(),
                        )
                        "huge.html" -> MockResponse().setBody(
                            JSONObject()
                                .put("kind", "text")
                                .put("path", "huge.html")
                                .put("content", "<html>partial")
                                .put("truncated", true)
                                .put("size", bigSize)
                                .toString(),
                        )
                        else -> MockResponse().setResponseCode(404)
                    }
                }
            }
            server.start()
            client.setForeground(false)
            shadowOf(Looper.getMainLooper()).idle()
            val origin = server.url("/").toString().trimEnd('/')
            client.configure(CenterAddress.parse(origin))
            val loader = ImageLoader(RuntimeEnvironment.getApplication(), { client.httpClient }, { origin })
            val ws = WorkspaceInfo("ws1", "WS", "proj", "pc", cwd = "D:/repo")
            val state = CenterUiState(connected = true, initialized = true, workspaces = listOf(ws))

            // 1. Default open -> Preview mode with Source toggle button -> tap switches to Source
            val previewTab = StageTab.File("ws1", "WS", "demo.html")
            runUiTest(after = { view ->
                waitUntil(view) { hasText(view, UiText.source) }
                assertFalse("Expected Preview mode initially (source code hidden)", hasText(view, "Hello Preview"))
                tap(view, findTextCenter(view, UiText.source))
                settle(view)
                assertTrue("Expected Preview button after switching to Source", hasText(view, UiText.preview))
                assertTrue("Expected HTML source visible in Source mode", hasText(view, "Hello Preview"))
            }) {
                val vm = remember { FilesViewModel("ws1", "demo.html", client) }
                StageFileContent(
                    tab = previewTab,
                    workspace = ws,
                    centerState = state,
                    client = client,
                    imageLoader = loader,
                    cachedVm = vm,
                    onQuoteToChat = {},
                    onDownload = { _, _, _ -> },
                    onOpenFileTab = {},
                )
            }

            // 2. Opening with #L10 -> Source mode by default with Preview toggle button
            val lineTab = StageTab.File("ws1", "WS", "demo.html", line = 10)
            runUiTest(after = { view ->
                waitUntil(view) { hasText(view, UiText.preview) }
                assertTrue("Expected HTML source visible when #L10 is provided", hasText(view, "Hello Preview"))
            }) {
                val vm = remember { FilesViewModel("ws1", "demo.html", client) }
                StageFileContent(
                    tab = lineTab,
                    workspace = ws,
                    centerState = state,
                    client = client,
                    imageLoader = loader,
                    cachedVm = vm,
                    onQuoteToChat = {},
                    onDownload = { _, _, _ -> },
                    onOpenFileTab = {},
                )
            }

            // 3. Oversized truncated HTML (>= 10 MiB) -> notice card with Source & Download buttons
            val expectedNotice = UiText.html_preview_too_large(DownloadFileHelper.formatBytes(bigSize))
            val hugeTab = StageTab.File("ws1", "WS", "huge.html")
            runUiTest(after = { view ->
                waitUntil(view) { hasText(view, expectedNotice) }
                assertTrue("Expected Source action on oversize notice", hasText(view, UiText.source))
                assertTrue("Expected Download action on oversize notice", hasText(view, UiText.download))
            }) {
                val vm = remember { FilesViewModel("ws1", "huge.html", client) }
                StageFileContent(
                    tab = hugeTab,
                    workspace = ws,
                    centerState = state,
                    client = client,
                    imageLoader = loader,
                    cachedVm = vm,
                    onQuoteToChat = {},
                    onDownload = { _, _, _ -> },
                    onOpenFileTab = {},
                )
            }
        }
    }

    private fun semanticsNodes(view: View): List<SemanticsNode> {
        val root = (view as ComposeView).getChildAt(0)
        val owner = root.javaClass.getMethod("getSemanticsOwner").invoke(root) as SemanticsOwner
        val nodes = mutableListOf<SemanticsNode>()
        fun walk(n: SemanticsNode) {
            nodes.add(n)
            n.children.forEach(::walk)
        }
        walk(owner.unmergedRootSemanticsNode)
        return nodes
    }

    private fun hasText(view: View, needle: String): Boolean =
        semanticsNodes(view).any { n ->
            n.config.getOrNull(SemanticsProperties.Text)?.any { needle in it.text } == true
        }

    private fun hasContentDescription(view: View, needle: String): Boolean =
        semanticsNodes(view).any { n ->
            n.config.getOrNull(SemanticsProperties.ContentDescription)?.any { needle in it } == true
        }

    private fun findTextCenter(view: View, needle: String): Offset {
        val match = semanticsNodes(view).firstOrNull { n ->
            n.config.getOrNull(SemanticsProperties.Text)?.any { needle in it.text } == true
        }
        assertNotNull("Expected semantics text containing '$needle'", match)
        val text = match!!.config.getOrNull(SemanticsProperties.Text)!!.first { needle in it.text }
        val idx = text.text.indexOf(needle)
        val results = mutableListOf<androidx.compose.ui.text.TextLayoutResult>()
        val getLayout = match.config.getOrNull(androidx.compose.ui.semantics.SemanticsActions.GetTextLayoutResult)?.action
        if (idx >= 0 && getLayout != null && getLayout.invoke(results) && results.size == 1) {
            val charBox = results[0].getBoundingBox(idx + (needle.length / 2))
            val topLeft = match.boundsInRoot.topLeft
            return Offset(topLeft.x + charBox.center.x, topLeft.y + charBox.center.y)
        }
        return match.boundsInRoot.center
    }

    private fun findContentDescriptionCenter(view: View, needle: String): Offset {
        val match = semanticsNodes(view).firstOrNull { n ->
            n.config.getOrNull(SemanticsProperties.ContentDescription)?.any { needle in it } == true
        }
        assertNotNull("Expected semantics contentDescription containing '$needle'", match)
        return match!!.boundsInRoot.center
    }

    private fun waitUntil(view: View, timeoutMs: Long = 3_000L, predicate: () -> Boolean) {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            settle(view, frames = 4)
            if (predicate()) return
            Thread.sleep(15)
        }
        assertTrue("Timed out waiting for UI condition", predicate())
    }

    private fun tap(view: View, point: Offset) {
        val downTime = SystemClock.uptimeMillis()
        val down = MotionEvent.obtain(downTime, downTime, MotionEvent.ACTION_DOWN, point.x, point.y, 0)
        view.dispatchTouchEvent(down)
        down.recycle()
        shadowOf(Looper.getMainLooper()).idleFor(40, TimeUnit.MILLISECONDS)
        val up = MotionEvent.obtain(downTime, downTime + 40, MotionEvent.ACTION_UP, point.x, point.y, 0)
        view.dispatchTouchEvent(up)
        up.recycle()
    }

    private fun settle(view: View, frames: Int = 12) {
        val looper = shadowOf(Looper.getMainLooper())
        repeat(frames) {
            Snapshot.sendApplyNotifications()
            looper.idleFor(16, TimeUnit.MILLISECONDS)
            (view as? ComposeView)?.getChildAt(0)?.forceLayout()
            view.requestLayout()
            view.measure(
                View.MeasureSpec.makeMeasureSpec(720, View.MeasureSpec.EXACTLY),
                View.MeasureSpec.makeMeasureSpec(1600, View.MeasureSpec.EXACTLY),
            )
            view.layout(0, 0, 720, 1600)
        }
    }

    private fun runUiTest(after: (View) -> Unit, content: @Composable () -> Unit) {
        val controller = Robolectric.buildActivity(ComponentActivity::class.java).setup()
        val main = android.os.Handler(Looper.getMainLooper()).asCoroutineDispatcher()
        val clock = object : MonotonicFrameClock {
            override suspend fun <R> withFrameNanos(onFrame: (Long) -> R): R {
                delay(16)
                return onFrame(SystemClock.uptimeMillis() * 1_000_000L)
            }
        }
        val scope = CoroutineScope(SupervisorJob() + main + clock)
        val recomposer = Recomposer(scope.coroutineContext)
        scope.launch { recomposer.runRecomposeAndApplyChanges() }
        try {
            val activity = controller.get()
            val compose = ComposeView(activity)
            compose.setParentCompositionContext(recomposer)
            activity.setContentView(compose)
            compose.setContent { BloomExpressiveTheme(AppearancePrefs(tone = BloomTone.JADE), false, content) }
            shadowOf(Looper.getMainLooper()).idleFor(200, TimeUnit.MILLISECONDS)
            settle(compose, frames = 16)
            after(compose)
        } finally {
            recomposer.cancel()
            scope.cancel()
            controller.pause().stop().destroy()
        }
    }
}
