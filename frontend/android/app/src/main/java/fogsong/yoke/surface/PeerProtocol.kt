package fogsong.yoke.surface

import fogsong.yoke.core.FailedOperation
import fogsong.yoke.core.FailureCode
import fogsong.yoke.core.InvalidRequest
import fogsong.yoke.kernel.DeviceKernel
import fogsong.yoke.kernel.PeerStream
import fogsong.yoke.core.decodeUtf8
import fogsong.yoke.core.json
import fogsong.yoke.core.requiredString
import fogsong.yoke.core.string

import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.min
import kotlin.math.roundToInt
import org.json.JSONArray
import org.json.JSONObject

internal const val PEER_CONTROL_LABEL = "peer-pool-v1"
internal val PEER_FRAME_SIZE = DeviceKernel.frameSize()
internal val PEER_BLOCK_SIZE = DeviceKernel.blockSize()
internal val PEER_TRANSFER_WINDOW = DeviceKernel.maxWindow()
internal val PEER_ECHO = DeviceKernel.PEER_ECHO_WIRE.toUInt().toLong()
internal val PEER_NOTIFY_OFFSET = DeviceKernel.PEER_NOTIFY_WIRE.toUInt().toLong()
internal const val PEER_DIRECT_ICE_TIMEOUT_MS = 1_500L
internal const val PEER_DIRECT_SETTLE_MS = 200L
internal const val PEER_RELAY_ICE_TIMEOUT_MS = 4_000L
internal const val PEER_RELAY_SETTLE_MS = 150L
internal val PEER_CHANNEL_READY_TIMEOUT_MS = DeviceKernel.PEER_OPEN_MS.toLong()
internal const val PEER_ARRIVING_TIMEOUT_MS = 10_000L
internal const val PEER_DISCONNECT_GRACE_MS = 2_000L
internal const val PEER_SETUP_TIMEOUT_MS = 18_000L
internal const val PEER_MAX_LINKS = 128
internal const val PEER_MAX_LINKS_PER_OWNER = 12
internal const val PEER_MAX_CHANNELS = 64
internal const val PEER_MAX_ARRIVING = 64
internal const val PEER_MAX_USED_CHANNELS = 16_384

private val PEER_UUID_REGEX = Regex("^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$", RegexOption.IGNORE_CASE)
private val PEER_TAG_REGEX = Regex("^[a-f0-9]{64}$")
private val PEER_SERVER_URL_REGEX = Regex("^(stun|turn|turns):")
private val PEER_CANDIDATE_REGEX = Regex("^a=candidate:", RegexOption.MULTILINE)
private val PEER_SRFLX_REGEX = Regex("^a=candidate:.* typ srflx\\b", RegexOption.MULTILINE)
private val PEER_RELAY_REGEX = Regex("^a=candidate:.* typ relay\\b", RegexOption.MULTILINE)
private val PEER_SURFACE_ID_REGEX = Regex("^\\S{1,256}$")

internal enum class PeerRoute(val wire: String) {
    DIRECT("direct"),
    RELAY("relay");

    companion object {
        fun parse(value: String): PeerRoute =
            entries.firstOrNull { it.wire == value } ?: throw IllegalArgumentException("Invalid peer route")
    }
}

internal enum class PeerMediaMode(val wire: String) {
    VIDEO("video"),
    AV("av");

    companion object {
        fun parseOptional(value: String?): PeerMediaMode? {
            if (value == null) return null
            return entries.firstOrNull { it.wire == value }
                ?: throw IllegalArgumentException("Invalid peer media mode")
        }
    }
}

internal data class PeerVideoProfile(
    val route: PeerRoute,
    val maxShortSide: Int,
    val maxLongSide: Int,
    val maxFps: Int,
    val minBitrateBps: Int,
    val maxBitrateBps: Int,
) {
    fun scaledSize(sourceWidth: Int, sourceHeight: Int): Pair<Int, Int> {
        val w = sourceWidth.coerceAtLeast(2)
        val h = sourceHeight.coerceAtLeast(2)
        val shortSide = min(w, h).toDouble()
        val longSide = maxOf(w, h).toDouble()
        val scale = minOf(1.0, maxShortSide / shortSide, maxLongSide / longSide)
        val outW = ((w * scale).roundToInt() and 1.inv()).coerceAtLeast(2)
        val outH = ((h * scale).roundToInt() and 1.inv()).coerceAtLeast(2)
        return outW to outH
    }

    companion object {
        val DIRECT = PeerVideoProfile(
            route = PeerRoute.DIRECT,
            maxShortSide = 1080,
            maxLongSide = 1920,
            maxFps = 60,
            minBitrateBps = 1_500_000,
            maxBitrateBps = 10_000_000,
        )
        val RELAY = PeerVideoProfile(
            route = PeerRoute.RELAY,
            maxShortSide = 720,
            maxLongSide = 1280,
            maxFps = 45,
            minBitrateBps = 500_000,
            maxBitrateBps = 4_000_000,
        )

        fun forRoute(route: PeerRoute): PeerVideoProfile = when (route) {
            PeerRoute.DIRECT -> DIRECT
            PeerRoute.RELAY -> RELAY
        }
    }
}

internal data class PeerIceServer(
    val urls: List<String>,
    val username: String? = null,
    val credential: String? = null,
) {
    companion object {
        fun parseList(array: JSONArray?): List<PeerIceServer> {
            if (array == null) return emptyList()
            require(array.length() <= 8) { "Too many ICE servers" }
            return buildList {
                for (i in 0 until array.length()) {
                    val obj = array.optJSONObject(i) ?: throw IllegalArgumentException("Invalid ICE server")
                    val keys = obj.keys()
                    while (keys.hasNext()) {
                        val key = keys.next()
                        require(key in setOf("urls", "username", "credential")) { "Unexpected ICE server field" }
                    }
                    val urlsArray = obj.optJSONArray("urls") ?: throw IllegalArgumentException("Missing ICE server urls")
                    require(urlsArray.length() in 1..16) { "Invalid ICE server urls count" }
                    val urls = buildList {
                        for (j in 0 until urlsArray.length()) {
                            val url = urlsArray.opt(j) as? String
                                ?: throw IllegalArgumentException("Invalid ICE server url")
                            require(url.length <= 512 && PEER_SERVER_URL_REGEX.containsMatchIn(url)) {
                                "Unsupported ICE server url"
                            }
                            add(url)
                        }
                    }
                    val username = if (obj.has("username") && !obj.isNull("username")) {
                        (obj.opt("username") as? String)?.takeIf { it.length <= 1024 }
                            ?: throw IllegalArgumentException("Invalid ICE server username")
                    } else null
                    val credential = if (obj.has("credential") && !obj.isNull("credential")) {
                        (obj.opt("credential") as? String)?.takeIf { it.length <= 1024 }
                            ?: throw IllegalArgumentException("Invalid ICE server credential")
                    } else null
                    add(PeerIceServer(urls, username, credential))
                }
            }
        }
    }
}

