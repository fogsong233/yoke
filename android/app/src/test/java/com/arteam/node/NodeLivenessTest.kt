package com.arteam.node

import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.Message
import android.os.MessageQueue
import android.os.Messenger
import android.os.ParcelFileDescriptor
import android.system.StructPollfd
import java.io.FileDescriptor
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.shadows.ShadowLinux
import org.robolectric.shadows.ShadowPausedMessageQueue
import org.robolectric.util.ReflectionHelpers

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], manifest = Config.NONE, shadows = [NodeLivenessTest.PipeOs::class, NodeLivenessTest.PipeQueue::class])
class NodeLivenessTest {
    @Implements(className = "libcore.io.Linux", isInAndroidSdk = false)
    class PipeOs : ShadowLinux() {
        @Implementation fun poll(fds: Array<StructPollfd>, timeoutMs: Int) = if (writerOpen) 0 else 1

        companion object {
            var writerOpen = true
        }
    }

    @Implements(MessageQueue::class)
    class PipeQueue : ShadowPausedMessageQueue() {
        @Implementation fun addOnFileDescriptorEventListener(
            fd: FileDescriptor, events: Int, listener: MessageQueue.OnFileDescriptorEventListener,
        ) {
            registered = listener
        }

        @Implementation fun removeOnFileDescriptorEventListener(fd: FileDescriptor) {
            registered = null
        }

        companion object {
            var registered: MessageQueue.OnFileDescriptorEventListener? = null
        }
    }

    @Test fun pipeClosureDiscardsQueuedRequestsAndRevokesWithoutAnUnbindOrAnotherBinderMessage() {
        PipeOs.writerOpen = true
        PipeQueue.registered = null
        val controller = Robolectric.buildService(AndroidNodeService::class.java).create()
        val (readEnd, writeEnd) = ParcelFileDescriptor.createPipe()
        try {
            val node = controller.get()
            val binder = requireNotNull(node.onBind(Intent(node, AndroidNodeService::class.java)
                .setData(Uri.parse("arteam-node://binding/test"))))
            val endpoint = Messenger(binder)
            val events = mutableListOf<Int>()
            val reply = Messenger(Handler(Looper.getMainLooper()) { events.add(it.what); true })
            fun send(what: Int, text: String? = null) {
                endpoint.send(Message.obtain(null, what).apply {
                    replyTo = reply
                    data.putString("page", "owner")
                    data.putBoolean("visible", true)
                    if (what == NodeIpc.CONNECT) data.putParcelable("lifetime", readEnd)
                    if (text != null) data.putString("text", text)
                })
            }
            val looper = shadowOf(Looper.getMainLooper())
            send(NodeIpc.CONNECT)
            looper.idle()
            assertEquals(listOf(NodeIpc.PACKET), events)
            val leases: ControlLeases = ReflectionHelpers.getField(node, "leases")
            leases.grant("owner", LeaseHolder.HUMAN, null, 10_000)
            looper.idle()
            events.clear()

            send(NodeIpc.PACKET, json("type" to "surface_list").toString())
            writeEnd.close()
            PipeOs.writerOpen = false
            looper.idle()
            assertTrue("Requests queued before failure must be discarded even before the fd callback", events.isEmpty())

            val listener = requireNotNull(PipeQueue.registered)
            listener.onFileDescriptorEvents(readEnd.fileDescriptor, MessageQueue.OnFileDescriptorEventListener.EVENT_ERROR)
            assertNull("Closing the pipe alone must revoke control", leases.current())
            assertNull(PipeQueue.registered)
        } finally {
            controller.destroy()
            readEnd.close()
            writeEnd.close()
        }
    }
}
