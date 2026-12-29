package fogsong.yoke.surface

import android.content.Context
import fogsong.yoke.kernel.DeviceKernel as K
import fogsong.yoke.kernel.MediaRecovery
import fogsong.yoke.data.model.RemoteSurfaceInfo
import fogsong.yoke.logic.CenterClient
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

internal suspend fun watchRemoteSurface(context: Context, client: CenterClient, target: RemoteSurfaceInfo) =
    coroutineScope {
        client.bindSurface(target.hostId, target.id, "server")
        val desktop = target.kind == "desktop"
        if (desktop && target.stream == "video") {
            client.requestSurfaceSnapshot(target.hostId, target.id)
            // Only the native video sender provides continuous desktop frames.
            // A data-only route could leave a still image looking like a live session.
            val recovery = MediaRecovery()
            var action = recovery.step(K.VIDEO_OPEN)
            while (isActive) {
                val state = client.state.value
                if (client.currentOrigin == null || !state.connected ||
                    state.activeSurfaceHostId != target.hostId || state.activeSurfaceId != target.id ||
                    state.surfaces.none { it.hostId == target.hostId && it.id == target.id && it.available }
                ) return@coroutineScope
                val route = when (action) {
                    K.VIDEO_DIAL -> PeerRoute.DIRECT
                    K.VIDEO_TURN -> PeerRoute.RELAY
                    else -> return@coroutineScope
                }
                val viewer = SurfacePeerViewer(client, target.hostId, target.id, route, desktop = true)
                try {
                    viewer.stream(context, wantVideo = true)
                } catch (failure: Exception) {
                    currentCoroutineContext().ensureActive()
                    android.util.Log.w("SurfaceViewer", "Desktop ${route.wire} failed: ${failure.javaClass.simpleName}")
                } catch (_: LinkageError) {
                    client.bindSurface(target.hostId, target.id, "server")
                    return@coroutineScope
                }
                if (viewer.released || viewer.denied) {
                    recovery.step(if (viewer.denied) K.VIDEO_DENIED else K.VIDEO_CLOSE)
                    return@coroutineScope
                }
                if (viewer.video.receivedFrame()) recovery.step(K.VIDEO_FRAME)
                action = recovery.step(
                    if (viewer.video.incompatible) K.VIDEO_MISMATCH else K.VIDEO_FAILED,
                    if (route == PeerRoute.RELAY) 1L else 0L,
                )
                if (action == K.VIDEO_TURN) continue
                client.bindSurface(target.hostId, target.id, "server")
                if (viewer.video.receivedFrame() || client.state.value.surfaceFrameBytes == null) {
                    client.requestSurfaceSnapshot(target.hostId, target.id)
                }
                if (action != K.VIDEO_WAIT) break
                delay(recovery.delayMs)
                action = recovery.step(K.VIDEO_TIMER)
            }
            return@coroutineScope
        }
        launch {
            while (isActive) {
                client.requestSurfaceSnapshot(target.hostId, target.id)
                if (desktop) break
                delay(1500)
            }
        }
        val modes = if (target.stream != null) listOf(true, false) else listOf(false)
        routes@ for (video in modes) {
            for (route in PeerRoute.entries) {
                val viewer = SurfacePeerViewer(client, target.hostId, target.id, route)
                try {
                    viewer.stream(context, video)
                } catch (failure: Exception) {
                    currentCoroutineContext().ensureActive()
                    android.util.Log.w("SurfaceViewer", "Route " + route.wire + " failed: " + failure.javaClass.simpleName)
                } catch (failure: LinkageError) {
                    android.util.Log.w("SurfaceViewer", "WebRTC unavailable", failure)
                    client.bindSurface(target.hostId, target.id, "server")
                    break@routes
                }
                if (viewer.denied || viewer.released) return@coroutineScope
                client.bindSurface(target.hostId, target.id, "server")
            }
        }
    }