internal data class PeerOwner(val kind: Kind, val id: String) {
    enum class Kind(val wire: String) { BROWSER("browser"), DEVICE("device") }

    init {
        require(PEER_TAG_REGEX.matches(id)) { "Invalid peer id" }
    }

    fun wire() = json("kind" to kind.wire, "id" to id)

    companion object {
        fun parse(message: JSONObject): PeerOwner {
            val raw = requireNotNull(message.optJSONObject("owner")) { "Missing peer owner" }
            require(raw.length() == 2) { "Invalid peer owner" }
            val kind = Kind.entries.firstOrNull { it.wire == raw.opt("kind") }
                ?: throw IllegalArgumentException("Invalid peer kind")
            return PeerOwner(kind, requireNotNull(raw.opt("id") as? String) { "Invalid peer id" })
        }

        fun browser(message: JSONObject): PeerOwner = parse(message).also {
            require(it.kind == Kind.BROWSER) { "Invalid surface peer owner" }
        }
    }
}

internal data class PeerBinding(
    val owner: PeerOwner,
    val link: String,
    val channel: String,
) {
    companion object {
        fun parseList(array: JSONArray?): List<PeerBinding> {
            if (array == null) return emptyList()
            require(array.length() <= 128) { "Too many surface peer bindings" }
            return buildList {
                for (i in 0 until array.length()) {
                    val obj = array.optJSONObject(i) ?: throw IllegalArgumentException("Invalid peer binding")
                    val owner = PeerOwner.browser(obj)
                    val link = obj.requiredString("link", 64)
                    val channel = obj.requiredString("channel", 64)
                    require(PEER_UUID_REGEX.matches(link) && PEER_UUID_REGEX.matches(channel)) {
                        "Invalid peer binding id"
                    }
                    add(PeerBinding(owner, link.lowercase(), channel.lowercase()))
                }
            }
        }
    }
}

internal sealed interface PeerPoolCommand {
    val link: String

    data class Offer(
        override val link: String,
        val route: PeerRoute,
        val servers: List<PeerIceServer>,
        val media: PeerMediaMode? = null,
        val surfaceId: String? = null,
    ) : PeerPoolCommand

    data class Answer(
        override val link: String,
        val route: PeerRoute,
        val sdp: String,
        val servers: List<PeerIceServer>,
    ) : PeerPoolCommand

    data class Accept(
        override val link: String,
        val sdp: String,
    ) : PeerPoolCommand

    data class Drop(
        override val link: String,
    ) : PeerPoolCommand

    companion object {
        fun parse(json: JSONObject): PeerPoolCommand {
            val op = json.requiredString("op", 16)
            val link = json.requiredString("link", 64).also {
                require(PEER_UUID_REGEX.matches(it)) { "Invalid peer link id" }
            }.lowercase()
            return when (op) {
                "offer" -> {
                    val route = PeerRoute.parse(json.requiredString("route", 16))
                    val servers = PeerIceServer.parseList(json.optJSONArray("servers"))
                    val media = PeerMediaMode.parseOptional(json.string("media"))
                    val surfaceId = json.string("surfaceId")?.also {
                        require(PEER_SURFACE_ID_REGEX.matches(it)) { "Invalid surfaceId" }
                    }
                    Offer(link, route, servers, media, surfaceId)
                }
                "answer" -> {
                    val route = PeerRoute.parse(json.requiredString("route", 16))
                    val sdp = json.requiredString("sdp", 32_768)
                    require(sdp.startsWith("v=0") && sdp.contains("a=fingerprint:sha-256 ")) { "Invalid SDP" }
                    val servers = PeerIceServer.parseList(json.optJSONArray("servers"))
                    Answer(link, route, sdp, servers)
                }
                "accept" -> {
                    val sdp = json.requiredString("sdp", 32_768)
                    require(sdp.startsWith("v=0") && sdp.contains("a=fingerprint:sha-256 ")) { "Invalid SDP" }
                    Accept(link, sdp)
                }
                "drop" -> Drop(link)
                else -> throw IllegalArgumentException("Unsupported peer pool command: $op")
            }
        }
    }
}

internal data class PeerBlock(val offset: Long, val data: ByteArray, val tag: String? = null) {
    override fun equals(other: Any?): Boolean =
        other is PeerBlock && offset == other.offset && tag == other.tag && data.contentEquals(other.data)

    override fun hashCode(): Int =
        31 * (31 * offset.hashCode() + data.contentHashCode()) + (tag?.hashCode() ?: 0)
}

internal data class DecodedPeerPacket(val header: String, val payload: ByteArray?) {
    override fun equals(other: Any?): Boolean =
        other is DecodedPeerPacket && header == other.header &&
            (payload === other.payload || (payload != null && other.payload != null && payload.contentEquals(other.payload)))

    override fun hashCode(): Int = 31 * header.hashCode() + (payload?.contentHashCode() ?: 0)
}

/**
 * Byte-for-byte compatible with wire/src/transport/peer-packet.ts.
 */
internal object PeerPacketCodec {
    fun encode(header: JSONObject, payload: ByteArray? = null): ByteArray? {
        val jsonBytes = header.toString().toByteArray(Charsets.UTF_8)
        val total = 4 + jsonBytes.size + (payload?.size ?: 0)
        if (total > PEER_BLOCK_SIZE) return null
        val packet = ByteArray(total)
        val buf = ByteBuffer.wrap(packet).order(ByteOrder.BIG_ENDIAN)
        buf.putInt(jsonBytes.size)
        buf.put(jsonBytes)
        if (payload != null && payload.isNotEmpty()) buf.put(payload)
        return packet
    }

    fun encode(headerJson: String, payload: ByteArray? = null): ByteArray? {
        val jsonBytes = headerJson.toByteArray(Charsets.UTF_8)
        val total = 4 + jsonBytes.size + (payload?.size ?: 0)
        if (total > PEER_BLOCK_SIZE) return null
        val packet = ByteArray(total)
        val buf = ByteBuffer.wrap(packet).order(ByteOrder.BIG_ENDIAN)
        buf.putInt(jsonBytes.size)
        buf.put(jsonBytes)
        if (payload != null && payload.isNotEmpty()) buf.put(payload)
        return packet
    }

