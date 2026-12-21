package com.arteam.node.surface

import com.arteam.node.core.json
import com.arteam.node.core.string
import com.arteam.node.runtime.http
import com.arteam.node.runtime.stream

import android.content.Context
import com.arteam.node.logic.CenterClient
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import org.webrtc.*
import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit

// Receive the same ordered image/overlay channel as the web pooled surface.
// This process never requests local capture, microphone or camera access.
internal class SurfacePeerViewer(
    private val client: CenterClient,
    private val host: String,
    private val surface: String,
) {
    private val origin = requireNotNull(client.currentOrigin)
    private val page = UUID.randomUUID().toString()
    private val link = UUID.randomUUID().toString()
    private val label = UUID.randomUUID().toString()
    private val packets = Channel<DecodedPeerPacket>(Channel.CONFLATED)
    private val http = client.httpClient.newBuilder().callTimeout(17, TimeUnit.SECONDS).build()

    private suspend fun signal(op: String, body: JSONObject = JSONObject()) = runInterruptible(Dispatchers.IO) {
        check(client.currentOrigin == origin)
        val url = origin.toHttpUrl().newBuilder().addPathSegments("api/peer")
            .addQueryParameter("surfaceHost", host).build()
        val req = Request.Builder().url(url).header("Origin", origin)
            .header("X-Agent-Team-Peer-Client", page)
            .post(body.put("op", op).put("link", link).toString().toRequestBody("application/json".toMediaType()))
            .build()
        http.newCall(req).execute().use {
            check(it.isSuccessful) { "Surface signaling HTTP " + it.code }
            JSONObject(requireNotNull(it.body).string())
        }
    }

    suspend fun stream(context: Context, route: PeerRoute) = withContext(Dispatchers.IO) {
        var pc: PeerConnection? = null
        var control: PeerBlockChannel? = null
        var frames: PeerBlockChannel? = null
        val timer = ExecutorPeerScheduler()
        try {
            val offer = signal("offer", JSONObject().put("route", route.wire))
            check(offer.getString("op") == "description")
            val session = PeerAnswer { packets.close() }
            val connection = session.create(context, offer, route)
            pc = connection
            val channel = connection.createDataChannel(PEER_CONTROL_LABEL, DataChannel.Init().apply {
                negotiated = true
                id = 0
            })
            control = PeerBlockChannel(WebRtcDataChannelAdapter(channel), timer, { packets.close() },
                onBlock = { CompletableFuture.completedFuture(it) })
            val sdp = session.answer(connection, offer)
            check(signal("accept", JSONObject().put("sdp", sdp)).getString("op") == "ok")
            val ready = control.ready()
            runInterruptible { ready.get(10, TimeUnit.SECONDS) }
            val data = WebRtcDataChannelAdapter(connection.createDataChannel(label, DataChannel.Init()))
            frames = PeerBlockChannel(data, timer, { packets.close() }, onBlock = {
                packets.trySend(PeerPacketCodec.decode(it.offset, it.data))
                CompletableFuture.completedFuture(PeerBlock(0, ByteArray(0)))
            })
            val opened = frames.ready()
            runInterruptible { opened.get(10, TimeUnit.SECONDS) }
            val ref = JSONObject().put("page", page).put("link", link).put("channel", label)
            withContext(Dispatchers.Main.immediate) { client.bindSurface(host, surface, route.wire, ref) }
            while (isActive) {
                val packet = withTimeoutOrNull(9000) { packets.receive() } ?: break
                val header = JSONObject(packet.header)
                withContext(Dispatchers.Main.immediate) {
                    client.receiveSurfacePacket(host, surface, header, packet.payload)
                }
            }
        } finally {
            packets.close()
            frames?.close()
            control?.close()
            pc?.dispose()
            timer.close()
            withContext(NonCancellable) {
                withTimeoutOrNull(1800) { runCatching { signal("close") } }
            }
        }
    }
}
