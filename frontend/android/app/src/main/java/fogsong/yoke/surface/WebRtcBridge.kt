package fogsong.yoke.surface

import fogsong.yoke.runtime.stream

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioPlaybackCaptureConfiguration
import android.media.AudioRecord
import android.media.projection.MediaProjection
import android.os.Build
import android.view.Surface
import java.nio.ByteBuffer
import java.util.concurrent.CompletableFuture
import java.util.concurrent.atomic.AtomicBoolean
import org.webrtc.AudioSource
import org.webrtc.AudioTrack
import org.webrtc.DataChannel
import org.webrtc.EglBase
import org.webrtc.HardwareVideoEncoderFactory
import org.webrtc.IceCandidate
import org.webrtc.MediaConstraints
import org.webrtc.MediaStream
import org.webrtc.PeerConnection
import org.webrtc.PeerConnectionFactory
import org.webrtc.RtpParameters
import org.webrtc.RtpSender
import org.webrtc.RtpTransceiver
import org.webrtc.SdpObserver
import org.webrtc.SessionDescription
import org.webrtc.SoftwareVideoEncoderFactory
import org.webrtc.SurfaceTextureHelper
import org.webrtc.VideoCodecInfo
import org.webrtc.VideoEncoder
import org.webrtc.VideoEncoderFactory
import org.webrtc.VideoSource
import org.webrtc.VideoTrack
import org.webrtc.audio.JavaAudioDeviceModule

internal fun rankEncoderCodecs(
    hardware: List<VideoCodecInfo>,
    software: List<VideoCodecInfo>,
): List<VideoCodecInfo> {
    val seen = HashSet<Pair<String, String>>()
    val out = ArrayList<VideoCodecInfo>(hardware.size + software.size)
    fun key(codec: VideoCodecInfo) =
        codec.name.uppercase() to codec.params["profile-level-id"]?.lowercase().orEmpty()
    for (codec in hardware.sortedBy(::codecRank)) {
        if (seen.add(key(codec))) out.add(codec)
    }
    fun softwareRank(codec: VideoCodecInfo) = when (codec.name.uppercase()) {
        "H264" -> 6
        "VP8" -> 7
        else -> 8
    }
    for (codec in software.sortedBy(::softwareRank)) {
        if (seen.add(key(codec))) out.add(codec)
    }
    return out
}

private class HardwarePreferredVideoEncoderFactory(eglContext: EglBase.Context) : VideoEncoderFactory {
    private val hardware = HardwareVideoEncoderFactory(
        eglContext,
        /* enableIntelVp8Encoder = */ true,
        /* enableH264HighProfile = */ true,
    )
    private val software = SoftwareVideoEncoderFactory()

    override fun createEncoder(info: VideoCodecInfo): VideoEncoder? =
        hardware.createEncoder(info) ?: software.createEncoder(info)

    override fun getSupportedCodecs(): Array<VideoCodecInfo> =
        rankEncoderCodecs(hardware.supportedCodecs.toList(), software.supportedCodecs.toList()).toTypedArray()

    override fun getImplementations(): Array<VideoCodecInfo> = supportedCodecs
}

/**
 * Feeds Android 10+ AudioPlaybackCapture PCM into WebRTC's JavaAudioDeviceModule
 * without ever opening the device microphone (adm.setAudioRecordEnabled(false)).
 */
