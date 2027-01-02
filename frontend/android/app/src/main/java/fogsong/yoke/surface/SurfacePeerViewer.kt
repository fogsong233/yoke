package fogsong.yoke.surface

import android.content.Context
import android.graphics.BitmapFactory
import android.os.SystemClock
import fogsong.yoke.kernel.DeviceKernel as K
import fogsong.yoke.kernel.MediaRecovery
import fogsong.yoke.data.model.RemoteSurfaceInfo
import fogsong.yoke.logic.CenterClient
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import okhttp3.Call
import okhttp3.Callback
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import org.json.JSONObject
import org.webrtc.*
import java.io.IOException
import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resumeWithException
import kotlin.math.roundToInt

internal suspend fun watchRemoteSurface(context: Context, client: CenterClient, target: RemoteSurfaceInfo) =
    coroutineScope {
        val revision = client.state.value.surfaceWatchRevision
        val desktop = target.kind == "desktop"
        client.bindSurface(target.hostId, target.id, "server")
        val snapshots = launch(start = CoroutineStart.UNDISPATCHED) {
            if (desktop && target.stream == "video") {
                withTimeoutOrNull(2_500L) {
                    client.state.first { it.desktopVideoFallback || it.surfaceWatchRevision != revision }
                }
                if (client.state.value.surfaceWatchRevision != revision) return@launch
            }
            client.pollSurfaceSnapshots(target.hostId, target.id)
        }
        val modes = if (target.stream != null) listOf(true, false) else listOf(false)
        try {
            if (desktop && target.stream == "video") {
                watchDesktop(context, client, target, revision)
                snapshots.join()
                return@coroutineScope
            }
            for (video in modes) {
                val viewer = raceSurface(context, client, target, video)
                if (viewer?.denied == true || viewer?.released == true) return@coroutineScope
                client.bindSurface(target.hostId, target.id, "server")
            }
            snapshots.join()
        } finally {
            snapshots.cancel()
        }
    }

private const val DIRECT_GRACE_MS = 700L

private sealed interface SurfaceAttempt {
    data class Frame(val viewer: SurfacePeerViewer) : SurfaceAttempt
    data class Ended(val viewer: SurfacePeerViewer) : SurfaceAttempt
    data object RelayGraceElapsed : SurfaceAttempt
}

private suspend fun raceSurface(context: Context, client: CenterClient, target: RemoteSurfaceInfo, wantVideo: Boolean) =
    coroutineScope {
        val events = Channel<SurfaceAttempt>(Channel.UNLIMITED)
        val desktop = target.kind == "desktop" && wantVideo
        val routes = PeerRoute.entries.map { it to false } + if (target.lan) listOf(PeerRoute.DIRECT to true) else emptyList()
        val jobs = routes.associate { (route, lan) ->
            val viewer = SurfacePeerViewer(client, target.hostId, target.id, route, desktop = desktop, lan = lan,
                onFrame = { events.trySend(SurfaceAttempt.Frame(it)) })
            viewer to launch {
                try {
                    if (lan) viewer.streamLan() else viewer.stream(context, wantVideo)
                } catch (failure: Exception) {
                    currentCoroutineContext().ensureActive()
                    android.util.Log.w("SurfaceViewer", "${route.wire} failed: ${failure.javaClass.simpleName}")
                } catch (failure: LinkageError) {
                    android.util.Log.w("SurfaceViewer", "WebRTC unavailable", failure)
                } finally {
                    events.trySend(SurfaceAttempt.Ended(viewer))
                }
            }
        }
        val pending = jobs.keys.toMutableSet()
        var last: SurfacePeerViewer? = null
        var deferredRelay: SurfacePeerViewer? = null
        var relayTimer: Job? = null
        suspend fun promote(viewer: SurfacePeerViewer): Boolean {
            if (!client.promoteSurfaceCandidate(viewer)) return false
            relayTimer?.cancel()
            jobs.forEach { (other, task) -> if (other !== viewer) task.cancel() }
            jobs.getValue(viewer).join()
            return true
        }
        try {
            while (pending.isNotEmpty()) {
                when (val event = events.receive()) {
                    is SurfaceAttempt.Frame -> {
                        val viewer = event.viewer
                        if (viewer.route == PeerRoute.RELAY && pending.any { it.route == PeerRoute.DIRECT }) {
                            if (deferredRelay == null) {
                                deferredRelay = viewer
                                relayTimer = launch {
                                    delay(DIRECT_GRACE_MS)
                                    events.trySend(SurfaceAttempt.RelayGraceElapsed)
                                }
                            }
                            continue
                        }
                        if (promote(viewer)) return@coroutineScope viewer
                    }
                    SurfaceAttempt.RelayGraceElapsed -> {
                        val relay = deferredRelay ?: continue
                        deferredRelay = null
                        if (promote(relay)) return@coroutineScope relay
                    }
                    is SurfaceAttempt.Ended -> {
                        val viewer = event.viewer
                        last = viewer
                        pending.remove(viewer)
                        if (viewer.denied) return@coroutineScope viewer
                        if (viewer === deferredRelay) {
                            deferredRelay = null
                            relayTimer?.cancel()
                        }
                        if (deferredRelay != null && pending.none { it.route == PeerRoute.DIRECT }) {
                            val relay = deferredRelay!!
                            deferredRelay = null
                            if (promote(relay)) return@coroutineScope relay
                        }
                    }
                }
            }
            last
        } finally {
            relayTimer?.cancel()
            jobs.values.forEach { it.cancel() }
            events.close()
        }
    }

