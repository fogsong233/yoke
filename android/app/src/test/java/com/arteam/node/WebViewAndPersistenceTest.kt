package com.arteam.node

import android.app.Activity
import android.content.ClipData
import android.content.ComponentName
import android.content.Intent
import android.graphics.Color
import android.graphics.Insets
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.Message
import android.os.Messenger
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.widget.FrameLayout
import androidx.webkit.JavaScriptReplyProxy
import java.util.Base64
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.util.ReflectionHelpers

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], manifest = Config.NONE)
class WebViewAndPersistenceTest {
    @Test fun fileChooserIntentSupportsSingleMultipleAndMimeFilters() {
        val singleImage = WebViewFileHelper.buildFileChooserIntent(
            arrayOf("image/*"),
            WebChromeClient.FileChooserParams.MODE_OPEN,
        )
        assertEquals(Intent.ACTION_GET_CONTENT, singleImage.action)
        assertEquals("image/*", singleImage.type)
        assertFalse(singleImage.getBooleanExtra(Intent.EXTRA_ALLOW_MULTIPLE, false))

        val multiMixed = WebViewFileHelper.buildFileChooserIntent(
            arrayOf(".png", "application/pdf"),
            WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE,
        )
        assertEquals("*/*", multiMixed.type)
        assertTrue(multiMixed.getBooleanExtra(Intent.EXTRA_ALLOW_MULTIPLE, false))
        assertArrayEquals(
            arrayOf("image/png", "application/pdf"),
            multiMixed.getStringArrayExtra(Intent.EXTRA_MIME_TYPES),
        )

        val anyFile = WebViewFileHelper.buildFileChooserIntent(
            arrayOf("*/*"),
            WebChromeClient.FileChooserParams.MODE_OPEN,
        )
        assertEquals("*/*", anyFile.type)
        assertNull(anyFile.getStringArrayExtra(Intent.EXTRA_MIME_TYPES))
    }

    @Test fun fileChooserResultParserHandlesCancelSingleAndClipDataMultiple() {
        assertNull(WebViewFileHelper.parseFileChooserResult(Activity.RESULT_CANCELED, Intent()))
        assertNull(WebViewFileHelper.parseFileChooserResult(Activity.RESULT_OK, null))

        val uri1 = Uri.parse("content://media/external/images/1")
        val uri2 = Uri.parse("content://media/external/images/2")
        val singleIntent = Intent().setData(uri1)
        assertArrayEquals(arrayOf(uri1), WebViewFileHelper.parseFileChooserResult(Activity.RESULT_OK, singleIntent))

        val clip = ClipData.newRawUri("img1", uri1).apply { addItem(ClipData.Item(uri2)) }
        val multiIntent = Intent().apply { clipData = clip }
        assertArrayEquals(arrayOf(uri1, uri2), WebViewFileHelper.parseFileChooserResult(Activity.RESULT_OK, multiIntent))
    }

    @Test fun sanitizeFileNameAndParseDataUrlHandleEdgeCasesSafely() {
        assertEquals("report.csv", WebViewFileHelper.sanitizeFileName("../../report.csv", "text/csv"))
        assertEquals("photo.png", WebViewFileHelper.sanitizeFileName("photo", "image/png"))
        assertTrue(WebViewFileHelper.sanitizeFileName("...", "text/plain").endsWith(".txt"))

        val b64 = Base64.getEncoder().encodeToString("hello world".toByteArray(Charsets.UTF_8))
        val (mime1, bytes1) = WebViewFileHelper.parseDataUrl("data:text/plain;base64,$b64")
        assertEquals("text/plain", mime1)
        assertEquals("hello world", bytes1.toString(Charsets.UTF_8))

        val (mime2, bytes2) = WebViewFileHelper.parseDataUrl("data:application/json,%7B%22ok%22%3Atrue%7D")
        assertEquals("application/json", mime2)
        assertEquals("""{"ok":true}""", bytes2.toString(Charsets.UTF_8))

        assertThrows(IllegalArgumentException::class.java) {
            WebViewFileHelper.parseDataUrl("data:application/octet-stream;base64,$b64", maxBytes = 4)
        }
    }