private class SystemAudioCapturer(
    private val context: Context,
) : AutoCloseable {
    private val lock = Any()
    @Volatile private var projection: MediaProjection? = null
    @Volatile private var active = false
    @Volatile private var closed = false
    private var record: AudioRecord? = null
    private var configuredSampleRate = 0
    private var configuredChannels = 0
    private var scratch = ByteArray(0)

    fun setProjection(next: MediaProjection?) {
        synchronized(lock) {
            if (projection !== next) {
                releaseRecordLocked()
                projection = next
            }
        }
    }

    fun setActive(enabled: Boolean) {
        synchronized(lock) {
            active = enabled
            if (!enabled) releaseRecordLocked()
        }
    }

    fun fillBuffer(
        buffer: ByteBuffer,
        audioFormat: Int,
        channelCount: Int,
        sampleRate: Int,
        captureTimeNs: Long,
    ): Long {
        val bytesNeeded = buffer.capacity()
        val nowNs = if (captureTimeNs > 0L) captureTimeNs else System.nanoTime()
        if (closed || !active || Build.VERSION.SDK_INT < 29 ||
            audioFormat != AudioFormat.ENCODING_PCM_16BIT ||
            context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED
        ) {
            writeSilence(buffer, bytesNeeded)
            sleepQuietly(10L)
            return nowNs
        }
        val activeRecord = ensureRecord(channelCount, sampleRate)
        if (activeRecord == null) {
            writeSilence(buffer, bytesNeeded)
            sleepQuietly(10L)
            return nowNs
        }
        val read = runCatching {
            if (buffer.isDirect) {
                buffer.clear()
                activeRecord.read(buffer, bytesNeeded, AudioRecord.READ_BLOCKING)
            } else {
                if (scratch.size < bytesNeeded) scratch = ByteArray(bytesNeeded)
                val n = activeRecord.read(scratch, 0, bytesNeeded, AudioRecord.READ_BLOCKING)
                buffer.clear()
                if (n > 0) buffer.put(scratch, 0, n)
                n
            }
        }.getOrElse {
            synchronized(lock) { releaseRecordLocked() }
            -1
        }
        if (read < 0) {
            writeSilence(buffer, bytesNeeded)
            sleepQuietly(10L)
        } else if (read < bytesNeeded) {
            if (buffer.isDirect) {
                buffer.position(read)
                while (buffer.hasRemaining()) buffer.put(0)
            } else {
                while (buffer.position() < bytesNeeded) buffer.put(0)
            }
        }
        buffer.rewind()
        return System.nanoTime()
    }

    @SuppressLint("MissingPermission")
    private fun ensureRecord(channelCount: Int, sampleRate: Int): AudioRecord? {
        if (Build.VERSION.SDK_INT < 29) return null
        synchronized(lock) {
            val proj = projection ?: run {
                releaseRecordLocked()
                return null
            }
            if (closed || !active) return null
            val existing = record
            if (existing != null && configuredSampleRate == sampleRate && configuredChannels == channelCount) {
                return existing
            }
            releaseRecordLocked()
            return runCatching {
                val captureConfig = AudioPlaybackCaptureConfiguration.Builder(proj)
                    .addMatchingUsage(AudioAttributes.USAGE_MEDIA)
                    .addMatchingUsage(AudioAttributes.USAGE_GAME)
                    .addMatchingUsage(AudioAttributes.USAGE_UNKNOWN)
                    .build()
                val channelMask = if (channelCount >= 2) AudioFormat.CHANNEL_IN_STEREO else AudioFormat.CHANNEL_IN_MONO
                val minBuf = AudioRecord.getMinBufferSize(sampleRate, channelMask, AudioFormat.ENCODING_PCM_16BIT)
                    .coerceAtLeast(sampleRate / 50 * channelCount * 2)
                val format = AudioFormat.Builder()
                    .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                    .setSampleRate(sampleRate)
                    .setChannelMask(channelMask)
                    .build()
                val created = AudioRecord.Builder()
                    .setAudioFormat(format)
                    .setBufferSizeInBytes(minBuf * 2)
                    .setAudioPlaybackCaptureConfig(captureConfig)
                    .build()
                check(created.state == AudioRecord.STATE_INITIALIZED) { "AudioRecord failed to initialize" }
                created.startRecording()
                record = created
                configuredSampleRate = sampleRate
                configuredChannels = channelCount
                created
            }.getOrNull()
        }
    }

    private fun writeSilence(buffer: ByteBuffer, bytesNeeded: Int) {
        buffer.clear()
        if (scratch.size < bytesNeeded) scratch = ByteArray(bytesNeeded)
        else scratch.fill(0, 0, bytesNeeded)
        buffer.put(scratch, 0, bytesNeeded)
        buffer.rewind()
    }

    private fun sleepQuietly(ms: Long) {
        runCatching { Thread.sleep(ms) }
    }

    private fun releaseRecordLocked() {
        val old = record ?: return
        record = null
        configuredSampleRate = 0
        configuredChannels = 0
        runCatching { old.stop() }
        runCatching { old.release() }
    }

    override fun close() {
        synchronized(lock) {
            closed = true
            active = false
            projection = null
            releaseRecordLocked()
        }
    }
}

