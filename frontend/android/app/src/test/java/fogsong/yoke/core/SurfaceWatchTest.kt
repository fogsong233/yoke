package fogsong.yoke.core

import android.os.Looper
import fogsong.yoke.data.auth.CenterCookieJar
import fogsong.yoke.logic.CenterClient
import fogsong.yoke.surface.PeerRoute
import fogsong.yoke.surface.SurfacePeerViewer
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.TimeUnit
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], manifest = Config.NONE)
class SurfaceWatchTest {
    private val server = MockWebServer()
    private val client = CenterClient(CenterCookieJar({ null }, {}))
    private val requests = CopyOnWriteArrayList<JSONObject>()
    private val viewers = mutableListOf<SurfacePeerViewer>()
    private lateinit var socket: WebSocket
    private val main = shadowOf(Looper.getMainLooper())

    private fun await(check: () -> Boolean) {
        val end = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
        while (System.nanoTime() < end) {
            main.idle()
            if (check()) return
            Thread.sleep(10)
        }
        main.idle()
        assertTrue("Expected WebSocket message", check())
    }

    @Before fun connect() {
        server.enqueue(MockResponse().withWebSocketUpgrade(object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                socket = webSocket
                webSocket.send(json("type" to "init").toString())
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                requests.add(JSONObject(text))
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(code, reason)
            }
        }))
        server.start()
        client.configure(CenterAddress.parse(server.url("/").toString().trimEnd('/')))
        await { client.state.value.initialized }
        client.watchSurface("host", "screen")
        await { watches().size == 1 }
    }

    @After fun close() {
        client.close()
        main.idle()
        viewers.forEach { it.video.close() }
        server.shutdown()
    }

    private fun watches() = requests.filter { it.string("type") == "surface_watch" }

    @Test fun fullListsReplaceAllHostsAndScopedListsOnlyReplaceTheirNamedHost() {
        fun surface(host: String, title: String, id: String = "browser") =
            json("hostId" to host, "id" to id, "available" to true, "title" to title)
        fun send(host: String?, vararg surfaces: JSONObject) {
            val message = json("type" to "surface_list", "surfaces" to jsonArray(surfaces.toList()))
            if (host != null) message.put("hostId", host)
            socket.send(message.toString())
        }
        fun titles() = client.state.value.surfaces.map { it.title }
        send(null, surface("phone", "Phone browser"), surface("windows", "Old browser"), surface("gone", "Gone"))
        await { titles() == listOf("Phone browser", "Old browser", "Gone") }

        val full = arrayOf(surface("phone", "Phone browser"), surface("windows", "Windows browser"),
            surface("windows", "Duplicate"), surface("windows", "Desktop", "desktop:primary"))
        send(null, *full)
        send(null, *full)
        send("phone", surface("phone", "Updated phone"))
        await { titles().contains("Updated phone") }
        assertEquals(listOf("Windows browser", "Desktop", "Updated phone"), titles())

        send("windows")
        await { titles() == listOf("Updated phone") }
        send(null)
        await { titles().isEmpty() }
    }

    private fun viewer(route: PeerRoute): SurfacePeerViewer {
        val next = SurfacePeerViewer(client, "host", "screen", route, desktop = true)
        viewers.add(next)
        client.bindSurface("host", "screen", route.wire, json("link" to route.wire), next)
        return next
    }

    private fun bind(route: PeerRoute): Pair<SurfacePeerViewer, String> {
        val count = watches().size
        val next = viewer(route)
        await { watches().size == count + 1 }
        val ids = watches().map { it.requiredString("requestId") }
        assertEquals(ids.size, ids.toSet().size)
        return next to ids.last()
    }

    private fun failure(id: String?, code: String) {
        socket.send(json("type" to "surface_error", "hostId" to "host", "surfaceId" to "screen",
            "operation" to "surface_watch", "requestId" to id, "code" to code, "message" to "lost").toString())
        val epoch = client.state.value.surfaceGeometryEpoch + 1
        socket.send(json("type" to "surface_state", "surface" to json("hostId" to "host", "id" to "screen",
            "available" to true, "geometryEpoch" to epoch)).toString())
        await { client.state.value.surfaceGeometryEpoch == epoch }
    }

    @Test fun mediaFailureBeforeLocalLossEndsOnlyTheMatchingDirectWatch() {
        val (direct, id) = bind(PeerRoute.DIRECT)
        failure(id, "media")
        assertNull(client.surfacePeer.value)
        assertFalse(direct.denied)
        assertFalse(direct.released)
        val (relay, relayId) = bind(PeerRoute.RELAY)
        assertSame(relay, client.surfacePeer.value)
        failure(relayId, "denied")
        assertTrue(relay.denied)
        assertNull(client.surfacePeer.value)
        assertEquals("lost", client.state.value.surfaceError)
    }

    @Test fun delayedDirectFailureDuringAndAfterRelayBindingCannotCloseItOrAReopenedWatch() {
        val (direct, id) = bind(PeerRoute.DIRECT)
        client.releaseSurfacePeer(direct)
        failure(id, "media")
        assertNull(client.state.value.surfaceError)
        val (relay, relayId) = bind(PeerRoute.RELAY)
        failure(id, "media")
        failure(null, "media")
        assertSame(relay, client.surfacePeer.value)
        assertNull(client.state.value.surfaceError)
        client.unwatchSurface("host", "screen")
        client.watchSurface("host", "screen")
        await { watches().size == 4 }
        val (reopened, _) = bind(PeerRoute.DIRECT)
        failure(relayId, "media")
        assertSame(reopened, client.surfacePeer.value)
        assertNull(client.state.value.surfaceError)
    }

    @Test fun currentServerDenialBlocksInFlightPeerAndInputUntilExplicitReopen() {
        client.requestSurfaceSnapshot("host", "screen")
        await { requests.any { it.string("type") == "surface_snapshot" } }
        val snapshot = requests.single { it.string("type") == "surface_snapshot" }
        failure(watches().single().requiredString("requestId"), "denied")
        socket.send(json("type" to "surface_frame", "hostId" to "host",
            "meta" to json("surfaceId" to "screen", "tier" to "server", "seq" to 10, "bytes" to 3),
            "requestId" to snapshot.requiredString("requestId"), "data" to "AQID").toString())
        socket.send(json("type" to "surface_error", "operation" to "surface_lease_grant", "message" to "barrier").toString())
        await { client.state.value.surfaceError == "barrier" }
        assertNull(client.state.value.surfaceFrameBytes)
        assertTrue(viewer(PeerRoute.DIRECT).denied)
        assertNull(client.surfacePeer.value)
        assertFalse(input("lease"))
        client.watchSurface("host", "screen")
        await { watches().size == 2 }
        val (peer, _) = bind(PeerRoute.DIRECT)
        assertSame(peer, client.surfacePeer.value)
    }

    @Test fun deviceRevocationStopsCurrentViewerAndRejectsLateBindings() {
        bind(PeerRoute.DIRECT)
        assertTrue(input("lease"))
        socket.send(json("type" to "surface_state", "surface" to json("hostId" to "host",
            "id" to "screen", "available" to false)).toString())
        await { client.state.value.surfaces.singleOrNull()?.available == false }
        assertNull(client.surfacePeer.value)
        assertFalse(input("lease"))
        assertFalse(input("fresh"))
        viewer(PeerRoute.RELAY)
        assertNull(client.surfacePeer.value)
    }

    private fun input(lease: String) = client.sendHumanInput("host", "screen", lease,
        json("type" to "key", "key" to "Enter"))

    @Test fun stalledInputRevokesOnlyItsLeaseAtTenSecondsAndDiscardsBacklog() {
        fun inputs() = requests.filter { it.string("type") == "surface_human_input" }
        fun revokes() = requests.filter { it.string("type") == "surface_lease_revoke" }
        repeat(40) { assertTrue(input("lease")) }
        await { inputs().size == 32 }
        main.idleFor(9_999, TimeUnit.MILLISECONDS)
        assertTrue(revokes().isEmpty())
        assertNull(client.state.value.surfaceError)
        main.idleFor(1, TimeUnit.MILLISECONDS)
        await { revokes().size == 1 }
        val revoke = revokes().single()
        assertEquals("lease", revoke.string("leaseId"))
        assertEquals("input_reset", revoke.string("reason"))
        assertFalse(input("lease"))
        socket.send(json("type" to "surface_input_receipt", "hostId" to "host", "surfaceId" to "screen",
            "leaseId" to "lease", "inputSeq" to 32, "status" to "applied").toString())
        assertTrue(input("fresh"))
        await { inputs().any { it.string("leaseId") == "fresh" } }
        assertEquals(33, inputs().size)
        assertEquals(1L, inputs().last().integer("inputSeq"))
        client.unwatchSurface("host", "screen")
        main.idleFor(10, TimeUnit.SECONDS)
        assertEquals(1, revokes().size)
    }
}