    fun decode(offset: Long, data: ByteArray): DecodedPeerPacket {
        require((offset == 0L || offset == PEER_NOTIFY_OFFSET) && data.size >= 5) {
            "Invalid peer packet envelope"
        }
        val jsonLen = ByteBuffer.wrap(data, 0, 4).order(ByteOrder.BIG_ENDIAN).int.toLong() and 0xFFFF_FFFFL
        val boundaryLong = 4L + jsonLen
        require(boundaryLong > 4L && boundaryLong <= data.size.toLong()) { "Invalid peer packet boundary" }
        val boundary = boundaryLong.toInt()
        val header = data.copyOfRange(4, boundary).decodeUtf8()
        val payload = if (boundary < data.size) data.copyOfRange(boundary, data.size) else null
        return DecodedPeerPacket(header, payload)
    }
}

internal interface PeerCancellable {
    fun cancel()
}

internal interface PeerScheduler {
    fun schedule(delayMs: Long, action: () -> Unit): PeerCancellable
}

internal class ExecutorPeerScheduler(
    private val executor: ScheduledExecutorService = Executors.newSingleThreadScheduledExecutor { r ->
        Thread(r, "yoke-peer-timer").apply { isDaemon = true }
    },
) : PeerScheduler, AutoCloseable {
    override fun schedule(delayMs: Long, action: () -> Unit): PeerCancellable {
        val future: ScheduledFuture<*> = executor.schedule(action, delayMs.coerceAtLeast(0L), TimeUnit.MILLISECONDS)
        return object : PeerCancellable {
            override fun cancel() {
                future.cancel(false)
            }
        }
    }

    override fun close() {
        executor.shutdownNow()
    }
}

internal interface PeerDataChannel {
    enum class State { CONNECTING, OPEN, CLOSING, CLOSED }

    interface Listener {
        fun onStateChange()
        fun onMessage(data: ByteArray, isBinary: Boolean)
        fun onBufferedAmountChange(previousAmount: Long) {}
    }

    val label: String
    val state: State
    val bufferedAmount: Long
    fun send(data: ByteArray): Boolean
    fun close()
    fun setListener(listener: Listener?)
}

internal interface PeerConnectionAdapter {
    enum class IceGatheringState { NEW, GATHERING, COMPLETE }
    enum class IceConnectionState { NEW, CHECKING, CONNECTED, COMPLETED, FAILED, DISCONNECTED, CLOSED }

    interface Listener {
        fun onIceCandidate()
        fun onIceGatheringChange(state: IceGatheringState)
        fun onIceConnectionChange(state: IceConnectionState)
        fun onDataChannel(channel: PeerDataChannel)
    }

    val localSdp: String?
    val iceGatheringState: IceGatheringState
    val iceConnectionState: IceConnectionState
    val hasVideoTrack: Boolean
    val hasAudioTrack: Boolean

    fun setListener(listener: Listener?)
    fun createDataChannel(label: String, negotiated: Boolean, id: Int, ordered: Boolean): PeerDataChannel
    fun createOffer(): CompletableFuture<String>
    fun setLocalDescriptionOffer(sdp: String): CompletableFuture<Unit>
    fun setRemoteDescriptionAnswer(sdp: String): CompletableFuture<Unit>
    fun setRemoteDescriptionOffer(sdp: String): CompletableFuture<Unit>
    fun createAnswer(): CompletableFuture<String>
    fun setLocalDescriptionAnswer(sdp: String): CompletableFuture<Unit>
    fun applyVideoProfile(profile: PeerVideoProfile)
    fun setMediaActive(enabled: Boolean) {}
    fun close()
}

internal interface PeerConnectionFactoryAdapter : AutoCloseable {
    fun createConnection(
        route: PeerRoute,
        servers: List<PeerIceServer>,
        media: PeerMediaMode?,
        surfaceId: String?,
        audioEnabled: Boolean,
    ): PeerConnectionAdapter

    fun updateVideoProfile(profile: PeerVideoProfile) {}
    fun isAudioStreamingAvailable(): Boolean = false
}