internal class WebRtcDataChannelAdapter(
    private val dc: DataChannel,
) : PeerDataChannel {
    @Volatile private var listener: PeerDataChannel.Listener? = null
    private var registered = false

    override val label: String
        get() = dc.label()

    override val state: PeerDataChannel.State
        get() = when (dc.state()) {
            DataChannel.State.CONNECTING -> PeerDataChannel.State.CONNECTING
            DataChannel.State.OPEN -> PeerDataChannel.State.OPEN
            DataChannel.State.CLOSING -> PeerDataChannel.State.CLOSING
            DataChannel.State.CLOSED -> PeerDataChannel.State.CLOSED
            null -> PeerDataChannel.State.CLOSED
        }

    override val bufferedAmount: Long
        get() = runCatching { dc.bufferedAmount() }.getOrDefault(0L)

    override fun send(data: ByteArray): Boolean = runCatching {
        dc.send(DataChannel.Buffer(ByteBuffer.wrap(data), true))
    }.getOrDefault(false)

    override fun close() {
        runCatching {
            if (registered) {
                dc.unregisterObserver()
                registered = false
            }
            dc.close()
        }
    }

    override fun setListener(listener: PeerDataChannel.Listener?) {
        this.listener = listener
        if (listener == null) {
            if (registered) {
                runCatching { dc.unregisterObserver() }
                registered = false
            }
            return
        }
        if (registered) return
        registered = true
        dc.registerObserver(object : DataChannel.Observer {
            override fun onBufferedAmountChange(previousAmount: Long) {
                this@WebRtcDataChannelAdapter.listener?.onBufferedAmountChange(previousAmount)
            }

            override fun onStateChange() {
                this@WebRtcDataChannelAdapter.listener?.onStateChange()
            }

            override fun onMessage(buffer: DataChannel.Buffer) {
                val data = ByteArray(buffer.data.remaining())
                buffer.data.get(data)
                this@WebRtcDataChannelAdapter.listener?.onMessage(data, buffer.binary)
            }
        })
    }
}

