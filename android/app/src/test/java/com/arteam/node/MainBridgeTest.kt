package com.arteam.node

import android.content.ComponentName
import android.content.Context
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

        override fun postMessage(message: String) {
            events.add(JSONArray(message).getString(0))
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

    private fun withActivity(block: (MainActivity, ShadowApplication, WebPort) -> Unit) {
        FailingMessenger.failOn = emptySet()
        val context = RuntimeEnvironment.getApplication()
        val app = shadowOf(context)
        val binder = Messenger(Handler(Looper.getMainLooper()) { message ->
            if (message.what == NodeIpc.DESCRIBE) {
                message.replyTo.send(Message.obtain(null, NodeIpc.READY).apply { data.putString("hostId", "android-test") })
            }
            true
        })
        app.setComponentNameAndServiceForBindService(ComponentName(context, AndroidNodeService::class.java), binder.binder)
        context.getSharedPreferences("settings", Context.MODE_PRIVATE).edit()
            .putString("center", "https://center.example/").commit()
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

    private fun fromWeb(activity: MainActivity, port: WebPort, command: String, body: String? = null) {
        val message = JSONArray().put(command).put("00000000000000000000000000000001").put(body).toString()
        ReflectionHelpers.callInstanceMethod<Unit>(activity, "fromWeb",
            ClassParameter.from(String::class.java, message), ClassParameter.from(JavaScriptReplyProxy::class.java, port))
    }
}