    @Test fun downloadOriginGuardAllowsOnlySameOriginMainFrameAndBlocksCrossOriginOrSubframeDownloads() {
        val origin = "https://center.example"
        val mainPage = "https://center.example/workbench"

        // Same-origin HTTP/HTTPS, blob, and main-frame data URLs are allowed
        assertTrue(WebViewFileHelper.isAllowedDownload("https://center.example/api/files/1.pdf", mainPage, origin))
        assertTrue(WebViewFileHelper.isAllowedDownload("blob:https://center.example/550e8400-e29b-41d4-a716-446655440000", mainPage, origin))
        assertTrue(WebViewFileHelper.isAllowedDownload("data:text/plain;base64,aGk=", mainPage, origin))

        // Cross-origin HTTP/HTTPS, lookalike subdomain, cross-origin blob, opaque blob, and non-HTTP schemes are blocked
        assertFalse(WebViewFileHelper.isAllowedDownload("https://evil.example/payload.apk", mainPage, origin))
        assertFalse(WebViewFileHelper.isAllowedDownload("https://center.example.evil.com/a.zip", mainPage, origin))
        assertFalse(WebViewFileHelper.isAllowedDownload("http://center.example/a.zip", mainPage, origin))
        assertFalse(WebViewFileHelper.isAllowedDownload("blob:https://evil.example/uuid", mainPage, origin))
        assertFalse(WebViewFileHelper.isAllowedDownload("blob:http://evil.example/uuid", mainPage, origin))
        assertFalse(WebViewFileHelper.isAllowedDownload("blob:https://center.example.evil.com/uuid", mainPage, origin))
        assertFalse(WebViewFileHelper.isAllowedDownload("blob:null/uuid", mainPage, origin))
        assertFalse(WebViewFileHelper.isAllowedDownload("file:///etc/hosts", mainPage, origin))

        // Off-origin or missing main-frame URL blocks everything including data: and same-origin links
        assertFalse(WebViewFileHelper.isAllowedDownload("data:text/plain;base64,aGk=", "https://evil.example/frame", origin))
        assertFalse(WebViewFileHelper.isAllowedDownload("https://center.example/api/files/1.pdf", "https://evil.example/", origin))
        assertFalse(WebViewFileHelper.isAllowedDownload("data:text/plain;base64,aGk=", null, origin))

        // WebViewDownloadManager refuses cross-origin downloads without triggering blob fetch
        val statuses = mutableListOf<String>()
        var blobFetched = false
        WebViewDownloadManager(RuntimeEnvironment.getApplication()) { statuses.add(it) }.use { mgr ->
            assertFalse(mgr.handleDownload(
                url = "blob:https://evil.example/uuid",
                userAgent = null,
                contentDisposition = null,
                mimeType = "application/octet-stream",
                pageUrl = mainPage,
                allowedOrigin = origin,
            ) { _, _, _ -> blobFetched = true })
            assertFalse(blobFetched)
            assertTrue(statuses.any { it.contains("拦截") })
        }
    }

    @Test fun nodeStorePersistsCenterConfigAndCodexSelectionAcrossRestart() {
        val context = RuntimeEnvironment.getApplication()
        val dbName = "persist-test-${System.nanoTime()}.db"
        val token = "p".repeat(43)
        val savedConfig = CenterConfig.parse(json(
            "url" to "https://center.example/workbench",
            "id" to "pixel-9",
            "name" to "Pixel 9",
            "token" to token,
        ))
        val savedSelection = CodexSelection("gpt-5.4", "high")

        NodeStore(context, dbName).use { first ->
            first.setCenterConfig(savedConfig)
            first.setCodexSelection(savedSelection)
        }

        NodeStore(context, dbName).use { reopened ->
            assertEquals(savedConfig, reopened.centerConfig())
            assertEquals(savedSelection, reopened.codexSelection())
        }
        context.deleteDatabase(dbName)
    }

