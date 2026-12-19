package com.arteam.node

import android.content.ComponentName
import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.Message
import android.os.Messenger
import android.os.ParcelFileDescriptor
import android.os.TransactionTooLargeException
import android.webkit.WebResourceRequest
import android.webkit.WebView
import androidx.webkit.JavaScriptReplyProxy
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.shadows.ShadowApplication
import org.robolectric.shadows.ShadowMessenger
import org.robolectric.util.ReflectionHelpers
import org.robolectric.util.ReflectionHelpers.ClassParameter

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], manifest = Config.NONE, shadows = [MainBridgeTest.FailingMessenger::class])
class MainBridgeTest {
    @Implements(Messenger::class)
    class FailingMessenger : ShadowMessenger() {
        @Implementation override fun send(message: Message) {
            if (message.what in failOn) throw TransactionTooLargeException()
            super.send(message)
        }

        companion object {
            var failOn = emptySet<Int>()
        }
    }

    private class WebPort : JavaScriptReplyProxy() {
        val events = mutableListOf<String>()
        val replies = mutableListOf<JSONArray>()

        override fun postMessage(message: String) {
            val envelope = JSONArray(message)
            events.add(envelope.getString(0))
            replies.add(envelope)
        }

        override fun postMessage(arrayBuffer: ByteArray) = Unit
    }

    @Test fun failedPacketNotifiesTheDocumentAndUnbindsEvenWhenTheBinderIsAlive() = withActivity { activity, app, port ->
        val original = app.boundServiceConnections.single()
        FailingMessenger.failOn = setOf(NodeIpc.PACKET, NodeIpc.DISCONNECT)
        fromWeb(activity, port, "text", json("type" to "surface_lease_revoke").toString())

        assertEquals(listOf("ready", "disconnect"), port.events)
        assertTrue(app.unboundServiceConnections.contains(original))
    }

    @Test fun aFailedPacketClosesTheIndependentLifetimeWithoutAnotherBinderSend() = withActivity { activity, _, port ->
        val connect = ShadowMessenger.getLastMessageSent()
        assertEquals(NodeIpc.CONNECT, connect.what)
        assertNotNull(connect.data.getParcelable("lifetime", ParcelFileDescriptor::class.java))
        val page: Any = ReflectionHelpers.getField(activity, "page")
        val writer: ParcelFileDescriptor = ReflectionHelpers.getField(page, "lifetime")
        val descriptor = writer.fileDescriptor
        assertTrue(descriptor.valid())

        FailingMessenger.failOn = setOf(NodeIpc.PACKET, NodeIpc.DISCONNECT)
        fromWeb(activity, port, "text", json("type" to "surface_lease_revoke").toString())

        assertFalse(descriptor.valid())
    }

    @Test fun failedDisconnectUnbindsEvenWhenTheBinderIsAlive() = withActivity { activity, app, port ->
        val original = app.boundServiceConnections.single()
        FailingMessenger.failOn = setOf(NodeIpc.DISCONNECT)
        fromWeb(activity, port, "close")

        assertEquals(listOf("ready", "disconnect"), port.events)
        assertTrue(app.unboundServiceConnections.contains(original))
    }

    @Test fun anInterceptedExternalNavigationLeavesTheCurrentDocumentConnected() = withActivity { activity, _, port ->
        val view: WebView = ReflectionHelpers.getField(activity, "webView")
        val request = object : WebResourceRequest {
            override fun getUrl() = Uri.parse("https://external.example/article")
            override fun isForMainFrame() = true
            override fun isRedirect() = false
            override fun hasGesture() = true
            override fun getMethod() = "GET"
            override fun getRequestHeaders() = emptyMap<String, String>()
        }
        assertTrue(view.webViewClient.shouldOverrideUrlLoading(view, request))
        fromWeb(activity, port, "text", json("type" to "surface_list").toString())

        assertEquals(listOf("ready"), port.events)
        assertEquals(NodeIpc.PACKET, ShadowMessenger.getLastMessageSent().what)
    }

    @Test fun nativeSettingsAndLoginUseTheCurrentDocumentAndOnlySubscriptionModes() = withActivity { activity, _, port ->
        fromWeb(activity, port, "openSettings", 1, document = "10000000000000000000000000000001")
        assertNull(shadowOf(activity).nextStartedActivity)
        fromWeb(activity, port, "openSettings", 2)
        val settings = shadowOf(activity).nextStartedActivity
        assertEquals(SettingsActivity::class.java.name, settings.component?.className)
        assertEquals(true, port.replies.last().getBoolean(2))

        fromWeb(activity, port, "startLogin", 3, "device")
        val login = shadowOf(activity).nextStartedActivity
        assertEquals("device", login.getStringExtra(NodeIpc.LOGIN_MODE))
        fromWeb(activity, port, "startLogin", 4, "apiKey")
        assertFalse(port.replies.last().getBoolean(2))
        assertNull(shadowOf(activity).nextStartedActivity)
    }

    @Test fun nativeStatusIsCorrelatedToTheActiveDocumentAndStopsOnDisconnect() = withActivity { activity, _, port ->
        fromWeb(activity, port, "status", 7)
        shadowOf(Looper.getMainLooper()).idle()
        val reply = port.replies.last()
        assertEquals("native", reply.getString(0))
        assertEquals(7, reply.getInt(1))
        assertEquals("android-test", reply.getJSONObject(2).getString("hostId"))
        fromWeb(activity, port, "close")
        fromWeb(activity, port, "status", 8)
        shadowOf(Looper.getMainLooper()).idle()
        assertEquals("disconnect", port.events.last())
    }

    private fun withActivity(block: (MainActivity, ShadowApplication, WebPort) -> Unit) {
        FailingMessenger.failOn = emptySet()
        val context = RuntimeEnvironment.getApplication()
        val app = shadowOf(context)
        val binder = Messenger(Handler(Looper.getMainLooper()) { message ->
            if (message.what == NodeIpc.DESCRIBE) {
                message.replyTo.send(Message.obtain(null, NodeIpc.READY).apply {
                    data.putString("hostId", "android-test")
                    data.putString("center", "https://center.example/")
                })
            }
            if (message.what == NodeIpc.BRIDGE_STATUS) {
                val request = message.data
                message.replyTo.send(Message.obtain(null, NodeIpc.BRIDGE_STATUS).apply {
                    data.putString("page", request.getString("page"))
                    data.putInt("request", request.getInt("request"))
                    data.putString("text", json("hostId" to "android-test").toString())
                })
            }
            true
        })
        app.setComponentNameAndServiceForBindService(ComponentName(context, AndroidNodeService::class.java), binder.binder)
        val controller = Robolectric.buildActivity(MainActivity::class.java).setup()
        try {
            val activity = controller.get()
            shadowOf(Looper.getMainLooper()).idle()
            val port = WebPort()
            fromWeb(activity, port, "ready")
            assertEquals(listOf("ready"), port.events)
            block(activity, app, port)
        } finally {
            FailingMessenger.failOn = emptySet()
            controller.pause().stop().destroy()
        }
    }

    private fun fromWeb(
        activity: MainActivity, port: WebPort, command: String, body: Any? = null, mode: String? = null,
        document: String = "00000000000000000000000000000001",
    ) {
        val message = JSONArray().put(command).put(document).put(body).put(mode).toString()
        ReflectionHelpers.callInstanceMethod<Unit>(activity, "fromWeb",
            ClassParameter.from(String::class.java, message), ClassParameter.from(JavaScriptReplyProxy::class.java, port))
    }
}
