package com.arteam.node

import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.os.Message
import android.os.Messenger
import android.os.ParcelFileDescriptor
import java.io.FileDescriptor
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ServiceController
import org.robolectric.annotation.Config
import org.robolectric.util.ReflectionHelpers

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], manifest = Config.NONE)
class NodeLivenessTest {
    private class TestPipeMonitor : PagePipeMonitor {
        @Volatile var writerOpen = true
        var onClosed: (() -> Unit)? = null
            private set

        override fun isOpen(descriptor: FileDescriptor) = writerOpen

        override fun watch(descriptor: FileDescriptor, onClosed: () -> Unit) {
            this.onClosed = onClosed
        }

        override fun unwatch(descriptor: FileDescriptor) {
            onClosed = null
        }
    }

    @Test fun pipeClosureDiscardsQueuedRequestsAndRevokesWithoutAnUnbindOrAnotherBinderMessage() = withConnection { client ->
        val leases: ControlLeases = ReflectionHelpers.getField(client.node, "leases")
        leases.grant("owner", LeaseHolder.HUMAN, null, 10_000)
        client.idle()
        client.replies.clear()

        client.request(json("type" to "surface_list"))
        client.closeWriter()
        client.idle()
        assertTrue("Requests queued before failure must be discarded even before the fd callback", client.replies.isEmpty())

        requireNotNull(client.monitor.onClosed).invoke()
        assertNull("Closing the pipe alone must revoke control", leases.current())
        assertNull(client.monitor.onClosed)
    }

    @Test fun surfaceListEchoesOnlyStringRequestIds() = withConnection { client ->
        client.replies.clear()
        val id = " barrier/确认 "
        client.request(json("type" to "surface_list", "requestId" to id))
        client.request(json("type" to "surface_list"))
        client.request(json("type" to "surface_list", "requestId" to 3))
        client.idle()

        assertEquals(3, client.replies.size)
        assertTrue(client.replies.all { it.getString("type") == "surface_list" })
        assertEquals(id, client.replies[0].getString("requestId"))
        assertFalse(client.replies[1].has("requestId"))
        assertFalse(client.replies[2].has("requestId"))
    }

    private class Connection(
        val node: AndroidNodeService,
        private val readEnd: ParcelFileDescriptor,
        private val writeEnd: ParcelFileDescriptor,
        val monitor: TestPipeMonitor,
    ) {
        val replies = mutableListOf<JSONObject>()
        private val endpoint = Messenger(node.onBind(Intent(node, AndroidNodeService::class.java)))
        private val reply = Messenger(Handler(Looper.getMainLooper()) {
            if (it.what == NodeIpc.PACKET) replies.add(JSONObject(requireNotNull(it.data.getString("text"))))
            true
        })

        fun connect() = send(NodeIpc.CONNECT)

        fun request(body: JSONObject) = send(NodeIpc.PACKET, body)

        fun closeWriter() {
            writeEnd.close()
            monitor.writerOpen = false
        }

        fun idle() = shadowOf(Looper.getMainLooper()).idle()

        private fun send(what: Int, body: JSONObject? = null) {
            endpoint.send(Message.obtain(null, what).apply {
                replyTo = reply
                data.putString("page", "owner")
                data.putBoolean("visible", true)
                if (what == NodeIpc.CONNECT) data.putParcelable(NodeIpc.LIFETIME, readEnd)
                if (body != null) data.putString("text", body.toString())
            })
        }
    }

    private fun withConnection(block: (Connection) -> Unit) {
        val monitor = TestPipeMonitor()
        val controller = ServiceController.of(AndroidNodeService(monitor), null).create()
        val (readEnd, writeEnd) = ParcelFileDescriptor.createPipe()
        try {
            val client = Connection(controller.get(), readEnd, writeEnd, monitor)
            client.connect()
            client.idle()
            assertEquals("surface_state", client.replies.single().getString("type"))
            block(client)
        } finally {
            controller.destroy()
            readEnd.close()
            writeEnd.close()
        }
    }
}
