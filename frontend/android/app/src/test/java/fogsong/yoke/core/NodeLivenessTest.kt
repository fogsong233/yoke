package fogsong.yoke.core

import fogsong.yoke.AndroidNodeService
import fogsong.yoke.PagePipeMonitor
import fogsong.yoke.ProjectionPromptNotification
import fogsong.yoke.control.ControlLeases
import fogsong.yoke.control.LeaseHolder
import fogsong.yoke.surface.SCREEN_ID
import fogsong.yoke.surface.ScreenCaptureManager

import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.os.Message
import android.os.Messenger
import android.os.ParcelFileDescriptor
import java.io.FileDescriptor
import java.util.concurrent.CompletableFuture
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

    @Test fun visibleBoundPageCanEmergencyStopOtherOwnersButOrdinaryRevokesStayScoped() = withConnection(bound = true) { client ->
        val leases: ControlLeases = ReflectionHelpers.getField(client.node, "leases")
        val other = leases.grant("center:other", LeaseHolder.HUMAN, null, 10_000)
        val stop = client.surface("surface_lease_revoke").put("reason", "emergency-stop")
        client.request(client.surface("surface_lease_revoke").put("reason", "preview-closed"))
        client.request(client.surface("surface_lease_revoke").put("reason", "emergency-stop")
            .put("leaseId", other.permit.leaseId))
        client.visible(false)
        client.request(stop)
        client.idle()
        assertEquals(other, leases.current())

        client.visible(true)
        client.request(stop)
        client.idle()
        assertNull(leases.current())
        assertEquals("idle", client.replies.last().getJSONObject("surface").getString("controlMode"))
        leases.grant("center:other", LeaseHolder.AI, "workspace", 10_000)
        client.request(stop)
        client.idle()
        assertNull(leases.current())
    }

    @Test fun unboundPageCannotEmergencyStopAnotherController() = withConnection { client ->
        val leases: ControlLeases = ReflectionHelpers.getField(client.node, "leases")
        val other = leases.grant("center:other", LeaseHolder.HUMAN, null, 10_000)
        client.request(client.surface("surface_lease_revoke").put("reason", "emergency-stop"))
        client.idle()
        assertEquals(other, leases.current())
    }

    @Test fun staleOrMalformedLocalInputGeometryNeverReachesDriver() = withConnection { client ->
        val leases: ControlLeases = ReflectionHelpers.getField(client.node, "leases")
        val capture: ScreenCaptureManager = ReflectionHelpers.getField(client.node, "capture")
        ReflectionHelpers.setField(client.node, "authorizedProjection", capture.generation())
        client.request(client.surface("surface_watch").put("tier", "direct"))
        client.idle()
        val lease = leases.grant("owner", LeaseHolder.HUMAN, null, 10_000)
        val current = ReflectionHelpers.getField<Long>(client.node, "geometryEpoch")
        val input = client.surface("surface_human_input").put("leaseId", lease.permit.leaseId)
            .put("inputSeq", 1L)
            .put("input", json("type" to "tap", "x" to 10, "y" to 20))
        client.request(input.put("geometryEpoch", current - 1))
        client.request(input.put("geometryEpoch", current.toString()))
        client.request(input.put("geometryEpoch", JSONObject.NULL))
        client.idle()
        val errors = client.replies.filter { it.string("type") == "node_error" }
        assertEquals(List(3) { "Surface geometry changed" }, errors.map { it.string("error") })
        assertEquals("stale", client.replies.single { it.string("type") == "surface_input_receipt" }.string("status"))
        assertEquals(lease, leases.current())
    }

    @Test fun cancelledAiCaptureWithdrawsItsProjectionPromptAndKeepsTheSessionLease() = withConnection { client ->
        val leases: ControlLeases = ReflectionHelpers.getField(client.node, "leases")
        val notice: ProjectionPromptNotification = ReflectionHelpers.getField(client.node, "projectionNotice")
        val permit = leases.grantScopedAi("workspace").permit
        fun awaitProjection() = ReflectionHelpers.callInstanceMethod<CompletableFuture<Unit>>(
            client.node, "awaitVisualProjection", ReflectionHelpers.ClassParameter.from(Function0::class.java) { true },
        )

        val first = awaitProjection()
        assertTrue(notice.pending)
        first.cancel(false)
        client.idle()
        assertFalse(notice.pending)
        assertTrue(leases.live(permit))

        client.request(client.surface("surface_watch").put("tier", "server"))
        client.idle()
        val watched = awaitProjection()
        assertTrue(notice.pending)
        watched.cancel(false)
        client.idle()
        assertTrue(notice.pending)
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

        private val hostId: String = ReflectionHelpers.getField(node, "hostId")

        fun connect(bound: Boolean) {
            if (bound) send(NodeIpc.SETTINGS_SAVE_CENTER, json(
                "url" to "https://center.example/", "id" to hostId, "name" to "Phone", "token" to "",
            ))
            send(NodeIpc.CONNECT, bound = bound)
        }

        fun visible(value: Boolean) = send(NodeIpc.VISIBILITY, visible = value)

        fun surface(type: String) = json("type" to type, "hostId" to hostId, "surfaceId" to SCREEN_ID)

        fun request(body: JSONObject) = send(NodeIpc.PACKET, body)

        fun closeWriter() {
            writeEnd.close()
            monitor.writerOpen = false
        }

        fun idle() = shadowOf(Looper.getMainLooper()).idle()

        private fun send(what: Int, body: JSONObject? = null, visible: Boolean = true, bound: Boolean = false) {
            endpoint.send(Message.obtain(null, what).apply {
                replyTo = reply
                data.putString("page", "owner")
                data.putBoolean("visible", visible)
                if (bound) {
                    data.putString("hostId", hostId)
                    data.putString("origin", "https://center.example")
                }
                if (what == NodeIpc.CONNECT) data.putParcelable(NodeIpc.LIFETIME, readEnd)
                if (body != null) data.putString("text", body.toString())
            })
        }
    }

    private fun withConnection(bound: Boolean = false, block: (Connection) -> Unit) {
        val monitor = TestPipeMonitor()
        val controller = ServiceController.of(AndroidNodeService(monitor), null).create()
        val (readEnd, writeEnd) = ParcelFileDescriptor.createPipe()
        try {
            val client = Connection(controller.get(), readEnd, writeEnd, monitor)
            client.connect(bound)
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