/** WebRTC buffers, callbacks and timers for the shared Rust peer stream. */
internal class PeerBlockChannel(
    private val dc: PeerDataChannel,
    private val scheduler: PeerScheduler,
    private val ended: () -> Unit,
    private val onBlock: ((PeerBlock) -> CompletableFuture<PeerBlock>)? = null,
    private val onNotify: ((PeerBlock) -> Unit)? = null,
    ignoreEmptyZeroAck: Boolean = true,
) {
    private val closed = AtomicBoolean(false)
    private val sendLock = Any()
    private val stream = PeerStream()
    private var openWaiter: CompletableFuture<Unit>? = null
    private var openTimeout: PeerCancellable? = null
    private var partial: PeerBlock? = null
    private var pendingExchange: PendingExchange? = null
    private val requests = ArrayDeque<PeerBlock>()

    private data class PendingExchange(
        val future: CompletableFuture<List<PeerBlock>>,
        var timeout: PeerCancellable? = null,
        val replies: MutableList<PeerBlock> = mutableListOf(),
    )

    val available: Boolean
        get() = !closed.get() && dc.state != PeerDataChannel.State.CLOSED && dc.state != PeerDataChannel.State.CLOSING

    init {
        stream.step(
            DeviceKernel.PEER_CONFIGURE,
            if (onBlock != null) 1L else 0L,
            if (onNotify != null) 1L else 0L,
            if (ignoreEmptyZeroAck) 1L else 0L,
        )
        dc.setListener(object : PeerDataChannel.Listener {
            override fun onStateChange() {
                when (dc.state) {
                    PeerDataChannel.State.OPEN -> {
                        val waiter: CompletableFuture<Unit>?
                        val timeout: PeerCancellable?
                        synchronized(this@PeerBlockChannel) {
                            waiter = openWaiter
                            timeout = openTimeout
                            openWaiter = null
                            openTimeout = null
                        }
                        timeout?.cancel()
                        waiter?.complete(Unit)
                    }
                    PeerDataChannel.State.CLOSED -> close()
                    else -> Unit
                }
            }

            override fun onMessage(data: ByteArray, isBinary: Boolean) {
                if (!isBinary) {
                    close()
                    return
                }
                try {
                    receiveFrame(data)
                } catch (_: Exception) {
                    close()
                }
            }
        })
    }

    fun ready(): CompletableFuture<Unit> {
        if (!available) return failedFuture(IllegalStateException("Peer link lost"))
        if (dc.state == PeerDataChannel.State.OPEN) return CompletableFuture.completedFuture(Unit)
        val future = CompletableFuture<Unit>()
        synchronized(this) {
            if (!available) return failedFuture(IllegalStateException("Peer link lost"))
            if (dc.state == PeerDataChannel.State.OPEN) return CompletableFuture.completedFuture(Unit)
            if (openWaiter != null) return openWaiter!!
            openWaiter = future
            openTimeout = scheduler.schedule(PEER_CHANNEL_READY_TIMEOUT_MS) {
                if (!future.isDone) close()
            }
        }
        return future
    }

    private fun tagKind(tag: String?): Long = when {
        tag == null -> 0L
        PEER_TAG_REGEX.matches(tag) -> 1L
        else -> -1L
    }

    fun sendBlock(block: PeerBlock): Boolean = send(DeviceKernel.PEER_SEND, block) >= 0

    private fun send(operation: Int, block: PeerBlock): Int = synchronized(sendLock) {
        if (closed.get() || dc.state != PeerDataChannel.State.OPEN) return DeviceKernel.PEER_LOST
        val headerSize = stream.step(
            operation, block.offset, block.data.size.toLong(), tagKind(block.tag), dc.bufferedAmount,
        )
        if (headerSize < 0) return headerSize
        val header = ByteBuffer.allocate(headerSize).order(ByteOrder.BIG_ENDIAN)
            .putInt(block.offset.toInt()).putInt(block.data.size)
        if (block.tag != null) header.put(block.tag.toByteArray(Charsets.US_ASCII))
        var frame = header.array()
        while (stream.cursor < stream.outgoing) {
            if (!dc.send(frame)) {
                close()
                return DeviceKernel.PEER_LOST
            }
            val start = stream.cursor.toInt()
            val end = stream.step(DeviceKernel.PEER_FRAME)
            if (end < 0) return end
            frame = if (start == 0 && end == block.data.size) block.data else block.data.copyOfRange(start, end)
        }
        val next = synchronized(stream) {
            val action = stream.step(DeviceKernel.PEER_SENT)
            if (operation == DeviceKernel.PEER_RESPONSE && action >= 0) requests.removeFirst()
            action
        }
        if (next >= 0 && !dc.send(frame)) {
            close()
            return DeviceKernel.PEER_LOST
        }
        next
    }

    fun sendPacket(header: JSONObject, payload: ByteArray? = null): Boolean {
        val packet = PeerPacketCodec.encode(header, payload) ?: return false
        return sendBlock(PeerBlock(0L, packet))
    }

    fun exchange(offset: Long, data: ByteArray = ByteArray(0)): CompletableFuture<PeerBlock> =
        exchangeWindow(listOf(PeerBlock(offset, data))).thenApply { it.single() }

    private fun whenWritable(elapsed: Long = 0L, send: () -> Unit) {
        if (closed.get()) return
        when (stream.step(DeviceKernel.PEER_POLL, dc.bufferedAmount, elapsed)) {
            DeviceKernel.PEER_OK -> send()
            DeviceKernel.PEER_WAIT -> scheduler.schedule(8L) { whenWritable(elapsed + 8L, send) }
            else -> close()
        }
    }

    private fun resetTimeout(pending: PendingExchange) {
        pending.timeout?.cancel()
        val seen = stream.replies
        pending.timeout = scheduler.schedule(DeviceKernel.PEER_IDLE_MS.toLong()) {
            val stalled = synchronized(stream) {
                pendingExchange === pending && stream.replies == seen
            }
            if (stalled) close()
        }
    }

    fun exchangeWindow(blocks: List<PeerBlock>): CompletableFuture<List<PeerBlock>> {
        if (!available) return failedFuture(IllegalStateException("Peer link lost"))
        val pending = PendingExchange(CompletableFuture())
        synchronized(stream) {
            val action = stream.step(DeviceKernel.PEER_EXCHANGE, blocks.size.toLong())
            require(action != DeviceKernel.PEER_INVALID) { "Invalid transfer window" }
            if (action == DeviceKernel.PEER_BUSY) return failedFuture(IllegalStateException("Peer busy"))
            if (action != DeviceKernel.PEER_OK || closed.get()) return failedFuture(IllegalStateException("Peer link lost"))
            pendingExchange = pending
        }
        return ready().thenCompose {
            synchronized(stream) {
                if (pendingExchange !== pending) return@thenCompose pending.future
                resetTimeout(pending)
            }
            fun sendNext() {
                val block = synchronized(stream) {
                    if (pendingExchange !== pending) return
                    blocks[stream.sent.toInt()]
                }
                when (send(DeviceKernel.PEER_REQUEST, block)) {
                    DeviceKernel.PEER_NEXT -> whenWritable { sendNext() }
                    DeviceKernel.PEER_OK -> Unit
                    else -> close()
                }
            }
            sendNext()
            pending.future
        }
    }

    private fun receiveFrame(frame: ByteArray) {
        val action: Int
        val message: PeerBlock
        var completed: PendingExchange? = null
        synchronized(stream) {
            val current = partial
            if (current == null) {
                val buf = ByteBuffer.wrap(frame).order(ByteOrder.BIG_ENDIAN)
                val offset = buf.int.toUInt().toLong()
                val size = buf.int.toUInt().toLong()
                val tag = if (frame.size == 72) String(frame, 8, 64, Charsets.US_ASCII) else null
                action = stream.step(DeviceKernel.PEER_HEADER, offset, size, frame.size.toLong(), tagKind(tag))
                check(action >= 0) { "Invalid peer header" }
                message = PeerBlock(offset, ByteArray(size.toInt()), tag)
            } else {
                val start = stream.received.toInt()
                action = stream.step(DeviceKernel.PEER_BODY, frame.size.toLong())
                check(action >= 0) { "Invalid peer fragment" }
                frame.copyInto(current.data, start)
                message = current
            }
            partial = if (action == DeviceKernel.PEER_PARTIAL) message else null
            when (action) {
                DeviceKernel.PEER_REPLY, DeviceKernel.PEER_COMPLETE -> {
                    val pending = checkNotNull(pendingExchange)
                    pending.replies.add(message)
                    if (action == DeviceKernel.PEER_REPLY) return resetTimeout(pending)
                    pendingExchange = null
                    completed = pending
                }
                DeviceKernel.PEER_RESPOND, DeviceKernel.PEER_REFLECT, DeviceKernel.PEER_QUEUE ->
                    requests.addLast(message)
                else -> Unit
            }
        }
        // Do not call application code while holding the stream lock.
        when (action) {
            DeviceKernel.PEER_NOTIFY -> checkNotNull(onNotify)(message)
            DeviceKernel.PEER_COMPLETE -> {
                val pending = checkNotNull(completed)
                pending.timeout?.cancel()
                pending.future.complete(pending.replies)
            }
            DeviceKernel.PEER_RESPOND, DeviceKernel.PEER_REFLECT -> respondNext(action)
        }
    }

    private fun respondNext(action: Int) {
        val current = synchronized(stream) { requests.firstOrNull() } ?: return
        val response = runCatching {
            if (action == DeviceKernel.PEER_REFLECT) CompletableFuture.completedFuture(current)
            else checkNotNull(onBlock)(current)
        }.getOrElse {
            close()
            return
        }
        response.whenComplete { reply, error ->
            if (error != null || reply == null) {
                close()
            } else whenWritable {
                val next = send(DeviceKernel.PEER_RESPONSE, reply)
                if (next < 0) close()
                else if (next != DeviceKernel.PEER_OK) respondNext(next)
            }
        }
    }

    fun close() {
        if (!closed.compareAndSet(false, true)) return
        val waiter: CompletableFuture<Unit>?
        val timeout: PeerCancellable?
        synchronized(this) {
            waiter = openWaiter
            timeout = openTimeout
            openWaiter = null
            openTimeout = null
        }
        timeout?.cancel()
        waiter?.completeExceptionally(IllegalStateException("Peer link lost"))
        val pending: PendingExchange?
        synchronized(stream) {
            stream.step(DeviceKernel.PEER_CLOSE)
            pending = pendingExchange
            pendingExchange = null
            requests.clear()
            partial = null
        }
        pending?.timeout?.cancel()
        pending?.future?.completeExceptionally(IllegalStateException("Peer link lost"))
        dc.setListener(null)
        runCatching { dc.close() }
        ended()
    }
}