    @Test fun configuredCenterColdStartsDirectlyIntoWebViewAndBackDoesNotOpenSettings() {
        val context = RuntimeEnvironment.getApplication()
        val app = shadowOf(context)
        val binder = Messenger(Handler(Looper.getMainLooper()) { message ->
            if (message.what == NodeIpc.DESCRIBE) {
                message.replyTo.send(Message.obtain(null, NodeIpc.READY).apply {
                    data.putString("hostId", "android-saved")
                    data.putString("name", "Pixel")
                    data.putString("center", "https://center.example/workbench")
                })
            }
            true
        })
        app.setComponentNameAndServiceForBindService(ComponentName(context, AndroidNodeService::class.java), binder.binder)
        val controller = Robolectric.buildActivity(MainActivity::class.java).setup()
        try {
            val activity = controller.get()
            shadowOf(Looper.getMainLooper()).idle()

            val view: WebView? = ReflectionHelpers.getField(activity, "webView")
            assertNotNull("Configured Center must open WebView directly on cold start", view)
            assertEquals("https://center.example/workbench", shadowOf(view!!).lastLoadedUrl)
            assertNull("Must not open SettingsActivity on cold start", shadowOf(activity).nextStartedActivity)

            // Pressing back when WebView cannot go back must NOT jump to SettingsActivity.
            activity.onBackPressedDispatcher.onBackPressed()
            shadowOf(Looper.getMainLooper()).idle()
            assertNull("Back key must never erroneously open SettingsActivity", shadowOf(activity).nextStartedActivity)
        } finally {
            controller.pause().stop().destroy()
        }
    }

    @Test fun fileChooserCancelAlwaysCompletesPendingCallbackWithNull() {
        val context = RuntimeEnvironment.getApplication()
        val app = shadowOf(context)
        val binder = Messenger(Handler(Looper.getMainLooper()) { message ->
            if (message.what == NodeIpc.DESCRIBE) {
                message.replyTo.send(Message.obtain(null, NodeIpc.READY).apply {
                    data.putString("hostId", "android-saved")
                    data.putString("name", "Pixel")
                    data.putString("center", "https://center.example/workbench")
                })
            }
            true
        })
        app.setComponentNameAndServiceForBindService(ComponentName(context, AndroidNodeService::class.java), binder.binder)
        val controller = Robolectric.buildActivity(MainActivity::class.java).setup()
        try {
            val activity = controller.get()
            shadowOf(Looper.getMainLooper()).idle()
            var received = false
            var value: Array<Uri>? = arrayOf(Uri.parse("content://dummy"))
            val callback = ValueCallback<Array<Uri>> {
                received = true
                value = it
            }
            ReflectionHelpers.setField(activity, "filePathCallback", callback)
            ReflectionHelpers.callInstanceMethod<Unit>(activity, "cancelPendingFileChooser")
            assertTrue("Pending filePathCallback must always receive completion", received)
            assertNull("Cancelled filePathCallback must receive null to prevent WebView deadlock", value)
        } finally {
            controller.pause().stop().destroy()
        }
    }

    @Test fun mainActivityUsesTrueEdgeToEdgeAndOnlyPadsForImeWhileForwardingSystemBars() {
        val context = RuntimeEnvironment.getApplication()
        val app = shadowOf(context)
        val binder = Messenger(Handler(Looper.getMainLooper()) { message ->
            if (message.what == NodeIpc.DESCRIBE) {
                message.replyTo.send(Message.obtain(null, NodeIpc.READY).apply {
                    data.putString("hostId", "android-immersive")
                    data.putString("name", "Pixel")
                    data.putString("center", "https://center.example/workbench")
                })
            }
            true
        })
        app.setComponentNameAndServiceForBindService(ComponentName(context, AndroidNodeService::class.java), binder.binder)
        val controller = Robolectric.buildActivity(MainActivity::class.java).setup()
        try {
            val activity = controller.get()
            shadowOf(Looper.getMainLooper()).idle()

            assertEquals(Color.TRANSPARENT, activity.window.statusBarColor)
            assertEquals(Color.TRANSPARENT, activity.window.navigationBarColor)
            assertFalse(activity.window.isStatusBarContrastEnforced)
            assertFalse(activity.window.isNavigationBarContrastEnforced)
            assertEquals(
                WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES,
                activity.window.attributes.layoutInDisplayCutoutMode,
            )

            val layout: FrameLayout = ReflectionHelpers.getField(activity, "layout")
            val webView: WebView = ReflectionHelpers.getField(activity, "webView")
            var webViewTopInset = -1
            var webViewBottomInset = -1
            webView.setOnApplyWindowInsetsListener { _, insets ->
                val bars = insets.getInsets(WindowInsets.Type.systemBars())
                webViewTopInset = bars.top
                webViewBottomInset = bars.bottom
                insets
            }

            // Dispatch systemBars with no IME: root padding must remain 0 on all edges
            // and WebView must receive unmodified systemBars insets.
            val barsOnly = WindowInsets.Builder()
                .setInsets(WindowInsets.Type.systemBars(), Insets.of(12, 118, 12, 72))
                .setInsets(WindowInsets.Type.ime(), Insets.of(0, 0, 0, 0))
                .build()
            val returned1 = layout.dispatchApplyWindowInsets(barsOnly)
            assertEquals(0, layout.paddingLeft)
            assertEquals(0, layout.paddingTop)
            assertEquals(0, layout.paddingRight)
            assertEquals(0, layout.paddingBottom)
            assertEquals(118, webViewTopInset)
            assertEquals(72, webViewBottomInset)
            assertEquals(118, returned1.getInsets(WindowInsets.Type.systemBars()).top)
            assertEquals(72, returned1.getInsets(WindowInsets.Type.systemBars()).bottom)

            // When soft keyboard opens, only bottom IME padding is applied while top remains 0 (immersive).
            val withIme = WindowInsets.Builder()
                .setInsets(WindowInsets.Type.systemBars(), Insets.of(12, 118, 12, 72))
                .setInsets(WindowInsets.Type.ime(), Insets.of(0, 0, 0, 620))
                .build()
            layout.dispatchApplyWindowInsets(withIme)
            assertEquals(0, layout.paddingLeft)
            assertEquals(0, layout.paddingTop)
            assertEquals(0, layout.paddingRight)
            assertEquals(620, layout.paddingBottom)
            shadowOf(Looper.getMainLooper()).idle()
        } finally {
            controller.pause().stop().destroy()
        }
    }