// This process never requests local capture, microphone or camera access.
internal class SurfacePeerViewer(
    private val client: CenterClient,
    val host: String,
    val surface: String,
    val route: PeerRoute,
    val desktop: Boolean = false,
) {
    val video = SurfaceVideo(onFirstFrame = { if (desktop) client.desktopFrameReady(this) }) {
        val state = client.state.value
        state.surfaces.firstOrNull { it.hostId == host && it.id == surface && it.available }?.let {
            VideoLayout(it.width, it.height, state.surfaceGeometryEpoch, padded = !desktop)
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
    }

    fun stop() {
        if (input != null) released = true
        input = null
        packets.close()
    }

    fun sendInput(packet: JSONObject): Boolean {
        val channel = input ?: return false
        if (client.currentOrigin != origin || packet.optString("hostId") != host ||
            packet.optString("surfaceId") != surface) return false
        val encoded = PeerPacketCodec.encode(packet) ?: return false
        return encoded.size <= PEER_FRAME_SIZE && channel.sendBlock(PeerBlock(PEER_NOTIFY_OFFSET, encoded))
    }

    private suspend fun signal(op: String, body: JSONObject = JSONObject()) = runInterruptible(Dispatchers.IO) {
        check(client.currentOrigin == origin)
        val url = origin.toHttpUrl().newBuilder().addPathSegments("api/peer")
            .addQueryParameter("surfaceHost", host).build()
        val req = Request.Builder().url(url).header("Origin", origin)
            .header("X-Agent-Team-Peer-Client", page)
            .post(body.put("op", op).put("link", link).toString().toRequestBody("application/json".toMediaType()))
            .build()
        http.newCall(req).execute().use {
            if (op != "close" && (it.code == 401 || it.code == 403)) denied = true
            check(it.isSuccessful) { "Surface signaling HTTP " + it.code }
            JSONObject(requireNotNull(it.body).string())
        }
    }

    suspend fun stream(context: Context, wantVideo: Boolean) = withContext(Dispatchers.IO) {
        var pc: PeerConnection? = null
        var videoPc: PeerConnection? = null
        val handshake = if (desktop) DesktopVideoHandshake() else null
        if (handshake != null) packets.invokeOnClose { handshake.close() }
        var track: VideoTrack? = null
        var control: PeerBlockChannel? = null
        var frames: PeerBlockChannel? = null
        val timer = ExecutorPeerScheduler()
        try {
            val offer = signal("offer", JSONObject().put("route", route.wire).apply {
                if (wantVideo) put("media", "video").put("surfaceId", surface)
            })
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
            if (wantVideo && !desktop) {
                track = connection.receivers.firstNotNullOfOrNull { it.track() as? VideoTrack }
                track?.addSink(video)
            }
            check(signal("accept", JSONObject().put("sdp", sdp)).getString("op") == "ok")
            val ready = control.ready()
            runInterruptible { ready.get(10, TimeUnit.SECONDS) }
            val data = WebRtcDataChannelAdapter(connection.createDataChannel(label, DataChannel.Init()))
            frames = PeerBlockChannel(data, timer, { packets.close() }, onBlock = { block ->
                if (handshake != null && block.offset == DESKTOP_SIGNAL_OFFSET) {
                    handshake.submit(block)
                } else {
                    packets.trySend(PeerPacketCodec.decode(block.offset, block.data))
                    CompletableFuture.completedFuture(PeerBlock(0, ByteArray(0)))
                }
            })
            val opened = frames.ready()
            runInterruptible { opened.get(10, TimeUnit.SECONDS) }
            val ref = JSONObject().put("page", page).put("link", link).put("channel", label)
            input = frames
            withContext(Dispatchers.Main.immediate) {
                check(client.currentOrigin == origin)
                client.bindSurface(host, surface, route.wire, ref, this@SurfacePeerViewer)
                check(client.surfacePeer.value === this@SurfacePeerViewer)
            }
            if (handshake != null) {
                val receiver = PeerAnswer { packets.close() }
                handshake.negotiate(
                    offer = {
                        val media = receiver.create(context, offer, route, receiveVideo = true)
                        videoPc = media
                        receiver.offerVideo(media)
                    },
                    accept = { sdp ->
                        track = receiver.acceptVideo(checkNotNull(videoPc), sdp).also { it.addSink(video) }
                    },
                )
            }
            val started = System.nanoTime()
            var lastImage = started
            while (isActive) {
                val packet = withTimeoutOrNull(if (desktop) 1000L else 9000L) { packets.receive() }
                val state = client.state.value
                val target = state.surfaces.firstOrNull { it.hostId == host && it.id == surface }
                if (desktop) {
                    if (video.stalled(started)) break
                } else if (target != null && video.layout.value?.matches(
                        target.width, target.height, state.surfaceGeometryEpoch,
                    ) == true) lastImage = System.nanoTime()
                else if (System.nanoTime() - lastImage >= 9_000_000_000L) break
                if (packet == null) continue
                val header = JSONObject(packet.header)
                withContext(Dispatchers.Main.immediate) {
                    if (client.surfacePeer.value === this@SurfacePeerViewer) {
                        val previous = client.state.value.surfaceFrameBytes
                        client.receiveSurfacePacket(host, surface, header, packet.payload)
                        if (client.state.value.surfaceFrameBytes !== previous) {
                            lastImage = System.nanoTime()
                            video.imageReceived()
                        }
                    }
                }
            }
        } finally {
            input = null
            packets.close()
            withContext(Dispatchers.Main.immediate + NonCancellable) {
                client.releaseSurfacePeer(this@SurfacePeerViewer)
            }
            track?.removeSink(video)
            video.close()
            videoPc?.dispose()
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