internal class ChannelAlreadyUsed : FailedOperation(FailureCode.CHANNEL_USED)

internal class PeerMultiplexLink(
    private val pc: PeerConnectionAdapter,
    val id: String,
    val owner: PeerOwner,
    val route: PeerRoute,
    val media: PeerMediaMode?,
    val surfaceId: String?,
    private val scheduler: PeerScheduler,
    private val ended: () -> Unit,
) {
    private val closed = AtomicBoolean(false)
    private val control: PeerBlockChannel
    private val channels = ConcurrentHashMap<String, PeerBlockChannel>()
    private val bindings = ConcurrentHashMap<String, (PeerDataChannel) -> Unit>()
    private val pendingBlockWaiters = ConcurrentHashMap<String, PendingBlockWaiter>()
    private val arriving = ConcurrentHashMap<String, Arriving>()
    private val used = ConcurrentHashMap.newKeySet<String>()
    private var gatheringDone: (() -> Unit)? = null
    private var disconnectTimer: PeerCancellable? = null
    private var setupTimer: PeerCancellable? = null
    private var openingFuture: CompletableFuture<Unit>? = null

    private data class Arriving(val channel: PeerDataChannel, val timer: PeerCancellable)
    private data class PendingBlockWaiter(val future: CompletableFuture<PeerBlockChannel>, val timer: PeerCancellable)

    val available: Boolean
        get() = !closed.get() && control.available

    val hasMedia: Boolean
        get() = media != null && pc.hasVideoTrack

    val hasAudio: Boolean
        get() = media == PeerMediaMode.AV && pc.hasAudioTrack

    fun setMediaActive(enabled: Boolean) {
        if (!closed.get() && media != null) pc.setMediaActive(enabled)
    }

    init {
        if (route == PeerRoute.RELAY) {
            // Validated before construction in AndroidPeerPool as well.
        }
        control = PeerBlockChannel(
            dc = pc.createDataChannel(PEER_CONTROL_LABEL, negotiated = true, id = 0, ordered = true),
            scheduler = scheduler,
            ended = ::close,
            onBlock = { block -> CompletableFuture.completedFuture(block) },
        )
        pc.setListener(object : PeerConnectionAdapter.Listener {
            override fun onIceCandidate() {
                gatheringDone?.invoke()
            }

            override fun onIceGatheringChange(state: PeerConnectionAdapter.IceGatheringState) {
                if (state == PeerConnectionAdapter.IceGatheringState.COMPLETE) {
                    gatheringDone?.invoke()
                }
            }

            override fun onIceConnectionChange(state: PeerConnectionAdapter.IceConnectionState) {
                clearDisconnectTimer()
                when (state) {
                    PeerConnectionAdapter.IceConnectionState.FAILED,
                    PeerConnectionAdapter.IceConnectionState.CLOSED -> close()
                    PeerConnectionAdapter.IceConnectionState.DISCONNECTED -> {
                        disconnectTimer = scheduler.schedule(PEER_DISCONNECT_GRACE_MS) { close() }
                    }
                    else -> Unit
                }
            }

            override fun onDataChannel(channel: PeerDataChannel) {
                receiveChannel(channel)
            }
        })
        setupTimer = scheduler.schedule(PEER_SETUP_TIMEOUT_MS) { close() }
    }

    private fun clearDisconnectTimer() {
        val timer = synchronized(this) {
            disconnectTimer.also { disconnectTimer = null }
        }
        timer?.cancel()
    }

    private fun clearSetupTimer() {
        val timer = synchronized(this) {
            setupTimer.also { setupTimer = null }
        }
        timer?.cancel()
    }

    fun applyVideoProfile(profile: PeerVideoProfile) {
        if (!closed.get() && media != null) {
            pc.applyVideoProfile(profile)
        }
    }

    fun createOfferAndGather(): CompletableFuture<String> {
        if (closed.get()) return failedFuture(IllegalStateException("Peer link lost"))
        return pc.createOffer()
            .thenCompose { offerSdp ->
                if (closed.get()) failedFuture(IllegalStateException("Peer link lost"))
                else pc.setLocalDescriptionOffer(offerSdp)
            }
            .thenCompose { waitForIceGathering() }
            .thenApply {
                val sdp = pc.localSdp
                if (closed.get() || sdp.isNullOrBlank() || !PEER_CANDIDATE_REGEX.containsMatchIn(sdp)) {
                    throw IllegalStateException("Peer ICE gathering failed")
                }
                if (route == PeerRoute.RELAY && !PEER_RELAY_REGEX.containsMatchIn(sdp)) {
                    throw IllegalStateException("TURN relay candidate missing")
                }
                sdp
            }
    }

    private fun waitForIceGathering(): CompletableFuture<Unit> {
        if (closed.get()) return failedFuture(IllegalStateException("Peer link lost"))
        if (pc.iceGatheringState == PeerConnectionAdapter.IceGatheringState.COMPLETE) {
            return CompletableFuture.completedFuture(Unit)
        }
        val future = CompletableFuture<Unit>()
        val finished = AtomicBoolean(false)
        var timer: PeerCancellable? = null
        var settle: PeerCancellable? = null
        fun finish() {
            if (!finished.compareAndSet(false, true)) return
            timer?.cancel()
            settle?.cancel()
            synchronized(this) { gatheringDone = null }
            future.complete(Unit)
        }
        fun check() {
            if (closed.get() || pc.iceGatheringState == PeerConnectionAdapter.IceGatheringState.COMPLETE) {
                finish()
                return
            }
            val sdp = pc.localSdp.orEmpty()
            val candidatePattern = if (route == PeerRoute.RELAY) PEER_RELAY_REGEX else PEER_SRFLX_REGEX
            if (settle == null && candidatePattern.containsMatchIn(sdp)) {
                val settleMs = if (route == PeerRoute.RELAY) PEER_RELAY_SETTLE_MS else PEER_DIRECT_SETTLE_MS
                settle = scheduler.schedule(settleMs) { finish() }
            }
        }
        val timeoutMs = if (route == PeerRoute.RELAY) PEER_RELAY_ICE_TIMEOUT_MS else PEER_DIRECT_ICE_TIMEOUT_MS
        timer = scheduler.schedule(timeoutMs) { finish() }
        synchronized(this) { gatheringDone = { check() } }
        check()
        return future
    }

    fun createAnswerAndGather(offerSdp: String): CompletableFuture<String> {
        if (closed.get()) return failedFuture(IllegalStateException("Peer link lost"))
        return pc.setRemoteDescriptionOffer(offerSdp)
            .thenCompose {
                if (closed.get()) failedFuture(IllegalStateException("Peer link lost"))
                else pc.createAnswer()
            }
            .thenCompose { answerSdp ->
                if (closed.get()) failedFuture(IllegalStateException("Peer link lost"))
                else pc.setLocalDescriptionAnswer(answerSdp)
            }
            .thenCompose { waitForIceGathering() }
            .thenApply {
                val sdp = pc.localSdp
                if (closed.get() || sdp.isNullOrBlank() || !PEER_CANDIDATE_REGEX.containsMatchIn(sdp)) {
                    throw IllegalStateException("Peer ICE gathering failed")
                }
                if (route == PeerRoute.RELAY && !PEER_RELAY_REGEX.containsMatchIn(sdp)) {
                    throw IllegalStateException("TURN relay candidate missing")
                }
                sdp
            }
    }

    fun markConnected() {
        clearSetupTimer()
    }

    fun accept(answerSdp: String): CompletableFuture<Unit> {
        if (closed.get()) return failedFuture(IllegalStateException("Peer link lost"))
        return pc.setRemoteDescriptionAnswer(answerSdp)
            .thenCompose { ready() }
            .thenApply { clearSetupTimer() }
    }

    fun ready(): CompletableFuture<Unit> {
        synchronized(this) {
            return openingFuture ?: control.ready().also { openingFuture = it }
        }
    }

    private fun receiveChannel(channel: PeerDataChannel) {
        val label = channel.label.lowercase()
        val attach = bindings.remove(label)
        if (attach != null) {
            attach(channel)
            return
        }
        if (!available || used.contains(label) || arriving.containsKey(label) ||
            arriving.size >= PEER_MAX_ARRIVING || !PEER_UUID_REGEX.matches(label)
        ) {
            runCatching { channel.close() }
            return
        }
        val timer = scheduler.schedule(PEER_ARRIVING_TIMEOUT_MS) {
            arriving.remove(label)?.let {
                it.channel.setListener(null)
                runCatching { it.channel.close() }
            }
        }
        channel.setListener(object : PeerDataChannel.Listener {
            override fun onStateChange() {
                if (channel.state == PeerDataChannel.State.CLOSED) {
                    arriving.remove(label)?.timer?.cancel()
                }
            }

            override fun onMessage(data: ByteArray, isBinary: Boolean) {
                arriving.remove(label)?.timer?.cancel()
                channel.setListener(null)
                runCatching { channel.close() }
            }
        })
        arriving[label] = Arriving(channel, timer)
    }

    fun listen(
        channelId: String,
        onPacket: (DecodedPeerPacket) -> Unit,
        onClosed: () -> Unit = {},
    ): PeerBlockChannel? {
        val label = channelId.lowercase()
        if (!available || !PEER_UUID_REGEX.matches(label)) return null
        channels[label]?.let { return it }
        if (!used.add(label) || channels.size >= PEER_MAX_CHANNELS || used.size >= PEER_MAX_USED_CHANNELS) {
            return null
        }
        fun attach(dc: PeerDataChannel): PeerBlockChannel {
            val block = PeerBlockChannel(
                dc = dc,
                scheduler = scheduler,
                ended = {
                    channels.remove(label)
                    bindings.remove(label)
                    onClosed()
                },
                onBlock = { msg ->
                    val decoded = PeerPacketCodec.decode(msg.offset, msg.data)
                    onPacket(decoded)
                    CompletableFuture.completedFuture(PeerBlock(msg.offset, ByteArray(0)))
                },
                onNotify = { msg ->
                    val decoded = PeerPacketCodec.decode(msg.offset, msg.data)
                    onPacket(decoded)
                },
            )
            channels[label] = block
            return block
        }
        val pending = arriving.remove(label)
        if (pending != null) {
            pending.timer.cancel()
            pending.channel.setListener(null)
            return attach(pending.channel)
        }
        bindings[label] = { dc ->
            if (!closed.get()) attach(dc) else runCatching { dc.close() }
        }
        return null
    }

    fun openBlocks(
        channelId: String,
        onClosed: () -> Unit = {},
    ): PeerBlockChannel {
        val label = channelId.lowercase()
        check(available) { "Peer link lost" }
        require(PEER_UUID_REGEX.matches(label)) { "Invalid channel id" }
        if (!used.add(label)) throw ChannelAlreadyUsed()
        check(channels.size < PEER_MAX_CHANNELS && used.size <= PEER_MAX_USED_CHANNELS) {
            "Too many peer channels"
        }
        val dc = pc.createDataChannel(label, negotiated = false, id = -1, ordered = true)
        val block = PeerBlockChannel(
            dc = dc,
            scheduler = scheduler,
            ended = {
                channels.remove(label)
                onClosed()
            },
        )
        channels[label] = block
        return block
    }

    fun listenBlocks(
        channelId: String,
        onBlock: (PeerBlock) -> CompletableFuture<PeerBlock>,
        onClosed: () -> Unit = {},
    ): CompletableFuture<PeerBlockChannel> {
        val label = channelId.lowercase()
        if (!available) return failedFuture(IllegalStateException("Peer link lost"))
        if (!PEER_UUID_REGEX.matches(label)) return failedFuture(IllegalArgumentException("Invalid channel id"))
        if (!used.add(label)) return failedFuture(ChannelAlreadyUsed())
        if (channels.size >= PEER_MAX_CHANNELS || used.size >= PEER_MAX_USED_CHANNELS) {
            return failedFuture(IllegalStateException("Too many peer channels"))
        }
        fun attach(dc: PeerDataChannel): PeerBlockChannel {
            val block = PeerBlockChannel(
                dc = dc,
                scheduler = scheduler,
                ended = {
                    channels.remove(label)
                    bindings.remove(label)
                    onClosed()
                },
                onBlock = onBlock,
                ignoreEmptyZeroAck = false,
            )
            channels[label] = block
            return block
        }
        val pending = arriving.remove(label)
        if (pending != null) {
            pending.timer.cancel()
            pending.channel.setListener(null)
            val block = attach(pending.channel)
            return block.ready().thenApply { block }
        }
        val future = CompletableFuture<PeerBlockChannel>()
        val timer = scheduler.schedule(PEER_CHANNEL_READY_TIMEOUT_MS) {
            bindings.remove(label)
            pendingBlockWaiters.remove(label)?.let { waiter ->
                if (!waiter.future.isDone) {
                    waiter.future.completeExceptionally(IllegalStateException("WebRTC channel lost"))
                }
            }
        }
        pendingBlockWaiters[label] = PendingBlockWaiter(future, timer)
        bindings[label] = { dc ->
            pendingBlockWaiters.remove(label)?.timer?.cancel()
            if (closed.get() || future.isDone) {
                runCatching { dc.close() }
            } else {
                val block = attach(dc)
                block.ready().whenComplete { _, err ->
                    if (err != null) {
                        block.close()
                        future.completeExceptionally(err)
                    } else {
                        future.complete(block)
                    }
                }
            }
        }
        return future
    }

    fun getChannel(channelId: String): PeerBlockChannel? = channels[channelId.lowercase()]

    fun unlisten(channelId: String) {
        val label = channelId.lowercase()
        bindings.remove(label)
        pendingBlockWaiters.remove(label)?.let { waiter ->
            waiter.timer.cancel()
            waiter.future.completeExceptionally(IllegalStateException("Peer link lost"))
        }
        channels.remove(label)?.close()
    }

    fun close() {
        if (!closed.compareAndSet(false, true)) return
        clearDisconnectTimer()
        clearSetupTimer()
        gatheringDone?.invoke()
        gatheringDone = null
        bindings.clear()
        val pendingWaiters = pendingBlockWaiters.values.toList()
        pendingBlockWaiters.clear()
        pendingWaiters.forEach { waiter ->
            waiter.timer.cancel()
            waiter.future.completeExceptionally(IllegalStateException("Peer link lost"))
        }
        val activeChannels = channels.values.toList()
        channels.clear()
        activeChannels.forEach { it.close() }
        val pendingArrivals = arriving.values.toList()
        arriving.clear()
        pendingArrivals.forEach {
            it.timer.cancel()
            it.channel.setListener(null)
            runCatching { it.channel.close() }
        }
        control.close()
        pc.setListener(null)
        runCatching { pc.close() }
        ended()
    }
}

