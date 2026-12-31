package fogsong.yoke.ui

import fogsong.yoke.control.setSelection
import fogsong.yoke.core.CenterAddress
import fogsong.yoke.core.UiText
import fogsong.yoke.runtime.line

import android.graphics.Bitmap
import androidx.compose.foundation.layout.fillMaxSize
import fogsong.yoke.app.MainRoute
import fogsong.yoke.ui.screens.main.WorkspaceLayout
import fogsong.yoke.ui.screens.main.paneWidths
import fogsong.yoke.ui.components.Typeset
import fogsong.yoke.ui.components.formula
import fogsong.yoke.ui.components.selectableFormula
import fogsong.yoke.ui.components.formulaInk
import fogsong.yoke.ui.components.layoutFormulas
import fogsong.yoke.ui.components.withSelectedFormulas
import android.graphics.Canvas
import android.os.Looper
import android.view.View
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.layout.onSizeChanged
import android.view.MotionEvent
import kotlinx.coroutines.*
import kotlinx.coroutines.android.asCoroutineDispatcher
import fogsong.yoke.data.media.ImageLoader
import fogsong.yoke.data.auth.CenterCookieJar
import fogsong.yoke.data.auth.SessionCipher
import fogsong.yoke.logic.CenterClient
import fogsong.yoke.ui.screens.chat.ChatScreen
import fogsong.yoke.ui.screens.chat.ChatOutbox
import fogsong.yoke.ui.screens.surface.deviceRoots
import fogsong.yoke.ui.screens.chat.presenceAgents
import fogsong.yoke.ui.screens.chat.presence
import fogsong.yoke.ui.screens.chat.ChatPresence
import fogsong.yoke.ui.screens.chat.BloomChatHeader
import fogsong.yoke.ui.screens.chat.livePhase
import fogsong.yoke.ui.components.bloomSheetScroll
import fogsong.yoke.ui.screens.chat.additionalAgents
import fogsong.yoke.ui.screens.files.*
import fogsong.yoke.ui.screens.chat.components.SentMessagesView
import fogsong.yoke.ui.screens.chat.components.SentPortalSnapshot
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.asAndroidPath
import fogsong.yoke.ui.screens.chat.components.ComposerShape
import fogsong.yoke.ui.screens.files.FilesScreen
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import androidx.activity.ComponentActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.focusable
import androidx.compose.foundation.gestures.animateScrollBy
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.foundation.layout.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.unit.dp
import fogsong.yoke.data.auth.AppearancePrefs
import fogsong.yoke.data.auth.BloomTone
import fogsong.yoke.data.model.*
import fogsong.yoke.ui.components.MarkdownView
import fogsong.yoke.ui.screens.chat.components.ChatComposer
import fogsong.yoke.ui.screens.chat.components.ManageAgentsSheet
import fogsong.yoke.ui.screens.drawer.WorkspaceDrawerSheet
import fogsong.yoke.ui.screens.drawer.DrawerMode
import fogsong.yoke.ui.screens.drawer.RotaryDrawerController
import fogsong.yoke.ui.screens.drawer.drawerWidthDp
import fogsong.yoke.ui.theme.BloomExpressiveTheme
import fogsong.yoke.ui.theme.LocalBloomColors
import java.io.File
import okio.source
import fogsong.yoke.data.remote.CenterApiClient
import fogsong.yoke.data.media.MAX_IMAGE_BYTES
import java.util.concurrent.TimeUnit
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import fogsong.yoke.ui.screens.drawer.BloomDrawer
import fogsong.yoke.ui.screens.drawer.BloomDrawerState