private suspend fun watchDesktop(
    context: Context, client: CenterClient, target: RemoteSurfaceInfo, revision: Long,
) {
    val recovery = MediaRecovery()
    recovery.step(K.VIDEO_OPEN)
    while (currentCoroutineContext().isActive) {
        if (client.currentOrigin == null || client.state.value.surfaceWatchRevision != revision) return
        val viewer = raceSurface(context, client, target, wantVideo = true)
        if (viewer?.released == true || viewer?.denied == true) {
            if (viewer.denied) client.desktopVideoFailed(target, revision, denied = true)
            return
        }
        if (viewer?.hasFrame() == true) recovery.step(K.VIDEO_FRAME)
        val action = recovery.step(if (viewer?.video?.incompatible == true) K.VIDEO_MISMATCH else K.VIDEO_FAILED, 1L)
        client.bindSurface(target.hostId, target.id, "server")
        if (action != K.VIDEO_WAIT) {
            client.desktopVideoFailed(target, revision)
            return
        }
        delay(recovery.delayMs)
        recovery.step(K.VIDEO_TIMER)
    }
}

// This process never requests local capture, microphone or camera access.
internal class SurfacePeerViewer(
    private val client: CenterClient,
    val host: String,
    val surface: String,
    val route: PeerRoute,
    val desktop: Boolean = false,
    val lan: Boolean = false,
    private val onFrame: ((SurfacePeerViewer) -> Unit)? = null,
) {
    data class Stats(val rttMs: Int, val fps: Int)
    private val mutableStats = MutableStateFlow<Stats?>(null)
    val stats = mutableStats.asStateFlow()
    private val selected = CompletableDeferred<Unit>()
    @Volatile private var lanStream: SurfaceLanStream? = null
    @Volatile private var stillFrame = false
    fun hasFrame() = stillFrame || video.receivedFrame()
    fun markSelected() { selected.complete(Unit) }

    val video = SurfaceVideo(onFirstFrame = { onFrame?.invoke(this) }) {
        val state = client.state.value
        state.surfaces.firstOrNull { it.hostId == host && it.id == surface && it.available }?.let {
            VideoLayout(it.width, it.height, state.surfaceGeometryEpoch, padded = true)
        }
    }
    @Volatile private var input: PeerBlockChannel? = null
    @Volatile var released = false
        private set
    private val origin = requireNotNull(client.currentOrigin)
    private val page = UUID.randomUUID().toString()
    private val link = UUID.randomUUID().toString()
    private val label = UUID.randomUUID().toString()
    private val packets = Channel<DecodedPeerPacket>(Channel.CONFLATED)
    private val http = client.httpClient.newBuilder().callTimeout(17, TimeUnit.SECONDS).build()

    @Volatile var denied = false
        private set

    fun rejectWatch(permissionDenied: Boolean) {
        input = null
        denied = permissionDenied
        packets.close()
        lanStream?.close()
    }

    fun stop() {
        if (input != null || lanStream != null) released = true
        input = null
        packets.close()
        lanStream?.close()
    }

    fun sendInput(packet: JSONObject): Boolean {
        if (client.currentOrigin != origin || packet.optString("hostId") != host ||
            packet.optString("surfaceId") != surface) return false
        if (lan) return selected.isCompleted && lanStream?.sendInput(packet) == true
        val channel = input ?: return false
        val encoded = PeerPacketCodec.encode(packet) ?: return false
        return encoded.size <= PEER_FRAME_SIZE && channel.sendBlock(PeerBlock(PEER_NOTIFY_OFFSET, encoded))
    }

    suspend fun streamLan() = withContext(Dispatchers.IO) {
        try {
            val grant = withContext(Dispatchers.Main.immediate) { client.prepareSurfaceLan(this@SurfacePeerViewer) }
                ?: return@withContext
            val stream = SurfaceLanStream.open(grant, origin)
            lanStream = stream
            var previous = 0L
            var averageMs = 0.0
            var statsAt = 0L
            var renewAt = Long.MAX_VALUE
            while (isActive) {
                val start = SystemClock.elapsedRealtime()
                val packet = stream.next(client.directViewport(this@SurfacePeerViewer))
                val received = SystemClock.elapsedRealtime()
                val header = JSONObject(packet.header)
                val meta = header.optJSONObject("meta") ?: break
                val data = packet.payload ?: break
                val epoch = header.optLong("geometryEpoch", -1)
                if (header.optString("type") != "surface_frame" || header.optString("hostId") != host ||
                    meta.optString("surfaceId") != surface || meta.optString("tier") != "direct" ||
                    meta.optInt("bytes") != data.size || epoch < 0) break
                val state = withTimeout(K.VIDEO_STALL_MS.toLong()) {
                    client.state.first { it.surfaceGeometryEpoch >= epoch || !it.connected }
                }
                if (!state.connected || state.activeSurfaceId != surface || state.activeSurfaceHostId != host) break
                if (state.surfaceGeometryEpoch > epoch) continue
                val target = state.surfaces.firstOrNull { it.id == surface && it.hostId == host && it.available } ?: break
                val crop = meta.optJSONObject("region")?.let {
                    SurfaceFrameRegion.read(it, target.width, target.height) ?: return@withContext
                }
                val width = meta.optInt("width")
                val height = meta.optInt("height")
                if (K.frameCompatible(width, height, crop?.width ?: target.width, crop?.height ?: target.height, 0) != 1) break
                if (!stillFrame) {
                    val first = BitmapFactory.decodeByteArray(data, 0, data.size) ?: break
                    val compatible = first.width == width && first.height == height
                    first.recycle()
                    if (!compatible) break
                    stillFrame = true
                    onFrame?.invoke(this@SurfacePeerViewer)
                    selected.await()
                    renewAt = SystemClock.elapsedRealtime() + K.SURFACE_LAN_LEASE_MS / 2
                }
                val valid = withContext(Dispatchers.Main.immediate) {
                    if (received >= renewAt) {
                        if (!client.renewSurfaceLan(this@SurfacePeerViewer, grant.session)) return@withContext false
                        renewAt = received + K.SURFACE_LAN_LEASE_MS / 2
                    }
                    if (client.surfacePeer.value === this@SurfacePeerViewer)
                        client.receiveSurfacePacket(host, surface, header, data)
                    true
                }
                if (!valid) break
                if (previous != 0L) {
                    val delta = (received - previous).coerceAtLeast(1).toDouble()
                    averageMs = if (averageMs == 0.0) delta else averageMs * 0.8 + delta * 0.2
                }
                previous = received
                if (averageMs > 0 && received - statsAt >= 1000) {
                    statsAt = received
                    mutableStats.value = Stats((received - start).toInt(), (1000.0 / averageMs).roundToInt())
                }
                delay(K.snapshotDelayMs((received - start).coerceAtMost(12_000).toInt(), 1).toLong())
            }
        } finally {
            lanStream?.close()
            lanStream = null
            withContext(Dispatchers.Main.immediate + NonCancellable) { client.releaseSurfacePeer(this@SurfacePeerViewer) }
        }
    }

    private suspend fun signal(op: String, body: JSONObject = JSONObject()): JSONObject = suspendCancellableCoroutine { result ->
        check(op == "close" || client.currentOrigin == origin)
        val url = origin.toHttpUrl().newBuilder().addPathSegments("api/peer")
            .addQueryParameter("surfaceHost", host).build()
        val req = Request.Builder().url(url).header("Origin", origin)
            .header("X-Agent-Team-Peer-Client", page)
            .header("X-Yoke-Surface-Peer", "dedicated")
            .post(body.put("op", op).put("link", link).toString().toRequestBody("application/json".toMediaType()))
            .build()
        val call = http.newCall(req)
        result.invokeOnCancellation { call.cancel() }
        call.enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) = result.resumeWithException(e)
            override fun onResponse(call: Call, response: Response) {
                result.resumeWith(runCatching {
                    response.use {
                        if (op != "close" && (it.code == 401 || it.code == 403)) denied = true
                        check(it.isSuccessful) { "Surface signaling HTTP " + it.code }
                        JSONObject(requireNotNull(it.body).string())
                    }
                })
            }
        })
    }

    suspend fun stream(context: Context, wantVideo: Boolean) = withContext(Dispatchers.IO) {
        val viewerScope = this
        var pc: PeerConnection? = null
        var videoPc: PeerConnection? = null
        var videoReceiver: PeerAnswer? = null
        var preOffer: Deferred<String>? = null
        val handshake = if (desktop) DesktopVideoHandshake() else null
        if (handshake != null) packets.invokeOnClose { handshake.close() }
        var track: VideoTrack? = null
        var control: PeerBlockChannel? = null
        var frames: PeerBlockChannel? = null
        val timer = ExecutorPeerScheduler()
        try {
            val offer = withTimeout(K.peerDialMs(if (route == PeerRoute.RELAY) K.RELAY else K.DIRECT).toLong()) {
                val description = signal("offer", JSONObject().put("route", route.wire).apply {
                    if (wantVideo) put("media", "video").put("surfaceId", surface)
                })
                check(description.getString("op") == "description")
                if (handshake != null) {
                    val receiver = PeerAnswer { packets.close() }
                    val media = receiver.create(context, description, route, receiveVideo = true)
                    videoReceiver = receiver
                    videoPc = media
                    preOffer = viewerScope.async { receiver.offerVideo(media) }
                }
                val session = PeerAnswer { packets.close() }
                val connection = session.create(context, description, route)
                pc = connection
                val channel = connection.createDataChannel(PEER_CONTROL_LABEL, DataChannel.Init().apply {
                    negotiated = true
                    id = 0
                })
                val controlChannel = PeerBlockChannel(WebRtcDataChannelAdapter(channel), timer, { packets.close() },
                    onBlock = { CompletableFuture.completedFuture(it) })
                control = controlChannel
                val sdp = session.answer(connection, description)
                if (wantVideo && !desktop) {
                    track = connection.receivers.firstNotNullOfOrNull { it.track() as? VideoTrack }
                    track?.addSink(video)
                }
                check(signal("accept", JSONObject().put("sdp", sdp)).getString("op") == "ok")
                val ready = controlChannel.ready()
                runInterruptible { ready.get(10, TimeUnit.SECONDS) }
                val data = WebRtcDataChannelAdapter(connection.createDataChannel(label, DataChannel.Init()))
                val frameChannel = PeerBlockChannel(data, timer, { packets.close() }, onBlock = { block ->
                    if (handshake != null && block.offset == DESKTOP_SIGNAL_OFFSET) {
                        handshake.submit(block)
                    } else {
                        val decoded = PeerPacketCodec.decode(block.offset, block.data)
                        val receipt = if (decoded.payload == null) {
                            runCatching {
                                JSONObject(decoded.header).takeIf { it.optString("type") == "surface_input_receipt" }
                            }.getOrNull()
                        } else null
                        if (receipt != null) client.receivePeerInputReceipt(this@SurfacePeerViewer, receipt)
                        else packets.trySend(decoded)
                        CompletableFuture.completedFuture(PeerBlock(0, ByteArray(0)))
                    }
                })
                frames = frameChannel
                val opened = frameChannel.ready()
                runInterruptible { opened.get(10, TimeUnit.SECONDS) }
                val ref = JSONObject().put("page", page).put("link", link).put("channel", label)
                input = frameChannel
                withContext(Dispatchers.Main.immediate) {
                    check(client.currentOrigin == origin)
                    if (onFrame != null) {
                        check(client.prepareSurfaceCandidate(this@SurfacePeerViewer, ref))
                        if (video.receivedFrame()) onFrame.invoke(this@SurfacePeerViewer)
                    } else {
                        client.bindSurface(host, surface, route.wire, ref, this@SurfacePeerViewer)
                        check(client.surfacePeer.value === this@SurfacePeerViewer)
                    }
                }
                description
            }
            if (handshake != null) {
                val receiver = checkNotNull(videoReceiver)
                handshake.negotiate(
                    offer = { checkNotNull(preOffer).await() },
                    accept = { sdp ->
                        track = receiver.acceptVideo(checkNotNull(videoPc), sdp).also { it.addSink(video) }
                    },
                )
            }
            val started = System.nanoTime()
            var waitingSince = started
            var epoch = client.state.value.surfaceGeometryEpoch
            var imageEpoch: Long? = null
            var sampleAt = 0L
            var previousFrames: Long? = null
            while (isActive) {
                val packet = withTimeoutOrNull(1000L) { packets.receive() }
                val state = client.state.value
                val target = state.surfaces.firstOrNull { it.hostId == host && it.id == surface }
                if (state.surfaceGeometryEpoch != epoch) {
                    epoch = state.surfaceGeometryEpoch
                    waitingSince = System.nanoTime()
                }
                if (desktop) {
                    if (video.stalled(started)) break
                }
                val now = SystemClock.elapsedRealtime()
                if (now - sampleAt >= 1000) {
                    val elapsed = now - sampleAt
                    sampleAt = now
                    (videoPc ?: pc)?.getStats { report ->
                        val stats = report.statsMap.values
                        val rtt = stats.firstNotNullOfOrNull {
                            if (it.type == "candidate-pair" && it.members["nominated"] == true &&
                                it.members["state"] == "succeeded") (it.members["currentRoundTripTime"] as? Number)?.toDouble()
                            else null
                        }
                        val frames = stats.firstNotNullOfOrNull {
                            if (it.type == "inbound-rtp" && it.members["kind"] == "video")
                                (it.members["framesDecoded"] as? Number)?.toLong() else null
                        }
                        val previous = previousFrames
                        previousFrames = frames
                        if (rtt != null && frames != null && previous != null && frames >= previous)
                            mutableStats.value = Stats((rtt * 1000).roundToInt(), ((frames - previous) * 1000.0 / elapsed).roundToInt())
                    }
                }
                if (packet != null) {
                    val header = JSONObject(packet.header)
                    if (!desktop && onFrame != null && !selected.isCompleted && target != null &&
                        compatibleStill(packet, header, target, epoch)) {
                        stillFrame = true
                        onFrame.invoke(this@SurfacePeerViewer)
                        selected.await()
                    }
                    withContext(Dispatchers.Main.immediate) {
                        if (client.surfacePeer.value === this@SurfacePeerViewer) {
                            val previous = client.state.value.surfaceFrameBytes
                            client.receiveSurfacePacket(host, surface, header, packet.payload)
                            if (client.state.value.surfaceFrameBytes !== previous) {
                                imageEpoch = client.state.value.surfaceGeometryEpoch
                                video.imageReceived()
                            }
                        }
                    }
                }
                val videoReady = target != null && video.layout.value?.matches(target.width, target.height, epoch) == true
                if (!desktop && imageEpoch != epoch && !videoReady && System.nanoTime() - waitingSince >= 9_000_000_000L) break
            }
        } finally {
            input = null
            packets.close()
            preOffer?.cancel()
            try {
                withContext(NonCancellable) { runCatching { preOffer?.join() } }
                withContext(Dispatchers.Main.immediate + NonCancellable) {
                    client.releaseSurfacePeer(this@SurfacePeerViewer)
                }
                track?.removeSink(video)
                video.close()
                videoPc?.dispose()
                frames?.close()
                control?.close()
                pc?.dispose()
            } finally {
                timer.close()
                withContext(NonCancellable) {
                    withTimeoutOrNull(1800) { runCatching { signal("close") } }
                }
            }
        }
    }

    private fun compatibleStill(packet: DecodedPeerPacket, header: JSONObject, target: RemoteSurfaceInfo, epoch: Long): Boolean {
        if (header.optString("type") != "surface_frame" || header.optString("hostId") != host ||
            header.optLong("geometryEpoch", epoch) != epoch) return false
        val meta = header.optJSONObject("meta") ?: return false
        val data = packet.payload ?: return false
        val width = meta.optInt("width")
        val height = meta.optInt("height")
        if (meta.optString("surfaceId") != surface || data.size != meta.optInt("bytes") ||
            K.frameCompatible(width, height, target.width, target.height, 0) != 1) return false
        val image = BitmapFactory.decodeByteArray(data, 0, data.size) ?: return false
        return try { image.width == width && image.height == height } finally { image.recycle() }
    }
}