private class WebRtcConnectionAdapter(
    private val pc: PeerConnection,
    private val videoTrack: VideoTrack?,
    private val videoSender: RtpSender?,
    private val audioTrack: AudioTrack?,
    private val audioSource: AudioSource?,
    private val onActiveChanged: (Boolean) -> Unit,
) : PeerConnectionAdapter {
    private val closed = AtomicBoolean(false)
    private var active = false
    @Volatile private var listener: PeerConnectionAdapter.Listener? = null

    override val localSdp: String?
        get() = runCatching { pc.localDescription?.description }.getOrNull()

    override val iceGatheringState: PeerConnectionAdapter.IceGatheringState
        get() = mapGathering(runCatching { pc.iceGatheringState() }.getOrNull())

    override val iceConnectionState: PeerConnectionAdapter.IceConnectionState
        get() = mapConnection(runCatching { pc.iceConnectionState() }.getOrNull())

    override val hasVideoTrack: Boolean
        get() = videoTrack != null

    override val hasAudioTrack: Boolean
        get() = audioTrack != null

    @Synchronized
    override fun setMediaActive(enabled: Boolean) {
        if (closed.get() || enabled == active) return
        val changed = runCatching {
            check(videoTrack?.setEnabled(enabled) != false)
            check(audioTrack?.setEnabled(enabled) != false)
        }
        if (changed.isFailure) {
            close()
            return
        }
        active = enabled
        onActiveChanged(enabled)
    }

    fun attachObserver(): PeerConnection.Observer = object : PeerConnection.Observer {
        override fun onSignalingChange(newState: PeerConnection.SignalingState?) = Unit
        override fun onIceConnectionChange(newState: PeerConnection.IceConnectionState?) {
            listener?.onIceConnectionChange(mapConnection(newState))
        }
        override fun onIceConnectionReceivingChange(receiving: Boolean) = Unit
        override fun onIceGatheringChange(newState: PeerConnection.IceGatheringState?) {
            listener?.onIceGatheringChange(mapGathering(newState))
        }
        override fun onIceCandidate(candidate: IceCandidate?) {
            listener?.onIceCandidate()
        }
        override fun onIceCandidatesRemoved(candidates: Array<out IceCandidate>?) = Unit
        override fun onAddStream(stream: MediaStream?) = Unit
        override fun onRemoveStream(stream: MediaStream?) = Unit
        override fun onDataChannel(dataChannel: DataChannel?) {
            if (dataChannel != null) listener?.onDataChannel(WebRtcDataChannelAdapter(dataChannel))
        }
        override fun onRenegotiationNeeded() = Unit
    }

    override fun setListener(listener: PeerConnectionAdapter.Listener?) {
        this.listener = listener
    }

    override fun createDataChannel(label: String, negotiated: Boolean, id: Int, ordered: Boolean): PeerDataChannel {
        val init = DataChannel.Init().apply {
            this.negotiated = negotiated
            if (negotiated) this.id = id
            this.ordered = ordered
        }
        return WebRtcDataChannelAdapter(requireNotNull(pc.createDataChannel(label, init)))
    }

    override fun createOffer(): CompletableFuture<String> {
        val future = CompletableFuture<String>()
        val constraints = MediaConstraints().apply {
            mandatory.add(MediaConstraints.KeyValuePair("OfferToReceiveAudio", "false"))
            mandatory.add(MediaConstraints.KeyValuePair("OfferToReceiveVideo", "false"))
        }
        pc.createOffer(object : SdpObserver {
            override fun onCreateSuccess(sdp: SessionDescription?) {
                val text = sdp?.description
                if (text != null) future.complete(text)
                else future.completeExceptionally(IllegalStateException("Empty SDP offer"))
            }
            override fun onSetSuccess() = Unit
            override fun onCreateFailure(error: String?) {
                future.completeExceptionally(IllegalStateException(error ?: "Failed to create offer"))
            }
            override fun onSetFailure(error: String?) = Unit
        }, constraints)
        return future
    }

    override fun setLocalDescriptionOffer(sdp: String): CompletableFuture<Unit> {
        val future = CompletableFuture<Unit>()
        pc.setLocalDescription(object : SdpObserver {
            override fun onCreateSuccess(sdp: SessionDescription?) = Unit
            override fun onSetSuccess() { future.complete(Unit) }
            override fun onCreateFailure(error: String?) = Unit
            override fun onSetFailure(error: String?) {
                future.completeExceptionally(IllegalStateException(error ?: "Failed to set local description"))
            }
        }, SessionDescription(SessionDescription.Type.OFFER, sdp))
        return future
    }

    override fun setRemoteDescriptionAnswer(sdp: String): CompletableFuture<Unit> {
        val future = CompletableFuture<Unit>()
        pc.setRemoteDescription(object : SdpObserver {
            override fun onCreateSuccess(sdp: SessionDescription?) = Unit
            override fun onSetSuccess() { future.complete(Unit) }
            override fun onCreateFailure(error: String?) = Unit
            override fun onSetFailure(error: String?) {
                future.completeExceptionally(IllegalStateException(error ?: "Failed to set remote answer"))
            }
        }, SessionDescription(SessionDescription.Type.ANSWER, sdp))
        return future
    }

    override fun setRemoteDescriptionOffer(sdp: String): CompletableFuture<Unit> {
        val future = CompletableFuture<Unit>()
        pc.setRemoteDescription(object : SdpObserver {
            override fun onCreateSuccess(sdp: SessionDescription?) = Unit
            override fun onSetSuccess() { future.complete(Unit) }
            override fun onCreateFailure(error: String?) = Unit
            override fun onSetFailure(error: String?) {
                future.completeExceptionally(IllegalStateException(error ?: "Failed to set remote offer"))
            }
        }, SessionDescription(SessionDescription.Type.OFFER, sdp))
        return future
    }

    override fun createAnswer(): CompletableFuture<String> {
        val future = CompletableFuture<String>()
        val constraints = MediaConstraints().apply {
            mandatory.add(MediaConstraints.KeyValuePair("OfferToReceiveAudio", "false"))
            mandatory.add(MediaConstraints.KeyValuePair("OfferToReceiveVideo", "false"))
        }
        pc.createAnswer(object : SdpObserver {
            override fun onCreateSuccess(sdp: SessionDescription?) {
                val text = sdp?.description
                if (text != null) future.complete(text)
                else future.completeExceptionally(IllegalStateException("Empty SDP answer"))
            }
            override fun onSetSuccess() = Unit
            override fun onCreateFailure(error: String?) {
                future.completeExceptionally(IllegalStateException(error ?: "Failed to create answer"))
            }
            override fun onSetFailure(error: String?) = Unit
        }, constraints)
        return future
    }

    override fun setLocalDescriptionAnswer(sdp: String): CompletableFuture<Unit> {
        val future = CompletableFuture<Unit>()
        pc.setLocalDescription(object : SdpObserver {
            override fun onCreateSuccess(sdp: SessionDescription?) = Unit
            override fun onSetSuccess() { future.complete(Unit) }
            override fun onCreateFailure(error: String?) = Unit
            override fun onSetFailure(error: String?) {
                future.completeExceptionally(IllegalStateException(error ?: "Failed to set local answer"))
            }
        }, SessionDescription(SessionDescription.Type.ANSWER, sdp))
        return future
    }

    override fun applyVideoProfile(profile: PeerVideoProfile) {
        val sender = videoSender ?: return
        if (closed.get()) return
        runCatching {
            val params = sender.parameters ?: return
            params.degradationPreference = RtpParameters.DegradationPreference.BALANCED
            val encoding = params.encodings?.firstOrNull() ?: return
            encoding.maxBitrateBps = profile.maxBitrateBps
            encoding.minBitrateBps = profile.minBitrateBps
            encoding.maxFramerate = profile.maxFps
            encoding.networkPriority = 3
            encoding.bitratePriority = 4.0
            sender.setParameters(params)
        }
    }

    override fun close() {
        if (!closed.compareAndSet(false, true)) return
        listener = null
        synchronized(this) {
            if (active) onActiveChanged(false)
            active = false
        }
        runCatching { pc.close() }
        runCatching { videoTrack?.dispose() }
        runCatching { audioTrack?.dispose() }
        runCatching { audioSource?.dispose() }
        runCatching { pc.dispose() }
    }

    companion object {
        private fun mapGathering(state: PeerConnection.IceGatheringState?): PeerConnectionAdapter.IceGatheringState =
            when (state) {
                PeerConnection.IceGatheringState.GATHERING -> PeerConnectionAdapter.IceGatheringState.GATHERING
                PeerConnection.IceGatheringState.COMPLETE -> PeerConnectionAdapter.IceGatheringState.COMPLETE
                else -> PeerConnectionAdapter.IceGatheringState.NEW
            }

        private fun mapConnection(state: PeerConnection.IceConnectionState?): PeerConnectionAdapter.IceConnectionState =
            when (state) {
                PeerConnection.IceConnectionState.CHECKING -> PeerConnectionAdapter.IceConnectionState.CHECKING
                PeerConnection.IceConnectionState.CONNECTED -> PeerConnectionAdapter.IceConnectionState.CONNECTED
                PeerConnection.IceConnectionState.COMPLETED -> PeerConnectionAdapter.IceConnectionState.COMPLETED
                PeerConnection.IceConnectionState.FAILED -> PeerConnectionAdapter.IceConnectionState.FAILED
                PeerConnection.IceConnectionState.DISCONNECTED -> PeerConnectionAdapter.IceConnectionState.DISCONNECTED
                PeerConnection.IceConnectionState.CLOSED -> PeerConnectionAdapter.IceConnectionState.CLOSED
                else -> PeerConnectionAdapter.IceConnectionState.NEW
            }
    }
}

