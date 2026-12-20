package com.arteam.node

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
    private val gathering = CompletableDeferred<Unit>()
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

    private val observer = object : PeerConnection.Observer {
        override fun onIceGatheringChange(s: PeerConnection.IceGatheringState?) {
            if (s == PeerConnection.IceGatheringState.COMPLETE) gathering.complete(Unit)
        }
        override fun onIceConnectionChange(s: PeerConnection.IceConnectionState?) {
            if (s == PeerConnection.IceConnectionState.FAILED || s == PeerConnection.IceConnectionState.CLOSED)
                packets.close()
        }
        override fun onSignalingChange(s: PeerConnection.SignalingState?) {}
        override fun onIceConnectionReceivingChange(b: Boolean) {}
        override fun onIceCandidate(c: IceCandidate?) {}
        override fun onIceCandidatesRemoved(c: Array<out IceCandidate>?) {}
        override fun onAddStream(s: MediaStream?) {}
        override fun onRemoveStream(s: MediaStream?) {}
        override fun onDataChannel(d: DataChannel?) {}
        override fun onRenegotiationNeeded() {}
    }

    private class Description : SdpObserver {
        val result = CompletableDeferred<SessionDescription?>()
        override fun onCreateSuccess(sdp: SessionDescription?) { result.complete(sdp) }
        override fun onSetSuccess() { result.complete(null) }
        override fun onSetFailure(error: String?) { result.completeExceptionally(IllegalStateException(error)) }
        override fun onCreateFailure(error: String?) = onSetFailure(error)
    }

    suspend fun stream(context: Context, route: PeerRoute) = withContext(Dispatchers.IO) {
        var pc: PeerConnection? = null
        var control: PeerBlockChannel? = null
        var frames: PeerBlockChannel? = null
        val timer = ExecutorPeerScheduler()
        try {
            val offer = signal("offer", JSONObject().put("route", route.wire))
            check(offer.getString("op") == "description")
            val servers = PeerIceServer.parseList(offer.optJSONArray("servers")).map { server ->
                PeerConnection.IceServer.builder(server.urls).apply {
                    server.username?.let(::setUsername)
                    server.credential?.let(::setPassword)
                }.createIceServer()
            }
            val config = PeerConnection.RTCConfiguration(servers).apply {
                sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
                if (route == PeerRoute.RELAY) iceTransportsType = PeerConnection.IceTransportsType.RELAY
            }
            val connection = requireNotNull(factory(context).createPeerConnection(config, observer))
            pc = connection
            val channel = connection.createDataChannel(PEER_CONTROL_LABEL, DataChannel.Init().apply {
                negotiated = true
                id = 0
            })
            control = PeerBlockChannel(WebRtcDataChannelAdapter(channel), timer, { packets.close() },
                onBlock = { CompletableFuture.completedFuture(it) })
            withTimeout(10_000) {
                val remote = Description()
                connection.setRemoteDescription(remote, SessionDescription(SessionDescription.Type.OFFER, offer.getString("sdp")))
                remote.result.await()
                val answer = Description()
                connection.createAnswer(answer, MediaConstraints())
                val local = Description()
                connection.setLocalDescription(local, requireNotNull(answer.result.await()))
                local.result.await()
                withTimeoutOrNull(3500) { gathering.await() }
            }
            check(signal("accept", JSONObject().put("sdp", connection.localDescription.description)).getString("op") == "ok")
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

    companion object {
        private var shared: PeerConnectionFactory? = null

        @Synchronized
        private fun factory(context: Context): PeerConnectionFactory {
            shared?.let { return it }
            PeerConnectionFactory.initialize(PeerConnectionFactory.InitializationOptions.builder(context.applicationContext)
                .createInitializationOptions())
            return PeerConnectionFactory.builder().createPeerConnectionFactory().also { shared = it }
        }
    }
}
