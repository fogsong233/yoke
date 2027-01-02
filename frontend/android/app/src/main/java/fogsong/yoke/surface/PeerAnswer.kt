package fogsong.yoke.surface

import android.content.Context
import kotlinx.coroutines.*
import kotlinx.coroutines.selects.select
import org.json.JSONObject
import org.webrtc.*

internal fun codecRank(codec: VideoCodecInfo): Int {
    val name = codec.name.uppercase()
    val profile = codec.params["profile-level-id"]?.lowercase().orEmpty()
    return when {
        name == "AV1" -> 0
        name == "H265" -> 1
        name == "H264" && (profile.startsWith("640c") || profile.startsWith("6400")) -> 2
        name == "H264" -> 3
        name == "VP9" -> 4
        name == "VP8" -> 5
        else -> 6
    }
}

private fun codecDedupKey(codec: VideoCodecInfo): Pair<String, String> =
    codec.name.uppercase() to codec.params["profile-level-id"]?.lowercase().orEmpty()

internal fun rankDecoderCodecs(
    hardware: List<VideoCodecInfo>,
    software: List<VideoCodecInfo>,
): List<VideoCodecInfo> {
    val seen = HashSet<Pair<String, String>>()
    val out = ArrayList<VideoCodecInfo>(hardware.size + software.size)
    for (codec in hardware.sortedBy(::codecRank)) {
        if (seen.add(codecDedupKey(codec))) out.add(codec)
    }
    // Never advertise software AV1/H265 so devices without hardware decode stay cool and smooth.
    for (codec in software.sortedBy(::codecRank)) {
        val name = codec.name.uppercase()
        if (name == "AV1" || name == "H265") continue
        if (seen.add(codecDedupKey(codec))) out.add(codec)
    }
    return out
}

internal class HardwarePreferredVideoDecoderFactory(eglContext: EglBase.Context) : VideoDecoderFactory {
    private val hardware = HardwareVideoDecoderFactory(eglContext)
    private val software = SoftwareVideoDecoderFactory()

    override fun createDecoder(codecType: VideoCodecInfo): VideoDecoder? =
        hardware.createDecoder(codecType) ?: software.createDecoder(codecType)

    override fun getSupportedCodecs(): Array<VideoCodecInfo> =
        rankDecoderCodecs(hardware.supportedCodecs.toList(), software.supportedCodecs.toList()).toTypedArray()
}

internal class PeerAnswer(private val disconnected: () -> Unit) {
    @Volatile private var route: PeerRoute = PeerRoute.DIRECT
    @Volatile private var hasServers: Boolean = true
    private val gathering = CompletableDeferred<Unit>()
    private val preferredCandidate = CompletableDeferred<Unit>()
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
        override fun onIceCandidate(c: IceCandidate?) {
            val sdp = c?.sdp ?: return
            val wanted = when {
                route == PeerRoute.RELAY -> " typ relay"
                hasServers -> " typ srflx"
                else -> " typ host"
            }
            if (wanted in sdp) preferredCandidate.complete(Unit)
        }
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
        this.route = route
        val servers = PeerIceServer.parseList(offer.optJSONArray("servers")).map { server ->
            PeerConnection.IceServer.builder(server.urls).apply {
                server.username?.let(::setUsername)
                server.credential?.let(::setPassword)
            }.createIceServer()
        }
        this.hasServers = servers.isNotEmpty()
        val config = PeerConnection.RTCConfiguration(servers).apply {
            sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
            bundlePolicy = PeerConnection.BundlePolicy.MAXBUNDLE
            rtcpMuxPolicy = PeerConnection.RtcpMuxPolicy.REQUIRE
            continualGatheringPolicy = PeerConnection.ContinualGatheringPolicy.GATHER_ONCE
            enableDscp = true
            if (route == PeerRoute.RELAY) {
                iceTransportsType = PeerConnection.IceTransportsType.RELAY
                presumeWritableWhenFullyRelayed = true
            } else {
                tcpCandidatePolicy = PeerConnection.TcpCandidatePolicy.DISABLED
            }
        }
        val video = receiveVideo || offer.optString("sdp").lineSequence().any { it.startsWith("m=video ") }
        return requireNotNull(factory(context, video).createPeerConnection(config, observer))
    }

    private suspend fun waitForIceGathering() {
        val totalMs = if (route == PeerRoute.RELAY) 4000L else 1300L
        val settleMs = when {
            route == PeerRoute.RELAY -> 80L
            hasServers -> 80L
            else -> 40L
        }
        val settled = withTimeoutOrNull(totalMs) {
            select {
                gathering.onAwait { true }
                preferredCandidate.onAwait { false }
            }
        }
        if (settled == false) withTimeoutOrNull(settleMs) { gathering.await() }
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
        waitForIceGathering()
        if (connection.localDescription?.description?.lineSequence()?.none { it.startsWith("a=candidate:") } == true) {
            withTimeoutOrNull(1200) { gathering.await() }
        }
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
            waitForIceGathering()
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
                .setVideoDecoderFactory(HardwarePreferredVideoDecoderFactory(renderContext))
                .createPeerConnectionFactory().also { withVideo = it }
            shared?.let { return it }
            return PeerConnectionFactory.builder().createPeerConnectionFactory().also { shared = it }
        }
    }
}
