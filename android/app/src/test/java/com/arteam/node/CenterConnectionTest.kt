package com.arteam.node

import android.os.Handler
import android.os.Looper
import java.net.InetAddress
import java.util.UUID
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
                Handler(Looper.getMainLooper()), { centerCapabilities(CodexSelection("subscription-model", "high")) },
                { phases.add(it.phase) },
            ) { call, reply ->
                reply(json("requestId" to call.payload?.string("requestId")), null)
            }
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

    @Test fun heartbeatUsesWebSocketControlFramesAndTokensNeverFollowRedirects() {
        val client = centerHttpClient()
        assertEquals(30_000, client.pingIntervalMillis)
        assertFalse(client.followRedirects)
        assertFalse(client.followSslRedirects)
        assertEquals("wss://center.example/api/node", config("https://center.example/workbench").address!!.nodeUrl)
        assertThrows(IllegalArgumentException::class.java) {
            CenterConfig.parse(config("https://other.example").wire(), config("https://center.example"))
        }
    }

    private fun config(url: String) = CenterConfig.parse(json(
        "url" to url, "id" to "android-test", "name" to "Test Android", "token" to "x".repeat(43),
    ))
}