@RunWith(org.robolectric.RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w360dp-h800dp-xhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class BloomRenderTest {
    private val agent = AgentInfo("a", "NewLeader", "gemini 4 neon", "", "", true,
        effort = "high", effortLevels = listOf("low", "high"), context = ContextUsage(427000, 1048576))
    private val ws = WorkspaceInfo("w", "agent-team · lead", "agent-team", "pc",
        agents = listOf(agent), projectLink = ProjectLink("p", "lead"), git = GitInfo("feat/qoder-cn-sdk", 43, 0, 0))
    private val state = CenterUiState(connected = true, initialized = true,
        hosts = listOf(HostInfo("pc", "Phone", "remote", true, DeviceMetrics(13.0, 100L, 56L))),
        projects = listOf(ProjectInfo("p", "agent-team", "/repo", "pc", "w")),
        workspaces = listOf(ws, ws.copy(id = "t", name = "Phone test", task = true, projectLink = null),
            ws.copy(id = "worker", name = "Android UI", projectLink = ProjectLink("p", "worker"), awaitsUser = true)))

    @Test fun quoteDoesNotOverwriteClipboard() {
        val manager = object : androidx.compose.ui.platform.ClipboardManager {
            var value = androidx.compose.ui.text.AnnotatedString("previous")
            override fun getText() = value
            override fun setText(annotatedString: androidx.compose.ui.text.AnnotatedString) {
                value = annotatedString
            }
        }
        val scoped = fogsong.yoke.ui.screens.chat.components.SelectionClipboard(manager)
        var quote = ""
        scoped.quote({ scoped.setText(androidx.compose.ui.text.AnnotatedString("selected")) }) { quote = it }
        assertEquals("selected", quote)
        assertEquals("previous", manager.value.text)
        scoped.setText(androidx.compose.ui.text.AnnotatedString("normal copy"))
        assertEquals("normal copy", manager.value.text)
        val mixed = androidx.compose.ui.text.buildAnnotatedString {
            append("before ")
            selectableFormula("\$a+b\$", "a+b")
            append("\n")
            selectableFormula("\$\$x^2+y\$\$", "x\u00b2+y")
            append("\nafter")
        }
        scoped.setText(mixed.subSequence(8, 13))
        assertEquals("+b\nx\u00b2", manager.value.text)
        scoped.quote({ scoped.setText(mixed.subSequence(0, 12)) }) { quote = it }
        assertEquals("before \$a+b\$\nx", quote)
        assertEquals("+b\nx\u00b2", manager.value.text)
        scoped.setText(mixed)
        assertEquals("before \$a+b\$\n\$\$x^2+y\$\$\nafter", manager.value.text)
    }

    @Test fun selectionTraversesTypesetGlyphsAndKeepsOnlyTheSelectedRange() {
        val image = Bitmap.createBitmap(125, 48, Bitmap.Config.ARGB_8888)
        val typeset = Typeset(image, "a+b=c", listOf(.18f, .38f, .59f, .8f, .97f))
        for (display in listOf(false, true)) {
            val raw = androidx.compose.ui.text.buildAnnotatedString {
                append("pre ")
                formula("a+b=c", display)
                append(" post")
            }
            val prepared = layoutFormulas(raw, mapOf(raw.text.removePrefix("pre ").removeSuffix(" post") to typeset), 20f)
            val text = prepared.text
            assertEquals("pre a+b=c post", text.text)
            assertEquals(raw.text, text.withSelectedFormulas().text)
            assertEquals("pre a+b", text.subSequence(0, 7).withSelectedFormulas().text)
            assertEquals("b=c post", text.subSequence(6, text.length).withSelectedFormulas().text)
            assertEquals("+b=", text.subSequence(5, 8).withSelectedFormulas().text)
            var measured: androidx.compose.ui.text.TextLayoutResult? = null
            draw(null, after = { view ->
                view.draw(android.graphics.Canvas(Bitmap.createBitmap(720, 1600, Bitmap.Config.ARGB_8888)))
                val layout = requireNotNull(measured)
                for (i in text.indices) {
                    val box = layout.getBoundingBox(i)
                    assertTrue("No selection stop at $i", box.width > 0f)
                    assertEquals(i, layout.getOffsetForPosition(box.center.copy(x = box.left + box.width * .25f)))
                }
            }) {
                androidx.compose.foundation.text.selection.SelectionContainer {
                    androidx.compose.material3.Text(text, onTextLayout = { measured = it },
                        modifier = androidx.compose.ui.Modifier.formulaInk(prepared, androidx.compose.ui.graphics.Color.Black) { measured })
                }
            }
        }
    }

    @Test fun tabletSizingPreservesChatAndBoundsBothHandles() {
        for (w in listOf(916f, 960f, 1200f, 1600f)) {
            for (l in listOf(.01f, .3f, .99f)) for (r in listOf(.01f, .3f, .99f)) {
                val panes = paneWidths(w, l, r, true)
                assertTrue(panes.left in 248f..460f)
                assertTrue(panes.right >= 292f)
                assertTrue(w - panes.left - panes.right - 32f >= 343.99f)
            }
        }
    }

    @Test fun tabletKeepsChatMountedWhilePanelOpensResizesAndCloses() {
        val route = androidx.compose.runtime.mutableStateOf<MainRoute>(MainRoute.Chat)
        var left = 0
        var chat = 0
        var right = 0
        var mounts = 0
        val drawer = fogsong.yoke.ui.screens.drawer.BloomDrawerState()
        draw(null, after = { view ->
            val original = chat
            assertTrue(left > 0 && original > 0 && right == 0)
            route.value = MainRoute.Files("w", null)
            settleLayout(view)
            assertTrue(right > 0 && chat < original && chat >= 205)
            val initialRight = right
            val start = android.os.SystemClock.uptimeMillis()
            val handle = 720f - right - 5f
            for (i in 0..10) {
                val action = when (i) {
                    0 -> MotionEvent.ACTION_DOWN
                    10 -> MotionEvent.ACTION_UP
                    else -> MotionEvent.ACTION_MOVE
                }
                val event = MotionEvent.obtain(start, start + i * 16L, action, handle - i * 7f, 800f, 0)
                view.dispatchTouchEvent(event)
                event.recycle()
                settleLayout(view, 1)
            }
            settleLayout(view)
            assertTrue("Inspector did not resize: $initialRight -> $right", right > initialRight)
            route.value = MainRoute.PluginView("w")
            settleLayout(view)
            assertTrue(right > 0 && chat < original)
            route.value = MainRoute.Chat
            settleLayout(view)
            assertEquals(original, chat)
            assertEquals(1, mounts)
        }) {
            androidx.compose.runtime.CompositionLocalProvider(
                androidx.compose.ui.platform.LocalDensity provides androidx.compose.ui.unit.Density(.6f)
            ) {
                WorkspaceLayout(route.value, drawer, true, { route.value = MainRoute.Chat }, {
                    androidx.compose.foundation.layout.Box(androidx.compose.ui.Modifier.fillMaxSize().onSizeChanged { left = it.width })
                }) { current, _, primary ->
                    if (primary) {
                        assertEquals(MainRoute.Chat, current)
                        androidx.compose.runtime.DisposableEffect(Unit) { mounts++; onDispose {} }
                    }
                    androidx.compose.foundation.layout.Box(androidx.compose.ui.Modifier.fillMaxSize().onSizeChanged {
                        if (primary) chat = it.width else right = it.width
                    })
                }
            }
        }
    }

    @Test fun appearanceAndGestureBoundaries() {
        val context = org.robolectric.RuntimeEnvironment.getApplication()
        val store = fogsong.yoke.data.auth.AppearanceStore.create(context)
        assertTrue(store.state.value.webFont)
        store.update { it.copy(webFont = false) }
        assertFalse(fogsong.yoke.data.auth.AppearanceStore.create(context).state.value.webFont)
        assertEquals(327.6f, drawerWidthDp(360f), .01f)
        assertEquals(412f, drawerWidthDp(800f), .01f)
        assertFalse(fogsong.yoke.ui.screens.chat.components.dismissSessionSheet(.1f, 0f))
        assertTrue(fogsong.yoke.ui.screens.chat.components.dismissSessionSheet(.1f, 700f))
    }

    @Test fun uploadOriginalAndRecoverUnsupportedImage() = runBlocking {
        val context = org.robolectric.RuntimeEnvironment.getApplication()
        val file = File(context.cacheDir, "sample.png")
        file.outputStream().use {
            Bitmap.createBitmap(32, 32, Bitmap.Config.ARGB_8888).compress(Bitmap.CompressFormat.PNG, 100, it)
        }
        MockWebServer().use { server ->
            server.start()
            val client = okhttp3.OkHttpClient()
            val address = CenterAddress.parse(server.url("/").toString())
            val api = fogsong.yoke.data.remote.CenterApiClient({ client }, { address }, { true })
            server.enqueue(MockResponse().setResponseCode(415))
            server.enqueue(MockResponse().setBody("""{"url":"uploads/a.jpg","name":"photo.png"}"""))
            val uri = android.net.Uri.fromFile(file)
            assertEquals("uploads/a.jpg", api.uploadImage(context, uri, "a + b.png").getOrThrow().url)
            val first = server.takeRequest()
            assertEquals("/upload", first.path)
            assertEquals("image/png", first.getHeader("Content-Type"))
            assertEquals("a%20%2B%20b.png", first.getHeader("X-Filename"))
            assertArrayEquals(file.readBytes(), first.body.readByteArray())
            val second = server.takeRequest()
            assertEquals("image/jpeg", second.getHeader("Content-Type"))
            assertEquals(255, second.body.readByte().toInt() and 255)
            server.enqueue(MockResponse().setResponseCode(403).setBody("""{"error":"Denied"}"""))
            assertEquals("Denied", api.uploadImage(context, uri, "photo.png").exceptionOrNull()?.message)
            assertEquals(3, server.requestCount)
        }
    }

    @Test fun portraitJpegPreservesBytesOrRotatesPixelsAfter415() = runBlocking {
        val context = org.robolectric.RuntimeEnvironment.getApplication()
        val file = File(context.cacheDir, "portrait.jpg")
        val source = Bitmap.createBitmap(80, 40, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(source)
        canvas.drawColor(android.graphics.Color.BLUE)
        canvas.drawRect(0f, 0f, 40f, 40f, android.graphics.Paint().apply { color = android.graphics.Color.RED })
        val encoded = java.io.ByteArrayOutputStream()
        source.compress(Bitmap.CompressFormat.JPEG, 95, encoded)
        val jpeg = encoded.toByteArray()
        // APP1, big-endian TIFF with a single SHORT orientation entry.
        val exif = byteArrayOf(-1, -31, 0, 34, 69, 120, 105, 102, 0, 0, 77, 77, 0, 42, 0, 0, 0, 8,
            0, 1, 1, 18, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0)
        val original = jpeg.copyOfRange(0, 2) + exif + jpeg.copyOfRange(2, jpeg.size)
        file.writeBytes(original)
        MockWebServer().use { server ->
            server.start()
            val client = okhttp3.OkHttpClient()
            val address = CenterAddress.parse(server.url("/").toString())
            fun receipt() = MockResponse().setBody("""{"url":"uploads/a.jpg","name":"portrait.jpg"}""")
            for (hosted in listOf(false, true)) {
                val api = fogsong.yoke.data.remote.CenterApiClient({ client }, { address }, { hosted })
                if (hosted) server.enqueue(MockResponse().setResponseCode(415))
                server.enqueue(receipt())
                api.uploadImage(context, android.net.Uri.fromFile(file), file.name).getOrThrow()
                assertArrayEquals(original, server.takeRequest().body.readByteArray())
            }
            val bytes = server.takeRequest().body.readByteArray()
            val portrait = android.graphics.BitmapFactory.decodeByteArray(bytes, 0, bytes.size)!!
            assertEquals(40, portrait.width)
            assertEquals(80, portrait.height)
            assertTrue(android.graphics.Color.red(portrait.getPixel(20, 10)) > 200)
            assertTrue(android.graphics.Color.blue(portrait.getPixel(20, 70)) > 200)
        }
    }

    @Test fun previewRetriesTruncatedAndUndecodableImagesButNeverForbidden() = runBlocking {
        val context = org.robolectric.RuntimeEnvironment.getApplication()
        val encoded = java.io.ByteArrayOutputStream()
        Bitmap.createBitmap(37, 23, Bitmap.Config.ARGB_8888).compress(Bitmap.CompressFormat.PNG, 100, encoded)
        val bytes = encoded.toByteArray()
        MockWebServer().use { server ->
            server.start()
            val client = okhttp3.OkHttpClient()
            val loader = ImageLoader(context, { client }, { server.url("/").toString().trimEnd('/') })
            fun png() = MockResponse().setBody(okio.Buffer().write(bytes))
            server.enqueue(png().setSocketPolicy(okhttp3.mockwebserver.SocketPolicy.DISCONNECT_DURING_RESPONSE_BODY))
            server.enqueue(png())
            assertEquals(37, loader.load("/image.png")?.width)
            assertEquals(2, server.requestCount)
            server.enqueue(MockResponse().setBody(okio.Buffer().write(bytes, 0, 8)))
            server.enqueue(png())
            assertEquals(23, loader.load("/partial.png")?.height)
            assertEquals(4, server.requestCount)
            server.enqueue(MockResponse().setResponseCode(403))
            server.enqueue(png())
            assertNull(loader.load("/private.png"))
            assertEquals(5, server.requestCount)
            assertEquals(37, loader.load("/private.png")?.width)
        }
    }

    private fun assertNoImageSnapshots(directory: File) {
        assertTrue(directory.walkTopDown().none { it.name.startsWith("image-") && it.extension == "part" })
    }

    @Test fun uploadReadsChangingUriOnlyOnceEvenOn415AndCleansUpOnFailure() = runBlocking {
        val context = org.robolectric.RuntimeEnvironment.getApplication()
        val uri = android.net.Uri.parse("content://photos/changing")
        val encoded = java.io.ByteArrayOutputStream()
        Bitmap.createBitmap(65, 33, Bitmap.Config.ARGB_8888).compress(Bitmap.CompressFormat.PNG, 100, encoded)
        val original = encoded.toByteArray()
        MockWebServer().use { server ->
            server.start()
            val client = okhttp3.OkHttpClient()
            val address = CenterAddress.parse(server.url("/").toString())
            val api = CenterApiClient({ client }, { address })
            for (code in listOf(200, 415, 403)) {
                var opens = 0
                shadowOf(context.contentResolver).registerInputStreamSupplier(uri) {
                    if (++opens == 1) original.inputStream() else ByteArray(57793) { 1 }.inputStream()
                }
                fun response(status: Int) = MockResponse().setResponseCode(status)
                    .setBody("""{"url":"uploads/snapshot.png","name":"snapshot.png"}""")
                server.enqueue(response(code))
                if (code == 415) server.enqueue(response(200))
                val result = api.uploadImage(context, uri, "snapshot.png")
                assertEquals(code != 403, result.isSuccess)
                assertEquals(1, opens)
                val request = server.takeRequest(2, TimeUnit.SECONDS)!!
                assertEquals(original.size.toString(), request.getHeader("Content-Length"))
                assertArrayEquals(original, request.body.readByteArray())
                if (code == 415) {
                    val jpeg = server.takeRequest(2, TimeUnit.SECONDS)!!.body.readByteArray()
                    assertEquals(65, android.graphics.BitmapFactory.decodeByteArray(jpeg, 0, jpeg.size)!!.width)
                }
                assertNoImageSnapshots(context.cacheDir)
            }
        }
    }

    @Test fun largeOriginalUploadsAndPreviewsFromDiskWithSharedLimit() = runBlocking {
        val context = org.robolectric.RuntimeEnvironment.getApplication()
        val file = File(context.cacheDir, "large.png")
        // Uncompressed RGB scanlines in a valid PNG, without a full-size bitmap in the test heap.
        val deflater = java.util.zip.Deflater(java.util.zip.Deflater.NO_COMPRESSION)
        try {
            java.io.DataOutputStream(file.outputStream().buffered()).use { out ->
                fun chunk(type: String, data: ByteArray, length: Int = data.size) {
                    val tag = type.toByteArray()
                    val crc = java.util.zip.CRC32()
                    crc.update(tag)
                    crc.update(data, 0, length)
                    out.writeInt(length)
                    out.write(tag)
                    out.write(data, 0, length)
                    out.writeInt(crc.value.toInt())
                }
                out.writeLong(-8552249625308161526L) // PNG signature
                chunk("IHDR", java.nio.ByteBuffer.allocate(13).putInt(2560).putInt(2400)
                    .put(8).put(2).put(0).put(0).put(0).array())
                val row = ByteArray(2560 * 3 + 1)
                val buffer = ByteArray(65536)
                fun drain() {
                    val count = deflater.deflate(buffer)
                    if (count > 0) chunk("IDAT", buffer, count)
                }
                repeat(2400) {
                    deflater.setInput(row)
                    while (!deflater.needsInput()) drain()
                }
                deflater.finish()
                while (!deflater.finished()) drain()
                chunk("IEND", ByteArray(0))
            }
        } finally {
            deflater.end()
        }
        assertTrue(file.length() > 16 * 1024 * 1024)
        assertEquals(50 * 1024 * 1024, MAX_IMAGE_BYTES)
        MockWebServer().use { server ->
            server.bodyLimit = 64L
            server.start()
            val client = okhttp3.OkHttpClient()
            val origin = server.url("/").toString().trimEnd('/')
            val api = CenterApiClient({ client }, { CenterAddress.parse(origin) })
            val loader = ImageLoader(context, { client }, { origin })
            server.enqueue(MockResponse().setBody("""{"url":"uploads/large.png","name":"large.png"}"""))
            val uri = android.net.Uri.fromFile(file)
            val uploaded = api.uploadImage(context, uri, file.name).getOrThrow()
            assertEquals(file.length(), server.takeRequest(2, TimeUnit.SECONDS)!!.bodySize)
            val body = okio.Buffer()
            file.source().use { body.writeAll(it) }
            server.enqueue(MockResponse().setBody(body))
            val bitmap = loader.load(uploaded.url, 1280)!!
            assertEquals(1280, bitmap.width)
            assertEquals(1200, bitmap.height)
            assertEquals(640, loader.load(uploaded.url, 640)!!.width)
            assertEquals(2, server.requestCount)
            assertNoImageSnapshots(context.cacheDir)
            java.io.RandomAccessFile(file, "rw").use { it.setLength(MAX_IMAGE_BYTES + 1L) }
            assertTrue(api.uploadImage(context, uri, file.name).isFailure)
            assertEquals(2, server.requestCount)
            server.enqueue(MockResponse().setHeader("Content-Length", MAX_IMAGE_BYTES + 1L))
            assertNull(loader.load("/too-large.png"))
            assertEquals(3, server.requestCount)
            assertNoImageSnapshots(context.cacheDir)
        }
    }

    @Test fun deviceRootScopeAndActivity() {
        val active = agent.copy(id = "work", busy = true, state = RunState.WORKING)
        val waiting = agent.copy(id = "idle", state = RunState.WAITING)
        val thread = ws.copy(agents = listOf(waiting, active))
        assertEquals(listOf(active), thread.presenceAgents())
        assertEquals(ChatPresence(agent.model, listOf("Working", "Waiting")), thread.presence(null, true))
        assertEquals(ChatPresence(agent.model, listOf()), ws.presence(null, true))
        val host = state.copy(workspaces = listOf(ws.copy(cwd = "/repo"), ws.copy(id = "folder", cwd = "/folder"),
            ws.copy(id = "other", hostId = "other"), ws.copy(id = "task", task = true)))
        assertEquals(setOf("folder", "p"), host.deviceRoots("pc").filterNot { it.device }.map { it.id }.toSet())
        assertTrue(host.deviceRoots("other").isEmpty())
        assertTrue(host.copy(connected = false).deviceRoots("pc").isEmpty())
    }

    @Test fun devicePathsKeepTheirRoots() {
        assertEquals(listOf("/", "/tmp", "/tmp/a"), pathTrail("/tmp/a"))
        assertEquals(listOf("D:/", "D:/src"), pathTrail(devicePath("D:\\src\\")))
        assertEquals(listOf("~", "~/子目录"), pathTrail("~/子目录"))
        assertEquals("D:/folder", childPath("D:/", "folder"))
        assertEquals("/file", childPath("/", "file"))
        val host = state.copy(workspaces = listOf(ws.copy(cwd = "D:/repo")))
        assertEquals(listOf("~", "D:/"), host.deviceRoots("pc").filter { it.device }.map { it.path })
        assertTrue(host.copy(workspaces = emptyList()).deviceRoots("pc").none { it.device })
    }

    @Test fun expandedBannerTitleCollapsesOnSingleTap() {
        draw(null, after = { view ->
            repeat(2) { index ->
                val center = drawerTextNodes(view).getValue("Skill").center
                press(view, center.x, center.y)
                settleLayout(view)
                assertEquals(index == 0, drawerTextNodes(view).keys.any { "More detail" in it })
            }
        }) {
            fogsong.yoke.ui.screens.chat.components.BannerItem(
                StreamEvent("notice", "First line\nMore detail", level = NoticeLevel.SKILL),
            )
        }
    }

    @Test fun chatHeaderShowsModelAndStateOnTheFirstFrameAfterReturning() {
        val active = ws.copy(agents = listOf(agent.copy(model = "Model A", busy = true)))
        val other = ws.copy(id = "other", agents = listOf(agent.copy(model = "Model B", busy = false, state = RunState.IDLE)))
        val shown = androidx.compose.runtime.mutableStateOf(active)
        draw(null, after = { view ->
            fun checkFrame(expected: String, absent: String, working: Boolean) {
                settleLayout(view, frames = 2)
                val labels = drawerTextNodes(view)
                assertTrue(labels.toString(), expected in labels)
                assertFalse(absent in labels)
                assertEquals(working, "Working" in labels)
            }
            repeat(3) {
                checkFrame("Model A", "Model B", true)
                shown.value = other
                checkFrame("Model B", "Model A", false)
                shown.value = active
            }
            checkFrame("Model A", "Model B", true)
            shadowOf(Looper.getMainLooper()).idleFor(2700, TimeUnit.MILLISECONDS)
            checkFrame("Model A", "Model B", true)
        }) {
            BloomChatHeader(
                state = state, workspace = shown.value, hostConnected = true,
                member = null, onOpenDrawer = {}, onOpenAgents = {}, onOpenBoard = {},
                onOpenSentMessages = {}, onOpenStage = {}, stageTabCount = 0,
                onTaskSearch = {}, onUpgrade = {}, onArchive = {}, viewMode = null, onViewMode = {},
            )
        }
    }

    @Test fun headerCountsExtraAgentsAndKeepsModel() {
        val thread = ws.copy(agents = List(5) { agent.copy(id = it.toString(), busy = true) })
        assertEquals(2, thread.additionalAgents())
        assertEquals(3, thread.presenceAgents().size)
        assertEquals(ChatPresence(agent.model, listOf("5 working")), thread.presence(null, true))
        assertEquals(ChatPresence(agent.model, listOf("Offline")), thread.presence(null, false))
    }

    @Test fun boardNarrowTabs() = draw("board") {
        val project = state.projects.first().copy(objectives = List(16) {
            ObjectiveInfo(it.toString(), title = "Android native client", goal = "Improve the mobile workspace",
                status = if (it == 0) "active" else "later")
        })
        val issues = IssueModuleInfo("app", "App", issues = List(13) { IssueInfo(it.toString(), "open") })
        fogsong.yoke.ui.screens.board.BoardScreen(project, listOf(issues), {}, {}, {}, { error("unexpected") })
    }

    private fun drawerTextNodes(view: View): Map<String, Rect> {
        val root = (view as ComposeView).getChildAt(0)
        val owner = root.javaClass.getMethod("getSemanticsOwner").invoke(root) as androidx.compose.ui.semantics.SemanticsOwner
        val bounds = mutableMapOf<String, Rect>()
        fun walk(node: androidx.compose.ui.semantics.SemanticsNode) {
            node.config.getOrNull(androidx.compose.ui.semantics.SemanticsProperties.Text)?.forEach {
                bounds[it.text] = node.boundsInRoot
            }
            node.children.forEach(::walk)
        }
        walk(owner.unmergedRootSemanticsNode)
        return bounds
    }

    @Test fun drawerDevicesKeepsActionsWithoutListingWorkspaces() {
        var screen = ""
        var root = ""
        val devices = state.copy(
            hosts = listOf(state.hosts.single().copy(label = "Studio"), HostInfo("mobile", "Phone", "remote", false, codexOnly = true)),
            surfaces = listOf(RemoteSurfaceInfo("screen", "pc", "screen", "Desktop", 1920, 1080, true, "view")),
        )
        draw("drawerDevices", after = { view ->
            val nodes = drawerTextNodes(view)
            assertTrue(nodes.keys.containsAll(listOf("Studio", "Phone", UiText.offline)))
            assertFalse(nodes.keys.any { it == "pc" || it == "mobile" })
            assertFalse(state.workspaces.any { it.name in nodes })
            for (label in listOf("Desktop", UiText.browse_files)) {
                val center = nodes.getValue(label).center
                press(view, center.x, center.y)
                settleLayout(view)
            }
            assertEquals("screen", screen)
            assertEquals("~", root)
        }) {
            BloomExpressiveTheme(AppearancePrefs(tone = BloomTone.MONO), false) {
                Box(Modifier.wrapContentSize(Alignment.TopStart).width(drawerWidthDp(360f).dp).fillMaxHeight().background(LocalBloomColors.current.bg)) {
                    fogsong.yoke.ui.screens.drawer.DrawerDevicesPanel(
                        state = devices, listState = androidx.compose.foundation.lazy.rememberLazyListState(),
                        client = null, onOpenScreen = { screen = it.id }, onOpenDeviceRoot = { root = it.path },
                    )
                }
            }
        }
    }

    @Test fun drawerTreesAlignAndKeepTheirActions() {
        val files = fogsong.yoke.ui.screens.drawer.DrawerFilesTreeState().apply {
            workspaceId = ws.id
            dirEntries["."] = listOf(DirEntryItem("src", true), DirEntryItem("README.md", false, 8064))
            dirEntries["src"] = listOf(DirEntryItem("Main.kt", false, 1024))
        }
        val changes = fogsong.yoke.ui.screens.drawer.DrawerChangesTreeState().apply {
            workspaceId = ws.id
            this.files = listOf(GitChangedFile("src/Main.kt", "added", added = 14),
                GitChangedFile("README.md", "modified", added = 2, removed = 3))
        }
        var left = 0f
        for (diff in listOf(false, true)) {
            var opened = ""
            draw(null, after = { view ->
                fun tap(label: String) {
                    val center = drawerTextNodes(view).getValue(label).center
                    press(view, center.x, center.y)
                    settleLayout(view)
                }
                if (!diff) tap("src")
                capture(view, if (diff) "drawerChanges" else "drawerFiles")
                val x = drawerTextNodes(view).getValue("Main.kt").left
                if (diff) assertEquals(left, x, 1f) else left = x
                tap("Main.kt")
                assertEquals("src/Main.kt", opened)
                tap("src")
                assertFalse("Main.kt" in drawerTextNodes(view))
            }) {
                Box(Modifier.wrapContentSize(Alignment.TopStart).width(drawerWidthDp(360f).dp).fillMaxHeight().background(LocalBloomColors.current.bg)) {
                    val list = androidx.compose.foundation.lazy.rememberLazyListState()
                    val folders = androidx.compose.runtime.remember { androidx.compose.runtime.mutableStateMapOf<String, Boolean>() }
                    if (diff) {
                        fogsong.yoke.ui.screens.drawer.DrawerChangesPanel(
                            ws, true, null, changes, folders, list, activeDiffPath = "src/Main.kt",
                            onOpenDiff = { _, file, _ -> opened = file.path }, onGoToSessions = {},
                        )
                    } else {
                        fogsong.yoke.ui.screens.drawer.DrawerFilesPanel(
                            ws, true, null, files, folders, list, activeFilePath = "src/Main.kt",
                            onOpenFile = { _, _, path -> opened = path }, onGoToSessions = {},
                        )
                    }
                }
            }
        }
    }

    @Test fun drawerQuotaDoesNotSubstituteCenterMetricsOrAccountsForRemoteDevice() {
        val remote = state.hosts.single().copy(metrics = null, accounts = listOf("remote-account"))
        val center = SystemStatus(cpuUsage = 67.0, quota = listOf(QuotaEntry("Codex", fiveHour = QuotaWindow(.54, 0))))
        val snapshot = state.copy(hosts = listOf(remote), accounts = listOf("center-account"), systemStatus = center)
        var account: String? = null
        draw(null, after = { view ->
            press(view, 310f, 1530f)
            settleLayout(view)
            val labels = drawerTextNodes(view)
            assertFalse("67%" in labels || "54%" in labels || "center-account" in labels)
            val option = labels.getValue("remote-account").center
            press(view, option.x, option.y)
            settleLayout(view)
            assertEquals("remote-account", account)
        }) {
            BloomExpressiveTheme(AppearancePrefs(tone = BloomTone.MONO), false) {
                BloomDrawer(androidx.compose.runtime.remember { BloomDrawerState().apply { drag(1f) } }, true, {
                    WorkspaceDrawerSheet(snapshot, "w", emptyList(),
                        onSelectWorkspace = {}, onNewChat = {}, onNewProject = {}, onNewFolder = {},
                        onOpenSettings = {}, onOpenBoard = {}, onPurgeArchived = {}, onSetDefaultAccount = { account = it })
                }) { Box(Modifier.fillMaxSize().background(LocalBloomColors.current.pane)) }
            }
        }
    }

    @Test fun drawerQuotaTracksShareBothEdges() {
        val host = state.hosts.single().copy(
            metrics = DeviceMetrics(32.0, 34_000_000_000, 29_240_000_000),
            quota = listOf(
                QuotaEntry("Qoder CN", credits = QuotaCredits(0.0, 1651.0)),
                QuotaEntry("agy Claude/GPT", sevenDay = QuotaWindow(.74, 0)),
                QuotaEntry("Gemini", sevenDay = QuotaWindow(.31, 0)),
                QuotaEntry("Codex", fiveHour = QuotaWindow(.10, 0), sevenDay = QuotaWindow(.20, 0)),
            ),
        )
        draw(null, after = { view ->
            press(view, 310f, 1530f)
            settleLayout(view)
            capture(view, "drawerQuota")
            val nodes = drawerTextNodes(view)
            val image = frame(view)
            val edges = listOf("32%", "86%", "100%", "74%", "31%", "20%", "10%").map { label ->
                val y = nodes.getValue(label).bottom.toInt() + 16
                val background = image.getPixel(45, y)
                val track = (46..610).filter { image.getPixel(it, y) != background }
                assertTrue("Expected a full track below $label", track.size > 535)
                track.first() to track.last()
            }
            assertEquals(1, edges.distinct().size)
            press(view, 310f, 1230f)
            settleLayout(view)
            assertFalse("Expected compact rings", "74%" in drawerTextNodes(view))
        }) {
            BloomExpressiveTheme(AppearancePrefs(tone = BloomTone.MONO), false) {
                BloomDrawer(androidx.compose.runtime.remember { BloomDrawerState().apply { drag(1f) } }, true, {
                    WorkspaceDrawerSheet(state.copy(hosts = listOf(host)), "w", emptyList(),
                        onSelectWorkspace = {}, onNewChat = {}, onNewProject = {}, onNewFolder = {},
                        onOpenSettings = {}, onOpenBoard = {}, onPurgeArchived = {})
                }) { Box(Modifier.fillMaxSize().background(LocalBloomColors.current.pane)) }
            }
        }
    }

    @Test fun busyComposerAndQuota() = draw("busy", after = { view ->
        capture(view, "quotaClosed")
        press(view, 310f, 1548f)
        settleLayout(view, 11)
        capture(view, "quotaOpening")
        settleLayout(view)
        val idle = frame(view)
        val down = android.os.SystemClock.uptimeMillis()
        touch(view, down, MotionEvent.ACTION_DOWN, 310f, 1080f)
        settleLayout(view, 20)
        val pressed = frame(view)
        capture(view, "quotaHeld")
        for (y in listOf(1040, 1570)) {
            assertTrue("Quota press missing at y=$y", idle.getPixel(380, y) != pressed.getPixel(380, y))
        }
        touch(view, down, MotionEvent.ACTION_CANCEL, 310f, 1080f)
        settleLayout(view)
    }) {
        Column(Modifier.fillMaxSize().background(LocalBloomColors.current.bg)) {
            val running = ws.copy(agents = listOf(agent.copy(busy = true)))
            ChatComposer(running, state, "Review the changes", emptyList(), null, expanded = true,
                onDraftChange = {}, onClearQuote = {}, onPickImages = {}, onRemoveAttachment = {},
                onSend = {}, onSteer = {}, onStop = {})
            Spacer(Modifier.weight(1f))
            fogsong.yoke.ui.components.BloomUsagePanel(
                listOf(QuotaEntry("Codex", fiveHour = QuotaWindow(.45, 0), sevenDay = QuotaWindow(.6, 0))),
                null, DeviceMetrics(26.0, 8000000000L, 4000000000L), listOf("Codex"), "Codex", {})
        }
    }

    private class Keyboard : androidx.compose.ui.platform.SoftwareKeyboardController {
        var shown = 0
        override fun show() { shown++ }
        override fun hide() {}
    }

    @Test fun sentCardLayout() {
        val keyboard = Keyboard()
        draw(null, after = { view ->
            capture(view, "sent")
            val image = frame(view)
            val background = image.getPixel(160, 200)
            val top = (205..900).first { image.getPixel(160, it) != background }
            assertTrue("Expected source y=250, got $top", kotlin.math.abs(top - 250) <= 3)
            assertEquals(0, keyboard.shown)
            press(view, 630f, 1514f)
            settleLayout(view)
            assertTrue("Search should request IME after mounting", keyboard.shown > 0)
            capture(view, "sentSearch")
        }) {
            androidx.compose.runtime.CompositionLocalProvider(
                androidx.compose.ui.platform.LocalSoftwareKeyboardController provides keyboard,
            ) { sentFixture() }
        }
    }

    @Test fun composerUsesContinuousCornersDuringRevealAndWhenMultiline() {
        for (height in listOf(112, 224)) for (progress in listOf(0f, .5f, 1f)) {
            val outline = ComposerShape(progress).createOutline(
                androidx.compose.ui.geometry.Size(680f, height.toFloat()),
                androidx.compose.ui.unit.LayoutDirection.Ltr, androidx.compose.ui.unit.Density(2f),
            ) as androidx.compose.ui.graphics.Outline.Generic
            val region = android.graphics.Region()
            region.setPath(outline.path.asAndroidPath(), android.graphics.Region(0, 0, 680, height))
            val left = (568 * (1 - progress)).toInt()
            assertEquals(left, region.bounds.left)
            assertEquals(680, region.bounds.right)
            // Inside Bloom's superellipse, outside an ordinary 28dp circular arc.
            assertTrue(region.contains(left + 14, 14))
            assertFalse(region.contains(left + 6, 6))
        }
    }

    @Test fun composerRevealsFromRightAndReturnsToSamePosition() {
        val open = androidx.compose.runtime.mutableStateOf(false)
        val keyboard = Keyboard()
        draw(null, after = { view ->
            val start = frame(view)
            press(view, 630f, 1512f)
            settleLayout(view, 6)
            capture(view, "composerOpening")
            settleLayout(view)
            assertTrue(open.value && keyboard.shown > 0)
            capture(view, "composerOpen")
            open.value = false
            settleLayout(view, 8)
            capture(view, "composerClosing")
            settleLayout(view)
            val end = frame(view)
            for (x in 10..710 step 10) assertEquals(start.getPixel(x, 1510), end.getPixel(x, 1510))
        }) {
            androidx.compose.runtime.CompositionLocalProvider(
                androidx.compose.ui.platform.LocalSoftwareKeyboardController provides keyboard,
            ) {
                Box(Modifier.fillMaxSize().background(LocalBloomColors.current.pane), contentAlignment = androidx.compose.ui.Alignment.BottomEnd) {
                    ChatComposer(ws, state, "", emptyList(), null, expanded = open.value,
                        onExpandedChange = { open.value = it }, onDraftChange = {}, onClearQuote = {},
                        onPickImages = {}, onRemoveAttachment = {}, onSend = {}, onSteer = {}, onStop = {})
                }
            }
        }
    }

    @Test fun commandCompletionMovesCaretPastSpaceAndKeepsManualSelection() {
        val draft = androidx.compose.runtime.mutableStateOf("")
        val commands = state.copy(commands = listOf(CommandInfo("review")))
        draw(null, after = { view ->
            fun input() = checkNotNull((view as ComposeView).getChildAt(0)
                .onCreateInputConnection(android.view.inputmethod.EditorInfo()))
            input().commitText("/", 1)
            settleLayout(view)
            press(view, 80f, 1430f)
            settleLayout(view)
            assertEquals("/review ", draft.value)
            input().commitText("file", 1)
            settleLayout(view)
            assertEquals("/review file", draft.value)
            input().setSelection(8, 8)
            settleLayout(view)
            input().commitText("my ", 1)
            settleLayout(view)
            assertEquals("/review my file", draft.value)
        }) {
            Box(Modifier.fillMaxSize(), contentAlignment = androidx.compose.ui.Alignment.BottomEnd) {
                ChatComposer(ws, commands, draft.value, emptyList(), null, expanded = true,
                    onExpandedChange = {}, onDraftChange = { draft.value = it }, onClearQuote = {},
                    onPickImages = {}, onRemoveAttachment = {}, onSend = {}, onSteer = {}, onStop = {})
            }
        }
    }

    @Test fun sentSearchPagesFromEmptyAndShortResultsWithoutPriorScroll() {
        val cursor = androidx.compose.runtime.mutableStateOf(100L)
        val requests = mutableListOf<Long>()
        val recent = List(30) { ChatMessage("m$it", "user", content = "Recent $it", timestamp = 100L + it) }
        draw(null, after = { view ->
            assertTrue(requests.isEmpty())
            press(view, 630f, 1514f)
            settleLayout(view)
            val input = (view as ComposeView).getChildAt(0).onCreateInputConnection(android.view.inputmethod.EditorInfo())
            checkNotNull(input).commitText("needle", 1)
            settleLayout(view)
            assertEquals(listOf(100L, 80L, 60L), requests)
        }) {
            val before = cursor.value
            val rows = if (before > 60) recent else
                listOf(ChatMessage("found", "user", content = "needle", timestamp = 60L)) + recent
            sentFixture(rows, before, before > 40, null) {
                requests.add(before)
                cursor.value = before - 20
            }
        }
    }

    @Composable
    private fun sentFixture(
        rows: List<ChatMessage> = listOf(ChatMessage("a", "user", content = "Review the changes", timestamp = 12345)),
        before: Long = 12345L,
        more: Boolean = false,
        origin: SentPortalSnapshot? = SentPortalSnapshot(310f, .7f, mapOf("a" to Rect(90f, 250f, 650f, 370f)), Rect(0f, 100f, 720f, 1600f)),
        earlier: () -> Unit = {},
    ) {
        val loader = androidx.compose.runtime.remember {
            ImageLoader(org.robolectric.RuntimeEnvironment.getApplication(), { okhttp3.OkHttpClient() }, { null })
        }
        SentMessagesView(workspaceName = ws.name, memberName = null,
            sentMessages = rows, cursor = before, hasMore = more, loadingOlder = false, connected = true,
            portal = origin,
            onReady = {}, transition = { Modifier }, agents = ws.agents, imageLoader = loader, onLoadEarlier = earlier,
            onRefresh = {}, onAlignChatForJump = { _, _ -> }, onDismiss = {})
    }

    @Test fun localizedMenusAndMeters() {
        val previous = java.util.Locale.getDefault()
        try {
            for (locale in listOf(java.util.Locale.US, java.util.Locale.SIMPLIFIED_CHINESE)) {
                java.util.Locale.setDefault(locale)
                draw("selection-" + locale.language) {
                    val bloom = LocalBloomColors.current
                    Column(Modifier.fillMaxSize().background(bloom.pane).padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            listOf(UiText.copy, UiText.quote, UiText.select_all, UiText.copy_all).forEach {
                                androidx.compose.material3.Text(it, color = bloom.ink)
                            }
                        }
                        Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                            listOf("Kisara", "Isla", "Alice").forEach {
                                fogsong.yoke.ui.components.BloomSprite(it, size = 18.dp)
                            }
                            androidx.compose.material3.Text(UiText.working, color = bloom.ink)
                        }
                        for (pct in listOf(0L, 41L, 70L, 90L, 100L)) {
                            fogsong.yoke.ui.components.BloomModelMeter("gemini 4 neon", pct, 100L)
                        }
                        androidx.compose.material3.Text(UiText.open_a_device_folder_to_enter_an, color = bloom.ink)
                    }
                }
            }
        } finally {
            java.util.Locale.setDefault(previous)
        }
    }

    private fun touch(view: View, start: Long, action: Int, x: Float, y: Float) {
        val event = MotionEvent.obtain(start, android.os.SystemClock.uptimeMillis(), action, x, y, 0)
        view.dispatchTouchEvent(event)
        event.recycle()
    }

    private fun press(view: View, x: Float, y: Float) {
        val start = android.os.SystemClock.uptimeMillis()
        touch(view, start, MotionEvent.ACTION_DOWN, x, y)
        settleLayout(view, 2)
        touch(view, start, MotionEvent.ACTION_UP, x, y)
    }

    private fun frame(view: View) = Bitmap.createBitmap(720, 1600, Bitmap.Config.ARGB_8888).also {
        view.draw(Canvas(it))
    }

    @Test fun doubleTapLinkedLiveStepPinsBothEdgesDuringInertiaAndRetainsManualStateAfterCompletion() {
        val list = androidx.compose.foundation.lazy.LazyListState(10, 320)
        val text = (1..48).joinToString("\n\n") { "[Review source $it](src/Agent.kt)" }
        val message = androidx.compose.runtime.mutableStateOf(
            ChatMessage("reasoning", "agent", agent.id, status = MessageStatus.STREAMING, liveThinking = text),
        )
        lateinit var scope: CoroutineScope
        var navigations = 0
        var top = 0f
        var height = 0
        draw(null, after = { view ->
            fun link() = drawerTextNodes(view).entries.first {
                it.key.startsWith("Review source") && it.value.center.y in 500f..900f
            }.value.center
            val first = link()
            press(view, first.x, first.y)
            settleLayout(view)
            assertEquals("A single tap opens the file once", 1, navigations)

            val point = link()
            press(view, point.x, point.y)
            settleLayout(view, 4)
            val down = android.os.SystemClock.uptimeMillis()
            touch(view, down, MotionEvent.ACTION_DOWN, point.x, point.y)
            settleLayout(view, 2)
            val inertia = scope.launch(start = CoroutineStart.UNDISPATCHED) { list.animateScrollBy(280f) }
            assertTrue("A scroll animation is in progress", list.isScrollInProgress)
            touch(view, down, MotionEvent.ACTION_UP, point.x, point.y)
            val heights = mutableListOf(height)
            var bottom = top + height
            var upper = top
            repeat(18) {
                settleLayout(view, 1)
                assertTrue("Expected both edges to close toward the tap at frame $it",
                    top >= upper - 2 && top + height <= bottom + 2)
                assertTrue("The tap escaped the shrinking item at frame $it", point.y in top..(top + height))
                upper = top
                bottom = top + height
                heights.add(height)
            }
            assertTrue("Expected multiple distinct animation frames: $heights", heights.distinct().size > 4)
            assertTrue("The previous scroll must yield to the fold", inertia.isCancelled)
            assertEquals("Double tapping a link must not open it", 1, navigations)
            val header = drawerTextNodes(view).getValue(UiText.thinking_label(1))
            assertTrue("The real message must stay in the viewport after recomposition",
                list.layoutInfo.visibleItemsInfo.any { it.key == "reasoning" })
            assertEquals("Heights $heights, top=$top, header=$header", point.y, header.center.y, 3f)
            press(view, header.center.x, header.center.y)
            settleLayout(view)
            assertTrue("Tapping the heading reopens the step", height > 1800)
            message.value = message.value.copy(status = MessageStatus.DONE, liveThinking = null,
                events = listOf(StreamEvent("thinking", text)))
            settleLayout(view)
            assertTrue("Manual expansion must survive live to completed", height > 1800)
            val done = link()
            press(view, done.x, done.y)
            settleLayout(view, 4)
            press(view, done.x, done.y)
            settleLayout(view)
            assertEquals("height=$height, top=$top", done.y, drawerTextNodes(view).getValue(UiText.thinking_label(1)).center.y, 3f)
            assertEquals(1, navigations)
        }) {
            scope = androidx.compose.runtime.rememberCoroutineScope()
            val loader = androidx.compose.runtime.remember {
                ImageLoader(org.robolectric.RuntimeEnvironment.getApplication(), { okhttp3.OkHttpClient() }, { null })
            }
            androidx.compose.foundation.lazy.LazyColumn(
                state = list, reverseLayout = true, contentPadding = PaddingValues(17.dp, 13.dp, 17.dp, 92.dp),
                verticalArrangement = Arrangement.spacedBy(13.dp, Alignment.Top),
            ) {
                items(10) { Spacer(Modifier.height(130.dp)) }
                item(key = "reasoning") {
                    androidx.compose.runtime.CompositionLocalProvider(
                        fogsong.yoke.ui.components.LocalMessageAnchor provides
                            fogsong.yoke.ui.components.MessageAnchor(list, "reasoning"),
                    ) {
                        Box(Modifier.onGloballyPositioned {
                            top = it.positionInRoot().y
                            height = it.size.height
                        }) {
                            fogsong.yoke.ui.screens.chat.components.AgentMessageCard(
                                message = message.value, agent = agent, compact = false, imageLoader = loader,
                                onOpenFile = { navigations++ }, onDownloadUrl = { _, _ -> }, onLoadDetails = {},
                                onLoadSubagent = {}, onCancelSubagent = {}, onCopied = {},
                            )
                        }
                    }
                }
                items(10) { Spacer(Modifier.height(130.dp)) }
            }
        }
    }

    @Test fun doubleTapTallThinkingReturnsTheHeaderToTheSecondTap() {
        val list = androidx.compose.foundation.lazy.LazyListState(10, 300)
        var top = 0f
        var height = 0
        draw(null, after = { view ->
            assertTrue("Expected a multi-screen step", height > 1800)
            press(view, 220f, 685f)
            settleLayout(view, 5)
            press(view, 220f, 700f)
            settleLayout(view, 5)
            assertTrue("Expected an animated collapse", height > 160)
            settleLayout(view)
            assertTrue("Expected a compact step, got $height", height < 160)
            assertEquals(700f, top + height / 2f, 2f)
        }) {
            androidx.compose.foundation.lazy.LazyColumn(state = list, reverseLayout = true) {
                items(10) { Spacer(Modifier.height(130.dp)) }
                item(key = "current") {
                    androidx.compose.runtime.CompositionLocalProvider(
                        fogsong.yoke.ui.components.LocalMessageAnchor provides
                            fogsong.yoke.ui.components.MessageAnchor(list, "current"),
                    ) {
                        Box(Modifier.onGloballyPositioned {
                            top = it.positionInRoot().y
                            height = it.size.height
                        }) {
                            fogsong.yoke.ui.screens.chat.components.BloomStepBox(
                                emptyList(), "Review all changes. ".repeat(230), null, true, false, {}, {}, {})
                        }
                    }
                }
                items(10) { Spacer(Modifier.height(130.dp)) }
            }
        }
    }

    @Test fun doubleTapLongThinkingCollapsesInPlaceWhileLiveAndAfterCompletion() {
        val text = "Review this change and check the next item. ".repeat(80)
        for (live in listOf(false, true)) {
            val events = if (live) emptyList() else listOf(StreamEvent("thinking", text))
            var height = 0
            draw(null, after = { view ->
                if (!live) {
                    press(view, 100f, 45f)
                    settleLayout(view)
                }
                assertTrue("Expected a long thinking body", height > 900)
                press(view, 240f, 780f)
                settleLayout(view, 5)
                press(view, 240f, 780f)
                settleLayout(view, 12)
                assertTrue("Should collapse before any scroll, live=$live", height < 200)
            }) {
                Box(Modifier.fillMaxSize()) {
                    Box(Modifier.onSizeChanged { height = it.height }) {
                        fogsong.yoke.ui.screens.chat.components.BloomStepBox(
                            events, if (live) text else null, null, live, false, {}, {}, {})
                    }
                }
            }
        }
    }

    @Test fun toolStepsSurviveLeavingTheLazyListAndStillCollapseOnDoubleTap() {
        val list = androidx.compose.foundation.lazy.LazyListState()
        val events = listOf(StreamEvent("tool_use", "**Bash**\necho " + "long command ".repeat(10), "Bash"))
        var height = 0
        var disposed = false
        draw(null, after = { view ->
            val compact = height
            press(view, 100f, 45f)
            settleLayout(view)
            val expanded = height
            assertTrue(expanded > compact + 140)
            list.requestScrollToItem(40)
            settleLayout(view)
            assertTrue("Expected the message to leave composition", disposed)
            height = 0
            list.requestScrollToItem(0)
            settleLayout(view)
            assertEquals("Scrolling alone should preserve expansion", expanded, height)
            press(view, 150f, height - 60f)
            settleLayout(view, 5)
            press(view, 150f, height - 60f)
            settleLayout(view, 12)
            assertEquals(compact, height)
        }) {
            androidx.compose.foundation.lazy.LazyColumn(state = list) {
                item(key = "message") {
                    androidx.compose.runtime.DisposableEffect(Unit) { onDispose { disposed = true } }
                    Box(Modifier.onSizeChanged { height = it.height }) {
                        fogsong.yoke.ui.screens.chat.components.BloomStepBox(
                            events, null, null, false, false, {}, {}, {})
                    }
                }
                items(60) { Spacer(Modifier.height(120.dp)) }
            }
        }
    }

    @Test fun doubleTapWrappedCommandCollapsesWithoutNeedingAnotherScroll() {
        var height = 0
        val command = "**Bash**\n" + "echo abcdefghijklmnop ".repeat(6)
        val events = listOf(fogsong.yoke.data.model.StreamEvent("tool_use", command, "Bash"))
        draw(null, after = { view ->
            val compact = height
            press(view, 100f, 45f)
            settleLayout(view)
            assertTrue("expanded height $height vs $compact", height > compact + 140)
            val y = height - 60f
            press(view, 150f, y)
            settleLayout(view, 5)
            press(view, 150f, y)
            settleLayout(view, 12)
            assertEquals(compact, height)
        }) {
            Box(Modifier.fillMaxSize()) {
                Box(Modifier.onSizeChanged { height = it.height }) {
                    fogsong.yoke.ui.screens.chat.components.BloomStepBox(
                        events, null, null, false, false, {}, {}, {})
                }
            }
        }
    }

    @Test fun titleSpriteUsesTheMatchingLiveTurn() {
        val message = ChatMessage("thinking", "agent", agent.id, status = MessageStatus.STREAMING, liveThinking = "Plan")
        val active = ws.copy(messages = listOf(message, message.copy(id = "other", agentId = "b", liveThinking = null)))
        assertEquals(fogsong.yoke.ui.components.resolveBloomPhase(agent, message), active.livePhase(agent))
        assertEquals(ws.livePhase(agent), active.copy(messages = listOf(message.copy(status = MessageStatus.DONE))).livePhase(agent))
    }

    @Test fun tapInSelectedMessageReleasesSelectionFocus() {
        val focus = androidx.compose.ui.focus.FocusRequester()
        var focused = false
        lateinit var toolbar: androidx.compose.ui.platform.TextToolbar
        draw(null, after = { view ->
            focus.requestFocus()
            settleLayout(view)
            assertTrue(focused)
            toolbar.showMenu(Rect(10f, 20f, 80f, 60f), {}, null, null, null)
            press(view, 270f, 70f)
            settleLayout(view)
            assertTrue("A short tap should clear the selected message", !focused)
        }) {
            fogsong.yoke.ui.screens.chat.components.MessageSelection({}, {}) {
                toolbar = androidx.compose.ui.platform.LocalTextToolbar.current
                Box(Modifier.fillMaxSize().focusRequester(focus).onFocusChanged { focused = it.isFocused }.focusable())
            }
        }
    }

    @Test fun sheetFollowsGrowthOnlyAtTheBottom() {
        val height = androidx.compose.runtime.mutableStateOf(70)
        val scroll = androidx.compose.foundation.ScrollState(0)
        draw(null, after = { view ->
            height.value = 200
            settleLayout(view)
            frame(view)
            settleLayout(view)
            assertTrue(scroll.maxValue > 0)
            assertEquals(scroll.maxValue, scroll.value)
            scroll.dispatchRawDelta(-60f)
            val position = scroll.value
            height.value = 320
            settleLayout(view)
            frame(view)
            settleLayout(view)
            assertEquals(position, scroll.value)
        }) {
            Box(Modifier.fillMaxSize()) {
                Column(Modifier.heightIn(max = 100.dp).bloomSheetScroll(scroll)) {
                    Spacer(Modifier.height(height.value.dp))
                }
            }
        }
    }

    @Test fun projectOpensWithoutRebound() {
        val expanded = androidx.compose.runtime.mutableStateOf(false)
        var height = 0
        draw(null, after = { view ->
            expanded.value = true
            val canvas = Canvas(frame(view))
            val edges = List(24) {
                settleLayout(view, 1)
                view.draw(canvas)
                height
            }
            assertTrue("Project should open: $edges", edges.last() - edges.first() > 100)
            assertTrue("Project overshot: $edges", edges.zipWithNext().all { (a, b) -> b >= a })
        }) {
            Box(Modifier.fillMaxSize()) {
                Box(Modifier.onSizeChanged { height = it.height }) {
                    fogsong.yoke.ui.screens.drawer.BloomDrawerGroupCard(
                        "Project", "view_kanban", "main", listOf(ws, ws.copy(id = "two")),
                        emptyList(), null, expanded.value, false, {}, {}, {}, {}, {}, {}, null)
                }
            }
        }
    }

    @Test fun drawerProjectSpacing() = draw("drawer-projects") {
        val projects = state.copy(
            projects = state.projects + ProjectInfo("p2", "Chord", "/second", "pc", "other"),
            workspaces = state.workspaces.filter { it.projectLink != null } +
                ws.copy(id = "other", name = "Editor", projectLink = ProjectLink("p2", "lead")),
        )
        BloomExpressiveTheme(AppearancePrefs(), false) {
            BloomDrawer(androidx.compose.runtime.remember { BloomDrawerState().apply { drag(1f) } }, true, {
                WorkspaceDrawerSheet(projects, "worker", emptyList(), onSelectWorkspace = {}, onNewChat = {},
                    onNewProject = {}, onNewFolder = {}, onOpenSurfaces = {}, onOpenSettings = {},
                    onOpenBoard = {}, onPurgeArchived = {})
            }) { Box(Modifier.fillMaxSize().background(LocalBloomColors.current.pane)) }
        }
    }

    @Test fun compactDrawer() = draw("drawer") {
        BloomDrawer(androidx.compose.runtime.remember { BloomDrawerState().apply { drag(1f) } }, true, {
            WorkspaceDrawerSheet(state, "w", emptyList(), onSelectWorkspace = {}, onNewChat = {},
                onNewProject = {}, onNewFolder = {}, onOpenSurfaces = {}, onOpenSettings = {},
                onOpenBoard = {}, onPurgeArchived = {})
        }) { Box(Modifier.fillMaxSize().background(LocalBloomColors.current.pane)) }
    }

    @Test fun sessionSheet() = draw("activity") {
        ManageAgentsSheet(ws, state, onAddAgent = { _, _, _, _, _ -> }, onRemoveAgent = {},
            onClearContext = {}, onCommand = { _, _ -> }, onRefresh = {}, onCancelTask = { _, _ -> },
            onStopAll = {}, onInterruptAll = {}, onCancelWakeup = {}, onDismiss = {})
    }

    @Test fun recipientChipKeepsLiteralAtTextAndCanBeRemoved() {
        val member = agent.copy(id = "b", name = "Builder", isDefault = false)
        val workspace = ws.copy(agents = listOf(agent, member))
        val body = "Install @roamhq/wrtc "
        val draft = androidx.compose.runtime.mutableStateOf(body + "@Bui")
        val recipient = androidx.compose.runtime.mutableStateOf<String?>(null)
        draw(null, after = { view ->
            fun tapBuilder() {
                val point = drawerTextNodes(view).getValue("@Builder").center
                press(view, point.x, point.y)
                settleLayout(view)
            }
            tapBuilder()
            assertEquals(body, draft.value)
            assertEquals(member.id, recipient.value)
            capture(view, "recipient-chip")
            tapBuilder()
            assertEquals(body, draft.value)
            assertEquals(null, recipient.value)
        }) {
            Box(Modifier.fillMaxSize().background(LocalBloomColors.current.pane)) {
                ChatComposer(workspace, state, draft.value, emptyList(), null, expanded = true,
                    recipientId = recipient.value, onSelectRecipient = { recipient.value = it },
                    onDraftChange = { draft.value = it }, onClearQuote = {}, onPickImages = {},
                    onRemoveAttachment = {}, onSend = {}, onSteer = {}, onStop = {})
            }
        }
    }

    @Test fun inlineCodeAndComposer() = draw("composer") {
        Column(Modifier.fillMaxSize().background(LocalBloomColors.current.pane)) {
            MarkdownView("**Release** · `android-v0.8.0` and `main`\n\n1. `Project Plugin` and `<repo>/.yoke/plugin.toml`",
                Modifier.padding(17.dp))
            ChatComposer(ws, state, "", emptyList(), null, expanded = true,
                onDraftChange = {}, onClearQuote = {}, onPickImages = {}, onRemoveAttachment = {},
                onSend = {}, onSteer = {}, onStop = {})
        }
    }

    @Test fun changesPanel() {
        val client = CenterClient(CenterCookieJar({ null }, {}, object : SessionCipher {
            override fun encrypt(plain: String) = plain
            override fun decrypt(encoded: String) = encoded
        }))
        MockWebServer().use { server ->
            server.dispatcher = object : okhttp3.mockwebserver.Dispatcher() {
                override fun dispatch(request: okhttp3.mockwebserver.RecordedRequest) = MockResponse().setBody(
                    if (request.path?.startsWith("/api/diff") == true)
                        """{"top":"/repo/agent-team","base":"origin/main","branch":"feat/qoder-cn-sdk","against":"abc123",
                        "files":[{"path":".agent/skills/add-model/SKILL.md","status":"untracked","added":86},
                        {"path":".agent/skills/check-app/SKILL.md","status":"modified","added":44,"removed":6}]}"""
                    else """{"kind":"dir","entries":[{"name":"agent-team","dir":true},{"name":"assets","dir":true},{"name":"README.md","size":4096}]}""")
            }
            server.start()
            client.setForeground(false)
            shadowOf(Looper.getMainLooper()).idle()
            client.configure(CenterAddress.parse(server.url("/").toString().trimEnd('/')))
            try {
                draw("changes", after = {
                    repeat(30) {
                        Thread.sleep(10)
                        shadowOf(Looper.getMainLooper()).idleFor(30, TimeUnit.MILLISECONDS)
                    }
                    assertEquals(1, server.requestCount)
                }) {
                    val loader = androidx.compose.runtime.remember {
                        ImageLoader(org.robolectric.RuntimeEnvironment.getApplication(), { client.httpClient }, { null })
                    }
                    FilesScreen("w", ws.name, false, null, null, 1, client, loader, { _, _, _ -> }, {})
                }
                server.takeRequest()
                draw("files", after = { view ->
                    settleLayout(view)
                    val req = server.takeRequest(2, TimeUnit.SECONDS)!!.requestUrl!!
                    assertEquals("w", req.queryParameter("ws"))
                    assertEquals("D:/", req.queryParameter("path"))
                    settleLayout(view)
                }) {
                    val loader = androidx.compose.runtime.remember {
                        ImageLoader(org.robolectric.RuntimeEnvironment.getApplication(), { client.httpClient }, { null })
                    }
                    FilesScreen("w", "Device", false, null, "D:/", 0, client, loader, { _, _, _ -> }, {}, deviceBrowser = true)
                }
            } finally {
                client.close()
            }
        }
    }

    @Test fun yokeStartPage() = draw("yokeStart") {
        fogsong.yoke.ui.screens.chat.components.StartEmptyStage(true, {}, {}, {})
    }

    @Test fun receiptOnlyRemovesTheSubmittedAttachmentsAndQuote() {
        val vm = fogsong.yoke.ui.screens.chat.ChatViewModel()
        val original = fogsong.yoke.ui.screens.chat.PendingAttachment(android.net.Uri.parse("content://a"), "a")
        val added = fogsong.yoke.ui.screens.chat.PendingAttachment(android.net.Uri.parse("content://b"), "b")
        val quote = ChatMessage("q", "user", content = "first")
        val newer = ChatMessage("new", "user", content = "second")
        vm.addAttachments(listOf(original))
        vm.setQuotedMessage(quote)
        val submitted = vm.uiState.value
        vm.addAttachments(listOf(added))
        vm.setQuotedMessage(newer)
        vm.clearAfterSend(submitted.pendingAttachments, submitted.quotedMessage)
        assertEquals(listOf(added), vm.uiState.value.pendingAttachments)
        assertEquals(newer, vm.uiState.value.quotedMessage)
    }

    @Test fun chatAndSentPortal() {
        var pages = 0
        val thread = ws.copy(hasMore = true, messages = listOf(
            ChatMessage("first", "user", content = "Review the changes", timestamp = 12345),
            ChatMessage("reply", "agent", "a", content = "Use `git status` to check the tree."),
            ChatMessage("last", "user", content = "A second message with a longer line of text", timestamp = 12346)))
        val drawer = BloomDrawerState()
        val blocked = androidx.compose.runtime.mutableStateOf(false)
        draw(null, after = { view ->
            val looper = shadowOf(Looper.getMainLooper())
            fun settle() = settleLayout(view)
            var start = android.os.SystemClock.uptimeMillis()
            fun touch(action: Int, x: Float, y: Float = 890f) {
                val event = MotionEvent.obtain(start, android.os.SystemClock.uptimeMillis(), action, x, y, 0)
                event.source = android.view.InputDevice.SOURCE_TOUCHSCREEN
                assertTrue("Touch $action at $x in ${view.width}x${view.height}", view.dispatchTouchEvent(event))
                androidx.compose.runtime.snapshots.Snapshot.sendApplyNotifications()
                event.recycle()
                looper.idleFor(20, TimeUnit.MILLISECONDS)
                androidx.compose.runtime.snapshots.Snapshot.sendApplyNotifications()
            }
            settle()
            assertEquals("Automatically request the previous page once", 1, pages)
            // Left swipe on Chat no longer hijacks SentMessages (reserved for peer Chat <-> Stage paging).
            start = android.os.SystemClock.uptimeMillis()
            touch(MotionEvent.ACTION_DOWN, 610f)
            touch(MotionEvent.ACTION_MOVE, 420f)
            touch(MotionEvent.ACTION_MOVE, 180f)
            touch(MotionEvent.ACTION_UP, 160f)
            settle()
            assertFalse("Left swipe must not open sent overlay", blocked.value)

            // Tapping the compact SentMessages header icon opens SentMessagesView.
            // Header rail has SentMessages (history) + Board (view_kanban) aligned at top-right.
            press(view, 598f, 46f)
            settle()
            assertTrue("Top-bar SentMessages icon should open sent messages", blocked.value)

            // Right pull still closes SentMessagesView cleanly.
            start = android.os.SystemClock.uptimeMillis()
            touch(MotionEvent.ACTION_DOWN, 70f)
            touch(MotionEvent.ACTION_MOVE, 300f)
            touch(MotionEvent.ACTION_MOVE, 570f)
            touch(MotionEvent.ACTION_UP, 620f)
            settle()
            assertFalse("Right pull should close sent messages", blocked.value)

            // Agent sheet blocks drawer gestures.
            start = android.os.SystemClock.uptimeMillis()
            touch(MotionEvent.ACTION_DOWN, 58f, 130f)
            touch(MotionEvent.ACTION_UP, 58f, 130f)
            settle()
            assertTrue("Agent sheet blocks the drawer", blocked.value)
            fun edgeSwipe(x: Float = 8f) {
                start = android.os.SystemClock.uptimeMillis()
                touch(MotionEvent.ACTION_DOWN, x)
                touch(MotionEvent.ACTION_MOVE, 210f)
                touch(MotionEvent.ACTION_MOVE, 600f)
                touch(MotionEvent.ACTION_UP, 640f)
                settle()
            }
            edgeSwipe()
            assertEquals(0f, drawer.fraction, 0f)
            assertTrue(blocked.value)
            start = android.os.SystemClock.uptimeMillis()
            touch(MotionEvent.ACTION_DOWN, 350f, 420f)
            touch(MotionEvent.ACTION_UP, 350f, 420f)
            settle()
            assertFalse(blocked.value)
            edgeSwipe(155f)
            assertEquals(1f, drawer.fraction, .01f)
        }) {
            BloomDrawer(drawer, !blocked.value, {}) {
                chatFixture(thread, older = { assertEquals(12345L, it); pages++ }, block = { blocked.value = it })
            }
        }
    }

    @Test fun rotaryDrawerSignalsOnlyTheModeThatActuallyLands() {
        val feedback = mutableListOf<DrawerMode>()
        lateinit var rotary: RotaryDrawerController
        draw(null, after = { view ->
            rotary.startWheelDrag()
            rotary.onWheelDragDelta(10f)
            rotary.endWheelDrag(0f)
            rotary.startWheelDrag()
            rotary.onWheelDragDelta(-5f)
            assertEquals(listOf(DrawerMode.FILES), feedback)
            rotary.endWheelDrag(-600f)
            rotary.startWheelDrag()
            rotary.onWheelDragDelta(2f)
            rotary.cancelWheelDrag()
            rotary.selectMode(DrawerMode.DOWNLOADS, withHaptic = false)
            rotary.startWheelDrag()
            rotary.onWheelDragDelta(17f)
            rotary.endWheelDrag(900f)
            settleLayout(view)
            assertEquals(listOf(DrawerMode.FILES, DrawerMode.SESSIONS, DrawerMode.SESSIONS), feedback)
        }) {
            val scope = androidx.compose.runtime.rememberCoroutineScope()
            rotary = androidx.compose.runtime.remember {
                RotaryDrawerController(scope, onDetentHaptic = { feedback.add(it) })
            }
        }
    }

    @Test fun rotaryDrawerDeletesCloseOpensSettingsOnLogoAndDrivesWheelFromRightEdge() {
        val drawer = BloomDrawerState().apply { drag(1f) }
        var settingsOpened = 0
        var appearanceOpened = 0
        lateinit var rotary: fogsong.yoke.ui.screens.drawer.RotaryDrawerController
        val downloads = listOf(
            fogsong.yoke.data.download.DownloadEntry(
                id = "dl-1",
                url = "https://example.com/report.pdf",
                fileName = "report.pdf",
                mimeType = "application/pdf",
                status = fogsong.yoke.data.download.DownloadStatus.DOWNLOADING,
                totalBytes = 1000L,
                downloadedBytes = 400L,
                createdAt = 1_700_000_000_000L,
            ),
        )
        draw(null, after = { view ->
            assertEquals(fogsong.yoke.ui.screens.drawer.DrawerMode.SESSIONS, rotary.activeMode)

            // Tap Yoke Logo at top-left -> opens Settings directly!
            press(view, 60f, 56f)
            settleLayout(view)
            assertEquals(1, settingsOpened)
            assertEquals(0, appearanceOpened)

            // Short compact vertical swipe (~50dp) in right thumb scrim zone -> advances rotary wheel without closing Drawer!
            val start = android.os.SystemClock.uptimeMillis()
            val rightX = 696f
            touch(view, start, MotionEvent.ACTION_DOWN, rightX, 900f)
            settleLayout(view, 2)
            touch(view, start, MotionEvent.ACTION_MOVE, rightX, 878f)
            settleLayout(view, 2)
            touch(view, start, MotionEvent.ACTION_MOVE, rightX, 856f)
            settleLayout(view, 2)
            touch(view, start, MotionEvent.ACTION_UP, rightX, 848f)
            settleLayout(view)
            assertTrue("Drawer stays open after vertical wheel drag", drawer.fraction > 0.9f)
            assertNotEquals(fogsong.yoke.ui.screens.drawer.DrawerMode.SESSIONS, rotary.activeMode)

            // Cycle through all 5 embedded panels cleanly (Devices / Files / Changes / Downloads / Sessions).
            for (mode in fogsong.yoke.ui.screens.drawer.DrawerMode.entries) {
                rotary.selectMode(mode, withHaptic = false)
                settleLayout(view)
                assertEquals(mode, rotary.activeMode)
                if (mode == fogsong.yoke.ui.screens.drawer.DrawerMode.DOWNLOADS) {
                    capture(view, "drawerDownloads")
                    val pending = drawerTextNodes(view).getValue(UiText.pending_label)
                    assertTrue("Last download filter clipped", pending.right < (drawerWidthDp(360f) - 12) * 2)
                } else frame(view)
            }

            // Tap exposed right scrim -> closes drawer (original behavior preserved!).
            press(view, 696f, 600f)
            settleLayout(view)
            assertEquals(0f, drawer.fraction, 0.02f)
        }) {
            rotary = fogsong.yoke.ui.screens.drawer.rememberRotaryDrawerController()
            BloomDrawer(
                drawerState = drawer,
                gesturesEnabled = true,
                rotaryController = rotary,
                drawerContent = {
                    WorkspaceDrawerSheet(
                        state = state,
                        activeWorkspaceId = "w",
                        downloads = downloads,
                        rotaryController = rotary,
                        onSelectWorkspace = {},
                        onNewChat = {},
                        onNewProject = {},
                        onNewFolder = {},
                        onOpenAppearance = { appearanceOpened++ },
                        onOpenSettings = { settingsOpened++ },
                        onOpenBoard = {},
                        onPurgeArchived = {},
                    )
                },
            ) {
                Box(Modifier.fillMaxSize().background(LocalBloomColors.current.pane))
            }
        }
    }

    @Test fun mobileDualStageSwipesAndSwapsWhileKeepingBothFacesMounted() {
        val drawer = BloomDrawerState()
        val side = androidx.compose.runtime.mutableStateOf(fogsong.yoke.ui.screens.stage.StageSide.RIGHT)
        val face = androidx.compose.runtime.mutableStateOf(fogsong.yoke.ui.screens.stage.DualStageFace.CHAT)
        var chatMounts = 0
        var stageMounts = 0
        draw(null, after = { view ->
            assertEquals(1, chatMounts)
            assertEquals(1, stageMounts)
            // Swipe left on Chat -> glides to Stage
            val s1 = android.os.SystemClock.uptimeMillis()
            touch(view, s1, MotionEvent.ACTION_DOWN, 620f, 800f)
            settleLayout(view, 1)
            touch(view, s1, MotionEvent.ACTION_MOVE, 360f, 800f)
            settleLayout(view, 1)
            touch(view, s1, MotionEvent.ACTION_MOVE, 120f, 800f)
            settleLayout(view, 1)
            touch(view, s1, MotionEvent.ACTION_UP, 90f, 800f)
            settleLayout(view)
            assertEquals(fogsong.yoke.ui.screens.stage.DualStageFace.STAGE, face.value)
            assertEquals(0f, drawer.fraction, 0.01f)

            // Swap sides (Stage -> LEFT, Chat -> RIGHT) -> neither Chat nor Stage remounts!
            side.value = fogsong.yoke.ui.screens.stage.StageSide.LEFT
            settleLayout(view)
            assertEquals(1, chatMounts)
            assertEquals(1, stageMounts)

            // Now on LEFT face (Stage), swipe left -> glides to Chat!
            val s2 = android.os.SystemClock.uptimeMillis()
            touch(view, s2, MotionEvent.ACTION_DOWN, 620f, 800f)
            settleLayout(view, 1)
            touch(view, s2, MotionEvent.ACTION_MOVE, 300f, 800f)
            settleLayout(view, 1)
            touch(view, s2, MotionEvent.ACTION_MOVE, 100f, 800f)
            settleLayout(view, 1)
            touch(view, s2, MotionEvent.ACTION_UP, 80f, 800f)
            settleLayout(view)
            assertEquals(fogsong.yoke.ui.screens.stage.DualStageFace.CHAT, face.value)
            assertEquals(1, chatMounts)
            assertEquals(1, stageMounts)
        }) {
            val rotary = fogsong.yoke.ui.screens.drawer.rememberRotaryDrawerController()
            fogsong.yoke.ui.screens.main.DualStageWorkspaceLayout(
                hasStage = true,
                standalone = false,
                stageSide = side.value,
                stageMaximized = false,
                mobileFace = face.value,
                onMobileFaceChange = { face.value = it },
                drawerState = drawer,
                rotaryController = rotary,
                gesturesEnabled = true,
                drawerContent = { _, _ -> Box(Modifier.fillMaxSize()) },
                chatContent = { _, _ ->
                    androidx.compose.runtime.DisposableEffect(Unit) { chatMounts++; onDispose {} }
                    Box(Modifier.fillMaxSize().background(LocalBloomColors.current.pane))
                },
                stageContent = { _, _, _ ->
                    androidx.compose.runtime.DisposableEffect(Unit) { stageMounts++; onDispose {} }
                    Box(Modifier.fillMaxSize().background(LocalBloomColors.current.soft))
                },
            )
        }
    }

    @Test fun mobileDualStageSwipesBackOverTouchConsumingWebViewAndPreservesVerticalScroll() {
        val drawer = BloomDrawerState()
        val side = androidx.compose.runtime.mutableStateOf(fogsong.yoke.ui.screens.stage.StageSide.RIGHT)
        val face = androidx.compose.runtime.mutableStateOf(fogsong.yoke.ui.screens.stage.DualStageFace.STAGE)
        var webCanScrollX = false
        var webVerticalMoves = 0
        var webHorizontalMiddleMoves = 0

        draw(null, after = { view ->
            // 1. Vertical drag inside WebView must pass straight to WebView (never hijacked by pager).
            val vStart = android.os.SystemClock.uptimeMillis()
            touch(view, vStart, MotionEvent.ACTION_DOWN, 360f, 900f)
            settleLayout(view, 1)
            touch(view, vStart, MotionEvent.ACTION_MOVE, 360f, 700f)
            settleLayout(view, 1)
            touch(view, vStart, MotionEvent.ACTION_MOVE, 360f, 520f)
            settleLayout(view, 1)
            touch(view, vStart, MotionEvent.ACTION_UP, 360f, 500f)
            settleLayout(view)
            assertEquals(fogsong.yoke.ui.screens.stage.DualStageFace.STAGE, face.value)
            assertTrue("Vertical scroll reaches WebView ($webVerticalMoves)", webVerticalMoves >= 2)

            // 2. When WebView cannot scroll horizontally, swiping right across WebView body returns to Chat!
            val s1 = android.os.SystemClock.uptimeMillis()
            touch(view, s1, MotionEvent.ACTION_DOWN, 220f, 800f)
            settleLayout(view, 1)
            touch(view, s1, MotionEvent.ACTION_MOVE, 420f, 800f)
            settleLayout(view, 1)
            touch(view, s1, MotionEvent.ACTION_MOVE, 640f, 800f)
            settleLayout(view, 1)
            touch(view, s1, MotionEvent.ACTION_UP, 660f, 800f)
            settleLayout(view)
            assertEquals(fogsong.yoke.ui.screens.stage.DualStageFace.CHAT, face.value)

            // 3. Swap Stage to LEFT and return to Stage -> swiping LEFT across WebView body glides to Chat!
            side.value = fogsong.yoke.ui.screens.stage.StageSide.LEFT
            face.value = fogsong.yoke.ui.screens.stage.DualStageFace.STAGE
            settleLayout(view)
            val s2 = android.os.SystemClock.uptimeMillis()
            touch(view, s2, MotionEvent.ACTION_DOWN, 540f, 800f)
            settleLayout(view, 1)
            touch(view, s2, MotionEvent.ACTION_MOVE, 320f, 800f)
            settleLayout(view, 1)
            touch(view, s2, MotionEvent.ACTION_MOVE, 120f, 800f)
            settleLayout(view, 1)
            touch(view, s2, MotionEvent.ACTION_UP, 100f, 800f)
            settleLayout(view)
            assertEquals(fogsong.yoke.ui.screens.stage.DualStageFace.CHAT, face.value)

            // 4. When WebView CAN scroll horizontally, middle horizontal drag goes to WebView,
            //    while dragging from the 44dp return edge STILL returns to Chat!
            side.value = fogsong.yoke.ui.screens.stage.StageSide.RIGHT
            face.value = fogsong.yoke.ui.screens.stage.DualStageFace.STAGE
            webCanScrollX = true
            webHorizontalMiddleMoves = 0
            settleLayout(view)

            val sMid = android.os.SystemClock.uptimeMillis()
            touch(view, sMid, MotionEvent.ACTION_DOWN, 300f, 800f)
            settleLayout(view, 1)
            touch(view, sMid, MotionEvent.ACTION_MOVE, 460f, 800f)
            settleLayout(view, 1)
            touch(view, sMid, MotionEvent.ACTION_MOVE, 580f, 800f)
            settleLayout(view, 1)
            touch(view, sMid, MotionEvent.ACTION_UP, 600f, 800f)
            settleLayout(view)
            assertEquals(fogsong.yoke.ui.screens.stage.DualStageFace.STAGE, face.value)
            assertTrue("Horizontally scrollable WebView receives middle drag", webHorizontalMiddleMoves >= 1)

            val sEdge = android.os.SystemClock.uptimeMillis()
            touch(view, sEdge, MotionEvent.ACTION_DOWN, 18f, 800f)
            settleLayout(view, 1)
            touch(view, sEdge, MotionEvent.ACTION_MOVE, 240f, 800f)
            settleLayout(view, 1)
            touch(view, sEdge, MotionEvent.ACTION_MOVE, 560f, 800f)
            settleLayout(view, 1)
            touch(view, sEdge, MotionEvent.ACTION_UP, 600f, 800f)
            settleLayout(view)
            assertEquals(fogsong.yoke.ui.screens.stage.DualStageFace.CHAT, face.value)
        }) {
            val rotary = fogsong.yoke.ui.screens.drawer.rememberRotaryDrawerController()
            fogsong.yoke.ui.screens.main.DualStageWorkspaceLayout(
                hasStage = true,
                standalone = false,
                stageSide = side.value,
                stageMaximized = false,
                mobileFace = face.value,
                onMobileFaceChange = { face.value = it },
                drawerState = drawer,
                rotaryController = rotary,
                gesturesEnabled = true,
                drawerContent = { _, _ -> Box(Modifier.fillMaxSize()) },
                chatContent = { _, _ -> Box(Modifier.fillMaxSize().background(LocalBloomColors.current.pane)) },
                stageContent = { _, _, _ ->
                    val coordinator = fogsong.yoke.ui.screens.stage.LocalStageTouchCoordinator.current
                    androidx.compose.ui.viewinterop.AndroidView(
                        factory = { ctx ->
                            object : android.view.View(ctx) {
                                override fun canScrollHorizontally(direction: Int): Boolean = webCanScrollX
                                override fun onTouchEvent(event: MotionEvent): Boolean {
                                    if (event.actionMasked == MotionEvent.ACTION_MOVE) {
                                        if (event.x == 360f) webVerticalMoves++ else webHorizontalMiddleMoves++
                                    }
                                    return true // Always consumes, matching real Android WebView
                                }
                            }.also { coordinator?.register("test-webview", it) }
                        },
                        modifier = Modifier.fillMaxSize(),
                        onRelease = { coordinator?.unregister("test-webview", it) },
                    )
                },
            )
        }
    }

    @Test fun mobileDualStageSwipesBackOverCodeViewAtHorizontalBoundary() {
        val drawer = BloomDrawerState()
        val face = androidx.compose.runtime.mutableStateOf(fogsong.yoke.ui.screens.stage.DualStageFace.STAGE)
        draw(null, after = { view ->
            // Swipe right across the middle of a BloomCodeView at column 0 -> must glide cleanly back to Chat!
            val start = android.os.SystemClock.uptimeMillis()
            touch(view, start, MotionEvent.ACTION_DOWN, 220f, 800f)
            settleLayout(view, 1)
            touch(view, start, MotionEvent.ACTION_MOVE, 420f, 800f)
            settleLayout(view, 1)
            touch(view, start, MotionEvent.ACTION_MOVE, 640f, 800f)
            settleLayout(view, 1)
            touch(view, start, MotionEvent.ACTION_UP, 660f, 800f)
            settleLayout(view)
            assertEquals(fogsong.yoke.ui.screens.stage.DualStageFace.CHAT, face.value)
        }) {
            val rotary = fogsong.yoke.ui.screens.drawer.rememberRotaryDrawerController()
            fogsong.yoke.ui.screens.main.DualStageWorkspaceLayout(
                hasStage = true,
                standalone = false,
                stageSide = fogsong.yoke.ui.screens.stage.StageSide.RIGHT,
                stageMaximized = false,
                mobileFace = face.value,
                onMobileFaceChange = { face.value = it },
                drawerState = drawer,
                rotaryController = rotary,
                gesturesEnabled = true,
                drawerContent = { _, _ -> Box(Modifier.fillMaxSize()) },
                chatContent = { _, _ -> Box(Modifier.fillMaxSize().background(LocalBloomColors.current.pane)) },
                stageContent = { _, _, _ ->
                    fogsong.yoke.ui.screens.files.BloomCodeView(
                        content = "fun main() {\n    println(\"hello world\")\n}\n",
                        extension = "kt",
                        isDark = true,
                        filePath = "Main.kt",
                        onQuoteLines = {},
                    )
                },
            )
        }
    }

    @Test fun tabletDualStageSwapsSidesAndMaximizesWithoutRemounting() {
        val drawer = BloomDrawerState()
        val side = androidx.compose.runtime.mutableStateOf(fogsong.yoke.ui.screens.stage.StageSide.RIGHT)
        val maximized = androidx.compose.runtime.mutableStateOf(false)
        val hasStage = androidx.compose.runtime.mutableStateOf(true)
        var chatMounts = 0
        var stageMounts = 0
        var chatX = -1f
        var stageX = -1f
        draw(null, after = { view ->
            assertEquals(1, chatMounts)
            assertEquals(1, stageMounts)
            assertTrue("Default RIGHT: chat ($chatX) left of stage ($stageX)", chatX < stageX)

            // Swap sides -> Stage moves left of Chat with ZERO remounts!
            side.value = fogsong.yoke.ui.screens.stage.StageSide.LEFT
            settleLayout(view)
            assertEquals(1, chatMounts)
            assertEquals(1, stageMounts)
            assertTrue("Swapped LEFT: stage ($stageX) left of chat ($chatX)", stageX < chatX)

            // Maximize Stage -> Stage stays mounted without remounting!
            maximized.value = true
            settleLayout(view)
            assertEquals(1, stageMounts)

            // Restore split -> Stage still never remounted!
            maximized.value = false
            settleLayout(view)
            assertEquals(1, stageMounts)

            // Close all stage tabs -> collapses cleanly to centered Chat.
            hasStage.value = false
            settleLayout(view)
            assertTrue(chatX >= 0f)
        }) {
            androidx.compose.runtime.CompositionLocalProvider(
                androidx.compose.ui.platform.LocalDensity provides androidx.compose.ui.unit.Density(.6f),
            ) {
                val rotary = fogsong.yoke.ui.screens.drawer.rememberRotaryDrawerController()
                fogsong.yoke.ui.screens.main.DualStageWorkspaceLayout(
                    hasStage = hasStage.value,
                    standalone = false,
                    stageSide = side.value,
                    stageMaximized = maximized.value,
                    mobileFace = fogsong.yoke.ui.screens.stage.DualStageFace.CHAT,
                    onMobileFaceChange = {},
                    drawerState = drawer,
                    rotaryController = rotary,
                    gesturesEnabled = true,
                    drawerContent = { _, _ -> Box(Modifier.fillMaxSize()) },
                    chatContent = { _, _ ->
                        androidx.compose.runtime.DisposableEffect(Unit) { chatMounts++; onDispose {} }
                        Box(
                            Modifier.fillMaxSize().onGloballyPositioned {
                                chatX = it.localToRoot(androidx.compose.ui.geometry.Offset.Zero).x
                            },
                        )
                    },
                    stageContent = { _, _, _ ->
                        androidx.compose.runtime.DisposableEffect(Unit) { stageMounts++; onDispose {} }
                        Box(
                            Modifier.fillMaxSize().onGloballyPositioned {
                                stageX = it.localToRoot(androidx.compose.ui.geometry.Offset.Zero).x
                            },
                        )
                    },
                )
            }
        }
    }

    @Test fun sendClearsImmediatelyAndProtectsEditsAcrossFailureAndAcknowledgement() {
        val draft = androidx.compose.runtime.mutableStateOf("first")
        val responses = List(4) { kotlinx.coroutines.CompletableDeferred<Boolean>() }
        val sent = mutableListOf<String>()
        draw(null, after = { view ->
            fun submit() {
                press(view, 644f, 1528f)
                settleLayout(view)
            }
            submit()
            assertEquals(listOf("first"), sent)
            assertEquals("", draft.value)
            assertTrue(UiText.sending in drawerTextNodes(view))
            draft.value = "second"
            settleLayout(view)
            submit()
            assertEquals("", draft.value)
            draft.value = "next draft"
            settleLayout(view)
            responses[0].complete(false)
            settleLayout(view)
            assertEquals(listOf("first", "second"), sent)
            assertEquals("next draft", draft.value)
            responses[1].complete(true)
            settleLayout(view)
            assertEquals("next draft", draft.value)
            val retry = drawerTextNodes(view).getValue(UiText.retry).center
            press(view, retry.x, retry.y)
            settleLayout(view)
            assertEquals(listOf("first", "second", "first"), sent)
            assertEquals("next draft", draft.value)
            responses[2].complete(true)
            settleLayout(view)
            assertFalse(UiText.sending in drawerTextNodes(view))
            assertFalse(UiText.retry in drawerTextNodes(view))
            submit()
            assertEquals("", draft.value)
            responses[3].complete(true)
            settleLayout(view)
            assertEquals(listOf("first", "second", "first", "next draft"), sent)
            assertEquals("", draft.value)
        }) {
            chatFixture(ws.copy(messagesLoaded = true), draft.value, { draft.value = it }, send = {
                sent.add(it)
                responses[sent.lastIndex].await()
            })
        }
    }

    @Test fun drawerFilesOffersBindFolderForTaskProject() {
        val project = ProjectInfo(
            id = "proj-chord",
            name = "chord",
            root = "",
            hostId = "desktop",
            leadWorkspaceId = "ws-chord",
            createdAt = 1L,
            taskProject = true,
        )
        val lead = WorkspaceInfo(
            id = "ws-chord",
            name = "chord",
            project = "",
            hostId = "desktop",
            cwd = "",
            task = true,
            projectLink = ProjectLink("proj-chord", "lead"),
        )
        var bound: ProjectInfo? = null
        draw(null, after = { view ->
            val root = (view as? ComposeView)?.getChildAt(0)
            val owner = root?.javaClass?.getMethod("getSemanticsOwner")?.invoke(root)
                as? androidx.compose.ui.semantics.SemanticsOwner
            val nodes = mutableListOf<androidx.compose.ui.semantics.SemanticsNode>()
            fun walk(n: androidx.compose.ui.semantics.SemanticsNode) {
                nodes.add(n)
                n.children.forEach(::walk)
            }
            owner?.unmergedRootSemanticsNode?.let(::walk)
            val bindNode = nodes.firstOrNull { node ->
                node.config.getOrNull(androidx.compose.ui.semantics.SemanticsProperties.Text)
                    ?.any { it.text == UiText.bind_folder } == true
            }
            assertNotNull("Expected Bind folder CTA in Files empty state", bindNode)
            val clickable = generateSequence(bindNode) { it.parent }.firstOrNull {
                it.config.getOrNull(androidx.compose.ui.semantics.SemanticsActions.OnClick) != null
            }
            assertNotNull("Expected Bind folder CTA to be clickable", clickable)
            clickable!!.config.getOrNull(androidx.compose.ui.semantics.SemanticsActions.OnClick)!!.action?.invoke()
            settleLayout(view)
            assertEquals("proj-chord", bound?.id)
        }) {
            fogsong.yoke.ui.screens.drawer.DrawerFilesPanel(
                workspace = lead,
                connected = true,
                client = null,
                treeState = androidx.compose.runtime.remember { fogsong.yoke.ui.screens.drawer.DrawerFilesTreeState() },
                expandedDirs = androidx.compose.runtime.remember { androidx.compose.runtime.mutableStateMapOf() },
                listState = androidx.compose.foundation.lazy.rememberLazyListState(),
                bindableProject = project,
                onBindFolder = { bound = it },
                onOpenFile = { _, _, _ -> },
                onGoToSessions = {},
            )
        }
    }

    @Test fun markdownRendersMermaidFlowchartAndTogglesSource() {
        val md = """
            ```mermaid
            flowchart TD
                A["1. 读取语境<br/>光标左512字 KV / 右128字 FIM / 本文L2热词 / 括号栈"] --> B["2. 每按一键 (&lt;1ms 音节图)<br/>全拼 + 前缀简拼 + 模糊/错拼 + 英文 + 符号边"]
                B --> C["3. 24.8M ChordLM 增量打分<br/>融合：按键代价 + 模型语义 + L2文档记忆 + 有门控个人记忆"]
                C --> D["4. 滞回防闪烁 & 分段展示<br/>高置信段正常显示，低置信段轻微弱提示"]
                D --> E{"结果对了？"}
                E -- "对了：空格上屏" --> F["5a. 高置信下词预测 + 键盘符号键位高亮<br/>(候选栏绝不塞符号)"]
                E -- "某段错了：一动纠正" --> G["5b. 点错段换词(余段自动重算) / 以词定字 / 长按别再出"]
                G --> F
                F --> H["6. 延迟结算 (~8秒定稿后对比)<br/>只学定稿与回改信号；全删丢弃；粘贴只进本文L2"]
            ```
        """.trimIndent()
        draw("mermaid_chord", after = { view ->
            val root = (view as? ComposeView)?.getChildAt(0)
            val owner = root?.javaClass?.getMethod("getSemanticsOwner")?.invoke(root)
                as? androidx.compose.ui.semantics.SemanticsOwner
            val nodes = mutableListOf<androidx.compose.ui.semantics.SemanticsNode>()
            fun walk(n: androidx.compose.ui.semantics.SemanticsNode) {
                nodes.add(n)
                n.children.forEach(::walk)
            }
            owner?.unmergedRootSemanticsNode?.let(::walk)
            val sourceBtn = nodes.firstOrNull { node ->
                node.config.getOrNull(androidx.compose.ui.semantics.SemanticsProperties.Text)
                    ?.any { it.text == UiText.source_label } == true
            }
            assertNotNull("Expected Source toggle button on Mermaid card", sourceBtn)
        }) {
            Box(Modifier.fillMaxSize().background(LocalBloomColors.current.bg).padding(12.dp)) {
                MarkdownView(markdown = md, selectable = false)
            }
        }
    }

    @Composable
    private fun chatFixture(
        thread: WorkspaceInfo, draft: String = "", change: (String) -> Unit = {},
        older: (Long) -> Unit = {}, block: (Boolean) -> Unit = {}, send: suspend (String) -> Boolean = { true },
    ) {
        val loader = androidx.compose.runtime.remember {
            ImageLoader(org.robolectric.RuntimeEnvironment.getApplication(), { okhttp3.OkHttpClient() }, { null })
        }
        val scope = androidx.compose.runtime.rememberCoroutineScope()
        val outbox = androidx.compose.runtime.remember { ChatOutbox(scope) { item, _ -> send(item.draft.text) } }
        ChatScreen(state, thread, AppearancePrefs(), loader, draft, onDraftChange = change, onDraftSubmitted = { change("") }, onOpenDrawer = {},
            onOpenBoard = {}, onOpenFiles = { _, _, _ -> }, onNewChat = {}, onNewProject = {},
            onLoadOlder = { _, before -> older(before) }, onRefreshMessages = {}, onLoadMessageDetails = { _, _ -> },
            onLoadSubagentEvents = { _, _, _ -> }, onCancelSubagent = { _, _, _ -> },
            outbox = outbox, onForwardMessage = { _, _, _ -> },
            onAddAgent = { _, _, _, _, _, _ -> }, onRemoveAgent = { _, _ -> }, onClearContext = { _, _ -> },
            onGrantSearch = { _, _, _ -> }, onCancelSearch = {}, onRetrySearch = {}, onOpenShared = { _, _ -> },
            onExtractImages = { _, _, _ -> }, onAgentCommand = { _, _, _ -> }, onRefreshModels = {},
            onCancelWakeup = { _, _ -> }, onInterrupt = { _, _ -> }, onAbort = { _, _ -> },
            onCancelQueued = { _, _ -> }, onToggleArchive = {}, onDrawerGesturesBlocked = block,
            onDownloadUrl = { _, _ -> })
    }

    private fun settleLayout(view: View, frames: Int = 42) {
        val looper = shadowOf(Looper.getMainLooper())
        repeat(frames) {
            androidx.compose.runtime.snapshots.Snapshot.sendApplyNotifications()
            looper.idleFor(16, TimeUnit.MILLISECONDS)
            // The Robolectric parent can reuse an exact-size measurement while
            // Compose has a pending child remeasure (e.g. an expanding sheet).
            (view as? ComposeView)?.getChildAt(0)?.forceLayout()
            view.requestLayout()
            view.measure(View.MeasureSpec.makeMeasureSpec(720, View.MeasureSpec.EXACTLY),
                View.MeasureSpec.makeMeasureSpec(1600, View.MeasureSpec.EXACTLY))
            view.layout(0, 0, 720, 1600)
        }
    }

    private fun draw(name: String?, after: (View) -> Unit = {}, content: @Composable () -> Unit) {
        val controller = Robolectric.buildActivity(ComponentActivity::class.java).setup()
        val main = android.os.Handler(Looper.getMainLooper()).asCoroutineDispatcher()
        val clock = object : androidx.compose.runtime.MonotonicFrameClock {
            override suspend fun <R> withFrameNanos(onFrame: (Long) -> R): R {
                delay(16)
                return onFrame(android.os.SystemClock.uptimeMillis() * 1_000_000L)
            }
        }
        val scope = CoroutineScope(SupervisorJob() + main + clock)
        val recomposer = androidx.compose.runtime.Recomposer(scope.coroutineContext)
        scope.launch { recomposer.runRecomposeAndApplyChanges() }
        try {
            val activity = controller.get()
            val compose = ComposeView(activity)
            compose.setParentCompositionContext(recomposer)
            activity.setContentView(compose)
            compose.setContent { BloomExpressiveTheme(AppearancePrefs(tone = BloomTone.JADE), false, content) }
            val looper = shadowOf(Looper.getMainLooper())
            looper.idleFor(800, TimeUnit.MILLISECONDS)
            val view = compose
            fun exact(px: Int) = View.MeasureSpec.makeMeasureSpec(px, View.MeasureSpec.EXACTLY)
            view.measure(exact(720), exact(1600))
            view.layout(0, 0, 720, 1600)
            settleLayout(view)
            after(view)
            // SharedTransitionLayout uses a RenderNode that a software bitmap cannot draw.
            if (name != null) capture(view, name)
        } finally {
            recomposer.cancel()
            scope.cancel()
            controller.pause().stop().destroy()
        }
    }

    private fun capture(view: View, name: String) {
        val image = Bitmap.createBitmap(720, 1600, Bitmap.Config.ARGB_8888)
        view.draw(Canvas(image))
        val colors = mutableSetOf<Int>()
        for (x in 0 until 720 step 6) for (y in 0 until 1600 step 6) colors.add(image.getPixel(x, y))
        assertTrue("Expected text and surfaces in $name, got ${colors.size} colors", colors.size > 12)
        val folder = File("build/reports/bloom").apply { mkdirs() }
        File(folder, "$name.png").outputStream().use { image.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }
}