/**
 * Lazily initialized native WebRTC factory (arm64-v8a hardware MediaCodec H.264/VP8 +
 * optional API 29+ AudioPlaybackCapture without ever opening the microphone).
 */
internal class WebRtcPeerFactory(
    private val context: Context,
    private val capture: ScreenCaptureManager,
) : PeerConnectionFactoryAdapter {
    private val lock = Any()
    private var initialized = false
    private var eglBase: EglBase? = null
    private var factory: PeerConnectionFactory? = null
    private var audioDeviceModule: JavaAudioDeviceModule? = null
    private var audioCapturer: SystemAudioCapturer? = null
    private var surfaceHelper: SurfaceTextureHelper? = null
    private var videoSurface: Surface? = null
    private var videoSource: VideoSource? = null
    private var activeProjection: MediaProjection? = null
    private var activeMediaPeers = 0
    private var activeAudioPeers = 0
    private var currentProfile: PeerVideoProfile = PeerVideoProfile.DIRECT
    private var closed = false

    init {
        capture.setProjectionListener { projection ->
            synchronized(lock) {
                activeProjection = projection
                audioCapturer?.setProjection(projection)
            }
            syncVideoOutput()
        }
    }

    override fun isAudioStreamingAvailable(): Boolean =
        Build.VERSION.SDK_INT >= 29 &&
            context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

    private fun ensureInitializedLocked() {
        if (initialized) return
        check(!closed) { "WebRTC factory closed" }
        PeerConnectionFactory.initialize(
            PeerConnectionFactory.InitializationOptions.builder(context.applicationContext)
                .setEnableInternalTracer(false)
                .createInitializationOptions(),
        )
        val egl = EglBase.create()
        val capturer = SystemAudioCapturer(context.applicationContext).apply {
            setProjection(activeProjection)
        }
        val adm = JavaAudioDeviceModule.builder(context.applicationContext)
            .setUseHardwareAcousticEchoCanceler(false)
            .setUseHardwareNoiseSuppressor(false)
            .setUseStereoInput(true)
            .setAudioBufferCallback { buffer, audioFormat, channelCount, sampleRate, _, captureTimeNs ->
                capturer.fillBuffer(buffer, audioFormat, channelCount, sampleRate, captureTimeNs)
            }
            .createAudioDeviceModule()
        // Strictly disable microphone recording: we only feed AudioPlaybackCapture PCM.
        adm.setAudioRecordEnabled(false)

        val encoderFactory = HardwarePreferredVideoEncoderFactory(egl.eglBaseContext)
        val decoderFactory = HardwarePreferredVideoDecoderFactory(egl.eglBaseContext)
        val pcFactory = PeerConnectionFactory.builder()
            .setAudioDeviceModule(adm)
            .setVideoEncoderFactory(encoderFactory)
            .setVideoDecoderFactory(decoderFactory)
            .createPeerConnectionFactory()

        val helper = SurfaceTextureHelper.create("yoke-webrtc-capture", egl.eglBaseContext)
        val src = pcFactory.createVideoSource(/* isScreencast = */ true)
        helper.startListening { frame ->
            val currentSource = synchronized(lock) { videoSource } ?: return@startListening
            currentSource.capturerObserver.onFrameCaptured(frame)
        }

        eglBase = egl
        audioCapturer = capturer
        audioDeviceModule = adm
        factory = pcFactory
        surfaceHelper = helper
        videoSurface = Surface(helper.surfaceTexture)
        videoSource = src
        initialized = true
    }

    override fun createConnection(
        route: PeerRoute,
        servers: List<PeerIceServer>,
        media: PeerMediaMode?,
        surfaceId: String?,
        audioEnabled: Boolean,
    ): PeerConnectionAdapter {
        val pcFactory: PeerConnectionFactory
        val sharedVideoSource: VideoSource?
        val useAudio: Boolean
        synchronized(lock) {
            ensureInitializedLocked()
            pcFactory = requireNotNull(factory)
            sharedVideoSource = if (media != null) videoSource else null
            useAudio = media == PeerMediaMode.AV && audioEnabled && isAudioStreamingAvailable()
        }

        val rtcServers = servers.map { server ->
            PeerConnection.IceServer.builder(server.urls).apply {
                server.username?.let(::setUsername)
                server.credential?.let(::setPassword)
            }.createIceServer()
        }
        val rtcConfig = PeerConnection.RTCConfiguration(rtcServers).apply {
            sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
            bundlePolicy = PeerConnection.BundlePolicy.MAXBUNDLE
            rtcpMuxPolicy = PeerConnection.RtcpMuxPolicy.REQUIRE
            enableDscp = true
            audioJitterBufferFastAccelerate = true
            audioJitterBufferMaxPackets = 20
            if (route == PeerRoute.RELAY) {
                iceTransportsType = PeerConnection.IceTransportsType.RELAY
                presumeWritableWhenFullyRelayed = true
            } else {
                iceTransportsType = PeerConnection.IceTransportsType.ALL
                tcpCandidatePolicy = PeerConnection.TcpCandidatePolicy.DISABLED
            }
            continualGatheringPolicy = PeerConnection.ContinualGatheringPolicy.GATHER_ONCE
        }

        lateinit var adapter: WebRtcConnectionAdapter
        var observerRef: PeerConnection.Observer? = null
        val delegatingObserver = object : PeerConnection.Observer {
            override fun onSignalingChange(s: PeerConnection.SignalingState?) { observerRef?.onSignalingChange(s) }
            override fun onIceConnectionChange(s: PeerConnection.IceConnectionState?) { observerRef?.onIceConnectionChange(s) }
            override fun onIceConnectionReceivingChange(b: Boolean) { observerRef?.onIceConnectionReceivingChange(b) }
            override fun onIceGatheringChange(s: PeerConnection.IceGatheringState?) { observerRef?.onIceGatheringChange(s) }
            override fun onIceCandidate(c: IceCandidate?) { observerRef?.onIceCandidate(c) }
            override fun onIceCandidatesRemoved(c: Array<out IceCandidate>?) { observerRef?.onIceCandidatesRemoved(c) }
            override fun onAddStream(s: MediaStream?) { observerRef?.onAddStream(s) }
            override fun onRemoveStream(s: MediaStream?) { observerRef?.onRemoveStream(s) }
            override fun onDataChannel(d: DataChannel?) { observerRef?.onDataChannel(d) }
            override fun onRenegotiationNeeded() { observerRef?.onRenegotiationNeeded() }
        }
        val pc = requireNotNull(pcFactory.createPeerConnection(rtcConfig, delegatingObserver)) {
            "Failed to create PeerConnection"
        }

        var videoTrack: VideoTrack? = null
        var videoSender: RtpSender? = null
        var audioTrack: AudioTrack? = null
        var audioSource: AudioSource? = null

        try {
            if (sharedVideoSource != null) {
                videoTrack = pcFactory.createVideoTrack("yoke-video", sharedVideoSource)
                check(videoTrack.setEnabled(false))
                val transceiver = pc.addTransceiver(
                    videoTrack,
                    RtpTransceiver.RtpTransceiverInit(
                        RtpTransceiver.RtpTransceiverDirection.SEND_ONLY,
                        listOf("arteam-surface"),
                    ),
                )
                videoSender = transceiver?.sender
            }
            if (useAudio) {
                audioSource = pcFactory.createAudioSource(MediaConstraints())
                audioTrack = pcFactory.createAudioTrack("yoke-audio", audioSource)
                check(audioTrack.setEnabled(false))
                pc.addTransceiver(
                    audioTrack,
                    RtpTransceiver.RtpTransceiverInit(
                        RtpTransceiver.RtpTransceiverDirection.SEND_ONLY,
                        listOf("arteam-surface"),
                    ),
                )
            }
        } catch (error: Throwable) {
            runCatching { pc.close() }
            runCatching { videoTrack?.dispose() }
            runCatching { audioTrack?.dispose() }
            runCatching { audioSource?.dispose() }
            runCatching { pc.dispose() }
            throw error
        }

        val trackVideo = videoTrack != null
        val trackAudio = audioTrack != null
        // Negotiation creates disabled tracks. Only a bound surface watch can
        // enable them, even if another viewer already started MediaProjection.
        adapter = WebRtcConnectionAdapter(pc, videoTrack, videoSender, audioTrack, audioSource) { enabled ->
            val delta = if (enabled) 1 else -1
            synchronized(lock) {
                if (trackVideo) activeMediaPeers = (activeMediaPeers + delta).coerceAtLeast(0)
                if (trackAudio) {
                    activeAudioPeers = (activeAudioPeers + delta).coerceAtLeast(0)
                    audioCapturer?.setActive(activeAudioPeers > 0)
                }
            }
            syncVideoOutput()
        }
        observerRef = adapter.attachObserver()
        adapter.applyVideoProfile(PeerVideoProfile.forRoute(route))
        syncVideoOutput()
        return adapter
    }

    override fun updateVideoProfile(profile: PeerVideoProfile) {
        synchronized(lock) { currentProfile = profile }
        syncVideoOutput()
    }

    private fun syncVideoOutput() {
        val surface: Surface?
        val helper: SurfaceTextureHelper?
        val profile: PeerVideoProfile
        val shouldDrive: Boolean
        synchronized(lock) {
            shouldDrive = !closed && initialized && activeMediaPeers > 0 && activeProjection != null
            surface = if (shouldDrive) videoSurface else null
            helper = surfaceHelper
            profile = currentProfile
        }
        if (shouldDrive && surface != null && helper != null) {
            capture.setVideoOutput(surface, profile) { vw, vh ->
                helper.setTextureSize(vw, vh)
            }
        } else {
            capture.setVideoOutput(null, null, null)
        }
    }

    override fun close() {
        val oldSurface: Surface?
        val oldHelper: SurfaceTextureHelper?
        val oldSource: VideoSource?
        val oldFactory: PeerConnectionFactory?
        val oldAdm: JavaAudioDeviceModule?
        val oldCapturer: SystemAudioCapturer?
        val oldEgl: EglBase?
        synchronized(lock) {
            if (closed) return
            closed = true
            activeMediaPeers = 0
            activeAudioPeers = 0
            activeProjection = null
            oldSurface = videoSurface; videoSurface = null
            oldHelper = surfaceHelper; surfaceHelper = null
            oldSource = videoSource; videoSource = null
            oldFactory = factory; factory = null
            oldAdm = audioDeviceModule; audioDeviceModule = null
            oldCapturer = audioCapturer; audioCapturer = null
            oldEgl = eglBase; eglBase = null
        }
        capture.setProjectionListener(null)
        capture.setVideoOutput(null, null, null)
        runCatching { oldCapturer?.close() }
        runCatching { oldHelper?.stopListening() }
        runCatching { oldSurface?.release() }
        runCatching { oldHelper?.dispose() }
        runCatching { oldSource?.dispose() }
        runCatching { oldFactory?.dispose() }
        runCatching { oldAdm?.release() }
        runCatching { oldEgl?.release() }
    }
}
