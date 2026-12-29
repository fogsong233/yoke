package fogsong.yoke.surface

import android.content.Context
import kotlinx.coroutines.*
import org.json.JSONObject
import org.webrtc.*

internal class PeerAnswer(private val disconnected: () -> Unit) {
    private val gathering = CompletableDeferred<Unit>()
    private val observer = object : PeerConnection.Observer {
        override fun onIceGatheringChange(s: PeerConnection.IceGatheringState?) {
            if (s == PeerConnection.IceGatheringState.COMPLETE) gathering.complete(Unit)
        }
        override fun onIceConnectionChange(s: PeerConnection.IceConnectionState?) {
            if (s == PeerConnection.IceConnectionState.FAILED || s == PeerConnection.IceConnectionState.CLOSED)
                disconnected()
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

    fun create(context: Context, offer: JSONObject, route: PeerRoute, receiveVideo: Boolean = false): PeerConnection {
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
        val video = receiveVideo || offer.optString("sdp").lineSequence().any { it.startsWith("m=video ") }
        return requireNotNull(factory(context, video).createPeerConnection(config, observer))
    }

    suspend fun offerVideo(connection: PeerConnection): String {
        requireNotNull(connection.addTransceiver(
            MediaStreamTrack.MediaType.MEDIA_TYPE_VIDEO,
            RtpTransceiver.RtpTransceiverInit(RtpTransceiver.RtpTransceiverDirection.RECV_ONLY),
        ))
        val offer = Description()
        connection.createOffer(offer, MediaConstraints())
        val local = Description()
        connection.setLocalDescription(local, requireNotNull(offer.result.await()))
        local.result.await()
        withTimeoutOrNull(4500) { gathering.await() }
        return connection.localDescription.description.also { sdp ->
            require(sdp.lineSequence().any { it.startsWith("a=candidate:") })
        }
    }

    suspend fun acceptVideo(connection: PeerConnection, sdp: String): VideoTrack {
        val remote = Description()
        connection.setRemoteDescription(remote, SessionDescription(SessionDescription.Type.ANSWER, sdp))
        remote.result.await()
        return connection.receivers.mapNotNull { it.track() as? VideoTrack }.single()
    }

    suspend fun answer(connection: PeerConnection, offer: JSONObject): String {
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
        return connection.localDescription.description
    }

    companion object {
        private var shared: PeerConnectionFactory? = null
        private var withVideo: PeerConnectionFactory? = null
        private val egl by lazy { EglBase.create() }
        val renderContext: EglBase.Context get() = egl.eglBaseContext

        @Synchronized
        private fun factory(context: Context, video: Boolean): PeerConnectionFactory {
            if (shared == null && withVideo == null) {
                PeerConnectionFactory.initialize(PeerConnectionFactory.InitializationOptions.builder(context.applicationContext)
                    .createInitializationOptions())
            }
            if (video) return withVideo ?: PeerConnectionFactory.builder()
                .setVideoDecoderFactory(DefaultVideoDecoderFactory(renderContext))
                .createPeerConnectionFactory().also { withVideo = it }
            shared?.let { return it }
            return PeerConnectionFactory.builder().createPeerConnectionFactory().also { shared = it }
        }
    }
}
