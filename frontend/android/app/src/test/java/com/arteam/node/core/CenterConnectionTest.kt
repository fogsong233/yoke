package com.arteam.node.core

import com.arteam.node.runtime.CodexSelection
import com.arteam.node.runtime.http

import android.os.Handler
import android.os.Looper
import java.net.InetAddress
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], manifest = Config.NONE)
class CenterConnectionTest {
    @Test fun nodeRegistersOverTheRealWebSocketAndAnswersAuthenticatedCalls() {
        val epoch = UUID.randomUUID().toString()
        val nodeHello = AtomicReference<JSONObject>()
        val reported = AtomicReference<JSONObject>()
        val response = AtomicReference<JSONObject>()
        val callId = UUID.randomUUID().toString()
        MockWebServer().use { server ->
            server.enqueue(MockResponse().withWebSocketUpgrade(object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    webSocket.send(json("epoch" to epoch, "received" to 0).toString())
                }

                override fun onMessage(webSocket: WebSocket, text: String) {
                    val packet = JSONObject(text)
                    if (packet.has("epoch")) nodeHello.set(packet)
                    if (packet.string("method") == "settings") {
                        reported.set(packet.getJSONObject("payload"))
                        webSocket.send(json("ack" to packet.getLong("seq")).toString())
                        webSocket.send(json("seq" to 1, "id" to callId, "method" to "node_sync_pull",
                            "payload" to json("requestId" to "sync-1")).toString())
                    }
                    if (packet.string("id") == callId) response.set(packet)
                }
            }))
            server.start(InetAddress.getByName("127.0.0.1"), 0)
            val phases = mutableListOf<CenterPhase>()
            val client = CenterConnection(
                Handler(Looper.getMainLooper()),
                { centerCapabilities(CodexSelection("subscription-model", "high")) },
                { phases.add(it.phase) },
                { call, reply ->
                    reply(json("requestId" to call.payload?.string("requestId")), null)
                },
            )
            client.use {
                client.configure(config("http://127.0.0.1:${server.port}/workbench"))
                val deadline = System.nanoTime() + 5_000_000_000L
                while (response.get() == null && System.nanoTime() < deadline) {
                    shadowOf(Looper.getMainLooper()).idle()
                    Thread.sleep(10)
                }
                assertEquals(listOf(CenterPhase.CONNECTING, CenterPhase.ONLINE), phases)
                assertNotNull(nodeHello.get().string("epoch"))
                assertEquals(0L, nodeHello.get().getLong("received"))
                assertEquals("subscription-model", reported.get().getJSONObject("projects").getString("model"))
                assertEquals("sync-1", response.get().getJSONObject("payload").getString("requestId"))
                val request = server.takeRequest()
                assertEquals("/api/node", request.path)
                assertEquals("android-test", request.getHeader("X-Agent-Node"))
                assertEquals("Bearer " + "x".repeat(43), request.getHeader("Authorization"))
                assertNull(request.getHeader("Origin"))
            }
        }
    }

    @Test fun onClosingSynchronouslyBlocksQueuedInputBeforeMainTeardownRuns() {
        val epoch = UUID.randomUUID().toString()
        val serverSocket = AtomicReference<WebSocket>()
        val closedLatch = CountDownLatch(1)
        val linkLostCount = AtomicInteger()

        MockWebServer().use { server ->
            server.enqueue(MockResponse().withWebSocketUpgrade(object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    serverSocket.set(webSocket)
                    webSocket.send(json("epoch" to epoch, "received" to 0).toString())
                }

                override fun onMessage(webSocket: WebSocket, text: String) {
                    val packet = JSONObject(text)
                    if (packet.string("method") == "settings") {
                        webSocket.send(json("ack" to packet.getLong("seq")).toString())
                    }
                }
            }))
            server.start(InetAddress.getByName("127.0.0.1"), 0)

            val main = Handler(Looper.getMainLooper())
            val looper = shadowOf(Looper.getMainLooper())
            var online = false
            val client = CenterConnection(
                main,
                { centerCapabilities(CodexSelection()) },
                { if (it.phase == CenterPhase.ONLINE) online = true },
                { _, _ -> },
                onLinkLost = {
                    linkLostCount.incrementAndGet()
                    closedLatch.countDown()
                },
            )
            client.use {
                client.configure(config("http://127.0.0.1:${server.port}/workbench"))
                val deadline = System.nanoTime() + 5_000_000_000L
                while (!online && System.nanoTime() < deadline) {
                    looper.idle()
                    Thread.sleep(10)
                }
                assertTrue(online)
                assertTrue(client.isLinkAlive)

                // Pause main looper, queue a simulated HOME dispatch check, then close socket from server.
                looper.pause()
                var executedHome = false
                main.post {
                    if (client.isLinkAlive) executedHome = true
                }
                serverSocket.get().close(1000, "disconnect")
                assertTrue("onClosing must invoke onLinkLost synchronously before main runs", closedLatch.await(3, TimeUnit.SECONDS))
                assertFalse("Link must already be dead before queued main work runs", client.isLinkAlive)

                looper.idle()
                assertFalse("Queued HOME input must never execute after onClosing", executedHome)
                assertEquals(1, linkLostCount.get())
            }
        }
    }

    @Test fun fullAckWindowReconnectsAndReturnsOnlineWithoutRepeatedFailures() {
        val epoch = UUID.randomUUID().toString()
        val nodeEpoch = AtomicReference<String>()
        val onlineCount = AtomicInteger()

        MockWebServer().use { server ->
            // Connection 1: ack settings (seq 1), then stop acking so client fills 128 unacked slots.
            server.enqueue(MockResponse().withWebSocketUpgrade(object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    webSocket.send(json("epoch" to epoch, "received" to 0).toString())
                }

                override fun onMessage(webSocket: WebSocket, text: String) {
                    val packet = JSONObject(text)
                    if (packet.has("epoch")) nodeEpoch.set(packet.string("epoch"))
                    if (packet.string("method") == "settings") {
                        webSocket.send(json("ack" to packet.getLong("seq")).toString())
                    }
                }
            }))
            // Connection 2: report received=1 (so all 128 unacked messages replay), then ack each seq as it arrives.
            server.enqueue(MockResponse().withWebSocketUpgrade(object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    webSocket.send(json("epoch" to epoch, "peer" to nodeEpoch.get(), "received" to 1).toString())
                }

                override fun onMessage(webSocket: WebSocket, text: String) {
                    val packet = JSONObject(text)
                    val seq = packet.integer("seq")
                    if (seq != null) {
                        webSocket.send(json("ack" to seq).toString())
                    }
                }
            }))
            server.start(InetAddress.getByName("127.0.0.1"), 0)

            val phases = mutableListOf<CenterPhase>()
            val looper = shadowOf(Looper.getMainLooper())
            val client = CenterConnection(
                Handler(Looper.getMainLooper()),
                { centerCapabilities(CodexSelection()) },
                {
                    phases.add(it.phase)
                    if (it.phase == CenterPhase.ONLINE) onlineCount.incrementAndGet()
                },
                { _, _ -> },
            )
            client.use {
                client.configure(config("http://127.0.0.1:${server.port}/workbench"))
                val deadline1 = System.nanoTime() + 5_000_000_000L
                while (onlineCount.get() < 1 && System.nanoTime() < deadline1) {
                    looper.idle()
                    Thread.sleep(10)
                }
                assertEquals(1, onlineCount.get())

                // Fill 128 unacked messages + trigger 129th overflow -> triggers reconnect.
                repeat(CenterChannel.MAX_WINDOW + 1) { idx ->
                    client.notify("surface_frame", json("i" to idx))
                }

                // Advance retry timer and wait for reconnect to recover to ONLINE on the very next connection.
                val deadline2 = System.nanoTime() + 5_000_000_000L
                while (onlineCount.get() < 2 && System.nanoTime() < deadline2) {
                    looper.idleFor(200, TimeUnit.MILLISECONDS)
                    Thread.sleep(10)
                }
                assertEquals("Must recover to ONLINE on reconnect after full 128 window", 2, onlineCount.get())
                assertEquals(1, phases.count { it == CenterPhase.ERROR })
            }
        }
    }

    @Test fun heartbeatNegotiatesSilentChannelAckAndTokensNeverFollowRedirects() {
        val client = centerHttpClient()
        assertEquals(0, client.pingIntervalMillis)
        assertFalse(client.followRedirects)
        assertFalse(client.followSslRedirects)
        val cfg = config("https://center.example/workbench")
        assertEquals("wss://center.example/api/node", cfg.address!!.nodeUrl)
        assertEquals("channel-ack", cfg.request().header("X-Agent-Node-Keepalive"))
        assertThrows(IllegalArgumentException::class.java) {
            CenterConfig.parse(config("https://other.example").wire(), config("https://center.example"))
        }
    }

    @Test fun powerProfilesAdjustHeartbeatAndBackoffWithoutDroppingOnlineLink() {
        assertEquals(30_000L, CenterPowerProfile.ACTIVE.heartbeatMs)
        assertEquals(90_000L, CenterPowerProfile.BACKGROUND.heartbeatMs)
        assertEquals(120_000L, CenterPowerProfile.QUIET.heartbeatMs)
        assertEquals(500L, CenterPowerProfile.ACTIVE.retryDelay(1, 1.0))
        assertEquals(15_000L, CenterPowerProfile.ACTIVE.retryDelay(20, 1.0))
        assertEquals(4_000L, CenterPowerProfile.BACKGROUND.retryDelay(1, 1.0))
        assertEquals(60_000L, CenterPowerProfile.BACKGROUND.retryDelay(20, 0.0))
        assertEquals(300_000L, CenterPowerProfile.QUIET.retryDelay(20, 1.0))

        val looper = shadowOf(Looper.getMainLooper())
        val main = Handler(Looper.getMainLooper())
        val sent = LinkedBlockingQueue<JSONObject>()
        var listener: WebSocketListener? = null
        val cancelled = AtomicInteger()
        val fakeWs = object : WebSocket {
            override fun request() = config("https://center.example").request()
            override fun queueSize() = 0L
            override fun send(text: String): Boolean {
                sent.put(JSONObject(text))
                return true
            }
            override fun send(bytes: okio.ByteString) = false
            override fun close(code: Int, reason: String?) = true
            override fun cancel() { cancelled.incrementAndGet() }
        }
        val phases = mutableListOf<CenterPhase>()
        val client = CenterConnection(
            main,
            { centerCapabilities(CodexSelection()) },
            { phases.add(it.phase) },
            { _, _ -> },
            newSocket = { _, _, wsListener ->
                listener = wsListener
                fakeWs
            },
        )
        client.use {
            client.setPowerProfile(CenterPowerProfile.QUIET)
            client.configure(config("https://center.example"))
            looper.idle()
            listener!!.onOpen(fakeWs, okhttp3.Response.Builder()
                .request(fakeWs.request()).protocol(okhttp3.Protocol.HTTP_1_1).code(101).message("OK").build())
            looper.idle()
            assertNotNull(sent.poll(2, TimeUnit.SECONDS))
            val epoch = UUID.randomUUID().toString()
            listener!!.onMessage(fakeWs, json("epoch" to epoch, "received" to 0).toString())
            looper.idle()
            val settings = requireNotNull(sent.poll(2, TimeUnit.SECONDS))
            assertEquals("settings", settings.string("method"))
            val settingsSeq = settings.getLong("seq")
            listener!!.onMessage(fakeWs, json("ack" to settingsSeq).toString())
            looper.idle()
            assertEquals(CenterPhase.ONLINE, phases.last())

            // Switching profiles must never disconnect an online link.
            client.setPowerProfile(CenterPowerProfile.BACKGROUND)
            client.setPowerProfile(CenterPowerProfile.ACTIVE)
            assertEquals(0, cancelled.get())
            assertTrue(client.isLinkAlive)

            // No probe before ACTIVE 30s heartbeat elapses.
            sent.clear()
            looper.idleFor(29_000, TimeUnit.MILLISECONDS)
            assertNull(sent.poll(50, TimeUnit.MILLISECONDS))

            // At 30s idle, sends a silent Channel placeholder probe.
            looper.idleFor(1_000, TimeUnit.MILLISECONDS)
            val probe = requireNotNull(sent.poll(2, TimeUnit.SECONDS))
            assertTrue(probe.isNull("payload"))
            assertFalse(probe.has("method"))
            val probeSeq = probe.getLong("seq")

            // Acknowledge probe: stays online with no cancel.
            listener!!.onMessage(fakeWs, json("ack" to probeSeq).toString())
            looper.idle()
            looper.idleFor(12_000, TimeUnit.MILLISECONDS)
            assertEquals(0, cancelled.get())

            // Next idle probe left unacknowledged triggers reconnect after 12s deadline.
            looper.idleFor(18_000, TimeUnit.MILLISECONDS)
            val secondProbe = requireNotNull(sent.poll(2, TimeUnit.SECONDS))
            assertTrue(secondProbe.isNull("payload"))
            looper.idleFor(12_000, TimeUnit.MILLISECONDS)
            assertEquals(1, cancelled.get())
            assertEquals(CenterPhase.ERROR, phases.last())
        }
    }

    @Test fun networkUnavailableStopsRetriesAndHandoffProbesActiveConnection() {
        val looper = shadowOf(Looper.getMainLooper())
        val main = Handler(Looper.getMainLooper())
        val sent = LinkedBlockingQueue<JSONObject>()
        var connects = 0
        var listener: WebSocketListener? = null
        val fakeWs = object : WebSocket {
            override fun request() = config("https://center.example").request()
            override fun queueSize() = 0L
            override fun send(text: String): Boolean {
                sent.put(JSONObject(text))
                return true
            }
            override fun send(bytes: okio.ByteString) = false
            override fun close(code: Int, reason: String?) = true
            override fun cancel() {}
        }
        val statuses = mutableListOf<CenterStatus>()
        val client = CenterConnection(
            main,
            { centerCapabilities(CodexSelection()) },
            { statuses.add(it) },
            { _, _ -> },
            newSocket = { _, _, wsListener ->
                connects++
                listener = wsListener
                fakeWs
            },
        )
        client.use {
            client.networkChanged(available = false)
            client.configure(config("https://center.example"))
            looper.idleFor(60_000, TimeUnit.MILLISECONDS)
            assertEquals(0, connects)
            assertEquals(CenterPhase.ERROR, statuses.last().phase)

            // Network returns -> connects immediately.
            client.networkChanged(available = true)
            looper.idle()
            assertEquals(1, connects)
            listener!!.onOpen(fakeWs, okhttp3.Response.Builder()
                .request(fakeWs.request()).protocol(okhttp3.Protocol.HTTP_1_1).code(101).message("OK").build())
            looper.idle()
            assertNotNull(sent.poll(2, TimeUnit.SECONDS))
            listener!!.onMessage(fakeWs, json("epoch" to UUID.randomUUID().toString(), "received" to 0).toString())
            looper.idle()
            val settings = requireNotNull(sent.poll(2, TimeUnit.SECONDS))
            assertEquals("settings", settings.string("method"))
            val seq = settings.getLong("seq")
            listener!!.onMessage(fakeWs, json("ack" to seq).toString())
            looper.idle()
            sent.clear()

            // Handoff probes the active socket immediately without waiting for heartbeat.
            client.networkChanged(available = true, handoff = true)
            val probe = requireNotNull(sent.poll(2, TimeUnit.SECONDS))
            assertTrue(probe.isNull("payload"))
            assertNull(sent.poll(50, TimeUnit.MILLISECONDS))
        }
    }

    @Test fun synchronousSocketCreationFailureRecoversWithoutStuckActiveSocket() {
        val looper = shadowOf(Looper.getMainLooper())
        val main = Handler(Looper.getMainLooper())
        var attempts = 0
        val phases = mutableListOf<CenterPhase>()
        val client = CenterConnection(
            main,
            { centerCapabilities(CodexSelection()) },
            { phases.add(it.phase) },
            { _, _ -> },
            newSocket = { _, _, _ ->
                attempts++
                throw IllegalStateException("boom")
            },
        )
        client.use {
            client.setPowerProfile(CenterPowerProfile.ACTIVE)
            client.configure(config("https://center.example"))
            looper.idle()
            assertEquals(1, attempts)
            assertEquals(CenterPhase.ERROR, phases.last())
            looper.idleFor(500, TimeUnit.MILLISECONDS)
            assertEquals(2, attempts)
        }
    }

    private fun config(url: String) = CenterConfig.parse(json(
        "url" to url, "id" to "android-test", "name" to "Test Android", "token" to "x".repeat(43),
    ))
}