internal class AndroidPeerPool(
    private val factory: PeerConnectionFactoryAdapter,
    private val scheduler: PeerScheduler = ExecutorPeerScheduler(),
    private val audioEnabled: () -> Boolean = { false },
    private val onPeerInput: (PeerBinding, JSONObject) -> Unit = { _, _ -> },
    private val onPeersChanged: () -> Unit = {},
) : AutoCloseable {
    private val links = ConcurrentHashMap<String, PeerMultiplexLink>()
    private val activeBindings = ConcurrentHashMap<PeerBinding, Boolean>()

    fun handleCommand(owner: PeerOwner, rawCommand: JSONObject): CompletableFuture<JSONObject> {
        val command = runCatching { PeerPoolCommand.parse(rawCommand) }.getOrElse {
            return failedFuture(it)
        }
        return when (command) {
            is PeerPoolCommand.Drop -> {
                drop(command.link, owner)
                CompletableFuture.completedFuture(json("op" to "ok"))
            }
            is PeerPoolCommand.Accept -> {
                val link = links[command.link]
                if (link == null || link.owner != owner || !link.available) {
                    return CompletableFuture.completedFuture(json("op" to "lost"))
                }
                link.accept(command.sdp)
                    .thenApply { json("op" to "ok") }
                    .exceptionally {
                        link.close()
                        json("op" to "lost")
                    }
            }
            is PeerPoolCommand.Offer -> {
                if (command.route == PeerRoute.RELAY && command.servers.isEmpty()) {
                    return failedFuture(FailedOperation(FailureCode.RELAY_UNAVAILABLE))
                }
                if (links.containsKey(command.link)) {
                    return failedFuture(InvalidRequest(FailureCode.LINK_EXISTS))
                }
                val ownerCount = links.values.count { it.owner == owner }
                if (links.size >= PEER_MAX_LINKS || ownerCount >= PEER_MAX_LINKS_PER_OWNER) {
                    return failedFuture(FailedOperation(FailureCode.CAPACITY))
                }
                val media = command.media
                val wantAudio = media == PeerMediaMode.AV && audioEnabled() && factory.isAudioStreamingAvailable()
                val effectiveMedia = when {
                    media == null -> null
                    wantAudio -> PeerMediaMode.AV
                    else -> PeerMediaMode.VIDEO
                }
                val pc = runCatching {
                    factory.createConnection(command.route, command.servers, effectiveMedia, command.surfaceId, wantAudio)
                }.getOrElse {
                    return CompletableFuture.completedFuture(json("op" to "lost"))
                }
                val link = PeerMultiplexLink(
                    pc = pc,
                    id = command.link,
                    owner = owner,
                    route = command.route,
                    media = effectiveMedia,
                    surfaceId = command.surfaceId,
                    scheduler = scheduler,
                    ended = {
                        if (links.remove(command.link) != null) {
                            activeBindings.keys.removeIf { it.link == command.link }
                            syncVideoProfile()
                            onPeersChanged()
                        }
                    },
                )
                links[command.link] = link
                syncVideoProfile()
                onPeersChanged()
                link.createOfferAndGather()
                    .thenApply { sdp -> json("op" to "description", "sdp" to sdp) }
                    .exceptionally {
                        link.close()
                        json("op" to "lost")
                    }
            }
            is PeerPoolCommand.Answer -> {
                if (command.route == PeerRoute.RELAY && command.servers.isEmpty()) {
                    return failedFuture(FailedOperation(FailureCode.RELAY_UNAVAILABLE))
                }
                if (links.containsKey(command.link)) {
                    return failedFuture(InvalidRequest(FailureCode.LINK_EXISTS))
                }
                val ownerCount = links.values.count { it.owner == owner }
                if (links.size >= PEER_MAX_LINKS || ownerCount >= PEER_MAX_LINKS_PER_OWNER) {
                    return failedFuture(FailedOperation(FailureCode.CAPACITY))
                }
                val pc = runCatching {
                    factory.createConnection(command.route, command.servers, null, null, false)
                }.getOrElse {
                    return CompletableFuture.completedFuture(json("op" to "lost"))
                }
                val link = PeerMultiplexLink(
                    pc = pc,
                    id = command.link,
                    owner = owner,
                    route = command.route,
                    media = null,
                    surfaceId = null,
                    scheduler = scheduler,
                    ended = {
                        if (links.remove(command.link) != null) {
                            activeBindings.keys.removeIf { it.link == command.link }
                            syncVideoProfile()
                            onPeersChanged()
                        }
                    },
                )
                links[command.link] = link
                onPeersChanged()
                link.createAnswerAndGather(command.sdp)
                    .thenApply { sdp ->
                        link.ready().whenComplete { _, err ->
                            if (err == null) link.markConnected() else link.close()
                        }
                        json("op" to "description", "sdp" to sdp)
                    }
                    .exceptionally {
                        link.close()
                        json("op" to "lost")
                    }
            }
        }
    }

    val peerScheduler: PeerScheduler get() = scheduler

    fun getLink(owner: PeerOwner, linkId: String): PeerMultiplexLink? {
        val link = links[linkId.lowercase()] ?: return null
        return if (link.owner == owner && link.available) link else null
    }

    fun createSinglePeer(route: PeerRoute, servers: List<PeerIceServer>): PeerConnectionAdapter =
        factory.createConnection(route, servers, null, null, false)

    fun drop(linkId: String, owner: PeerOwner) {
        val id = linkId.lowercase()
        val link = links[id] ?: return
        if (link.owner != owner) return
        link.close()
    }

    fun bindSurfacePeers(bindings: List<PeerBinding>) {
        val next = bindings.toSet()
        // Unlisten removed bindings.
        val removed = activeBindings.keys.filter { it !in next }
        for (binding in removed) {
            activeBindings.remove(binding)
            links[binding.link]?.takeIf { it.owner == binding.owner }?.unlisten(binding.channel)
        }
        // Attach new bindings.
        for (binding in next) {
            val link = links[binding.link]?.takeIf { it.owner == binding.owner && it.available } ?: continue
            if (link.surfaceId != null && link.surfaceId != SCREEN_ID) continue
            if (activeBindings.putIfAbsent(binding, true) != null) continue
            link.listen(
                channelId = binding.channel,
                onPacket = { decoded ->
                    if (isPeerBound(binding.owner, binding.link, binding.channel)) {
                        val json = runCatching { JSONObject(decoded.header) }.getOrNull()
                        if (json != null) onPeerInput(binding, json)
                    }
                },
                onClosed = {
                    if (activeBindings.remove(binding) != null) syncMediaBindings()
                },
            )
        }
        syncMediaBindings()
    }

    private fun receivingMedia(link: PeerMultiplexLink) = link.available && link.hasMedia &&
        activeBindings.keys.any { it.owner == link.owner && it.link == link.id }

    private fun syncMediaBindings() {
        for (link in links.values) if (link.hasMedia) link.setMediaActive(receivingMedia(link))
        syncVideoProfile()
        onPeersChanged()
    }

    fun isPeerBound(owner: PeerOwner, linkId: String, channelId: String): Boolean {
        val binding = PeerBinding(owner, linkId.lowercase(), channelId.lowercase())
        if (!activeBindings.containsKey(binding)) return false
        val link = links[binding.link] ?: return false
        return link.owner == owner && link.available
    }

    fun sendPacket(binding: PeerBinding, packet: JSONObject): Boolean {
        if (!activeBindings.containsKey(binding)) return false
        val link = links[binding.link]?.takeIf { it.owner == binding.owner && it.available } ?: return false
        return link.getChannel(binding.channel)?.takeIf { it.available }?.sendPacket(packet) == true
    }

    fun sendOverlay(packet: JSONObject) {
        for (binding in activeBindings.keys.toList()) {
            val link = links[binding.link]?.takeIf { it.owner == binding.owner && it.available } ?: continue
            link.getChannel(binding.channel)?.takeIf { it.available }?.sendPacket(packet)
        }
    }

    fun sendFallbackFrame(header: JSONObject, jpegBytes: ByteArray? = null) {
        for (binding in activeBindings.keys.toList()) {
            val link = links[binding.link]?.takeIf { it.owner == binding.owner && it.available } ?: continue
            if (link.hasMedia) continue
            link.getChannel(binding.channel)?.takeIf { it.available }?.sendPacket(header, jpegBytes)
        }
    }

    fun hasActiveMediaPeers(): Boolean = links.values.any(::receivingMedia)

    fun hasAnyPeers(): Boolean = links.values.any { it.available }

    fun preferredVideoProfile(): PeerVideoProfile? {
        val mediaLinks = links.values.filter(::receivingMedia)
        if (mediaLinks.isEmpty()) return null
        return if (mediaLinks.any { it.route == PeerRoute.RELAY }) PeerVideoProfile.RELAY
        else PeerVideoProfile.DIRECT
    }

    private fun syncVideoProfile() {
        val profile = preferredVideoProfile() ?: return
        factory.updateVideoProfile(profile)
        links.values.forEach { if (receivingMedia(it)) it.applyVideoProfile(profile) }
    }

    fun closeAll() {
        activeBindings.clear()
        val snapshot = links.values.toList()
        links.clear()
        snapshot.forEach { it.close() }
        onPeersChanged()
    }

    override fun close() {
        closeAll()
        if (scheduler is AutoCloseable) scheduler.close()
        factory.close()
    }
}

private fun <T> failedFuture(error: Throwable): CompletableFuture<T> =
    CompletableFuture<T>().apply { completeExceptionally(error) }