    @Test fun webThemeReportsDynamicallyToggleSystemBarAppearanceAndResetOnNativeFallback() {
        val context = RuntimeEnvironment.getApplication()
        val app = shadowOf(context)
        val binder = Messenger(Handler(Looper.getMainLooper()) { message ->
            if (message.what == NodeIpc.DESCRIBE) {
                message.replyTo.send(Message.obtain(null, NodeIpc.READY).apply {
                    data.putString("hostId", "android-theme")
                    data.putString("name", "Pixel")
                    data.putString("center", "https://center.example/workbench")
                })
            }
            true
        })
        app.setComponentNameAndServiceForBindService(ComponentName(context, AndroidNodeService::class.java), binder.binder)
        val controller = Robolectric.buildActivity(MainActivity::class.java).setup()
        val port = object : JavaScriptReplyProxy() {
            override fun postMessage(message: String) = Unit
            override fun postMessage(arrayBuffer: ByteArray) = Unit
        }
        try {
            val activity = controller.get()
            shadowOf(Looper.getMainLooper()).idle()
            val docId = "00000000000000000000000000000002"
            fun sendWeb(vararg args: Any) {
                val msg = JSONArray().apply { args.forEach(::put) }.toString()
                ReflectionHelpers.callInstanceMethod<Unit>(
                    activity,
                    "fromWeb",
                    ReflectionHelpers.ClassParameter.from(String::class.java, msg),
                    ReflectionHelpers.ClassParameter.from(JavaScriptReplyProxy::class.java, port),
                )
            }

            sendWeb("ready", docId)
            assertFalse(ReflectionHelpers.getField(activity, "lightSystemBars"))

            // Wrong document ID must be ignored.
            sendWeb("systemBars", "ffffffffffffffffffffffffffffffff", true)
            assertFalse(ReflectionHelpers.getField(activity, "lightSystemBars"))

            // Light theme (e.g. Bloom) switches to dark status/nav bar icons.
            sendWeb("systemBars", docId, true)
            assertTrue(ReflectionHelpers.getField(activity, "lightSystemBars"))
            val expectedMask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or
                WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
            activity.window.insetsController?.let { controller ->
                assertEquals(expectedMask, controller.systemBarsAppearance and expectedMask)
            }

            // Dark theme switches back to light icons.
            sendWeb("systemBars", docId, false)
            assertFalse(ReflectionHelpers.getField(activity, "lightSystemBars"))
            activity.window.insetsController?.let { controller ->
                assertEquals(0, controller.systemBarsAppearance and expectedMask)
            }

            // Returning to native dark error/setup screen resets lightSystemBars to false.
            sendWeb("systemBars", docId, true)
            assertTrue(ReflectionHelpers.getField(activity, "lightSystemBars"))
            ReflectionHelpers.callInstanceMethod<Unit>(
                activity,
                "loadFailed",
                ReflectionHelpers.ClassParameter.from(String::class.java, "network error"),
            )
            assertFalse(ReflectionHelpers.getField(activity, "lightSystemBars"))
        } finally {
            controller.pause().stop().destroy()
        }
    }
}
