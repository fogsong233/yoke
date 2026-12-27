package fogsong.yoke.runtime

import fogsong.yoke.core.DocumentScope
import fogsong.yoke.core.integer
import fogsong.yoke.core.json
import fogsong.yoke.core.requiredString
import fogsong.yoke.core.string
import fogsong.yoke.surface.AndroidPeerPool
import fogsong.yoke.surface.PEER_BLOCK_SIZE
import fogsong.yoke.surface.PEER_DIRECT_ICE_TIMEOUT_MS
import fogsong.yoke.surface.PEER_DIRECT_SETTLE_MS
import fogsong.yoke.surface.PEER_RELAY_ICE_TIMEOUT_MS
import fogsong.yoke.surface.PEER_RELAY_SETTLE_MS
import fogsong.yoke.surface.PeerBlock
import fogsong.yoke.surface.PeerBlockChannel
import fogsong.yoke.surface.PeerCancellable
import fogsong.yoke.surface.PeerConnectionAdapter
import fogsong.yoke.surface.PeerIceServer
import fogsong.yoke.surface.PeerMultiplexLink
import fogsong.yoke.surface.PeerRoute
import fogsong.yoke.surface.PeerScheduler
import java.io.File
import java.io.IOException
import java.nio.ByteBuffer
import java.nio.channels.FileChannel
import java.nio.file.AtomicMoveNotSupportedException
import java.nio.file.FileAlreadyExistsException
import java.nio.file.Files
import java.nio.file.LinkOption.NOFOLLOW_LINKS
import java.nio.file.Path
import java.nio.file.StandardCopyOption
import java.nio.file.StandardOpenOption
import java.nio.file.attribute.BasicFileAttributes
import java.nio.file.attribute.FileTime
import java.security.MessageDigest
import java.util.Base64
import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CompletionException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutorService
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import org.json.JSONObject

/**
 * Unified Android Node file transfer engine compatible with node/src/transfer.ts,
 * wire/src/protocol/transfer.ts, and wire/src/transport/device-pool.ts.
 *
 * Supports:
 * - "transfer": open / read / create / write / commit / cancel (256 KiB chunks, SHA-256, atomic staging)
 * - "peer_pool": pooled WebRTC Direct + TURN Relay (offer / answer / accept / drop / bind / keep / push)
 * - "rtc": same-device local copy ("local") and single-link transfer-v1 WebRTC (offer / answer / accept / push / close)
 */
internal class AndroidTransfers(
    private val workspaces: AndroidWorkspaces,
    private val peerPool: AndroidPeerPool,
    private val rtcAvailable: () -> Boolean = { true },
    private val scheduler: PeerScheduler = peerPool.peerScheduler,
    private val ioExecutor: ExecutorService = idleThreadPool(4),
) : AutoCloseable {
    private class TransferLinkLost : IllegalStateException("Peer link lost")

    private data class TargetState(
        val dir: String,
        val name: String,
        val folder: File,
        val stagingDir: File,
        val tmpFile: File,
        var createdInboxDir: File?,
    )

    private data class SourceMeta(
        val path: Path,
        val fileKey: Any?,
        val size: Long,
        val mtime: FileTime,
    )

    private class BoundChannel(
        val owner: String,
        val linkId: String,
        val channelId: String,
        val sender: Boolean,
        val link: PeerMultiplexLink,
        val channel: PeerBlockChannel,
        private val scheduler: PeerScheduler,
    ) {
        private val closed = AtomicBoolean(false)
        @Volatile private var leaseTimer: PeerCancellable? = null

        val available: Boolean get() = !closed.get() && channel.available && link.available

        fun renew() {
            if (closed.get() || !channel.available || !link.available) throw TransferLinkLost()
            synchronized(this) {
                if (closed.get()) throw TransferLinkLost()
                leaseTimer?.cancel()
                leaseTimer = scheduler.schedule(CHANNEL_LEASE_MS) { close() }
            }
        }

        fun close() {
            if (!closed.compareAndSet(false, true)) return
            synchronized(this) {
                leaseTimer?.cancel()
                leaseTimer = null
            }
            link.unlisten(channelId)
        }
    }

    private inner class LegacyLink(
        val route: PeerRoute,
        val pc: PeerConnectionAdapter,
        val blockChannel: PeerBlockChannel,
        private val onEnded: () -> Unit,
    ) {
        private val closed = AtomicBoolean(false)
        private var gatheringDone: (() -> Unit)? = null
        private var setupTimer: PeerCancellable? = null

        val available: Boolean get() = !closed.get() && blockChannel.available

        init {
            pc.setListener(object : PeerConnectionAdapter.Listener {
                override fun onIceCandidate() { gatheringDone?.invoke() }
                override fun onIceGatheringChange(state: PeerConnectionAdapter.IceGatheringState) {
                    if (state == PeerConnectionAdapter.IceGatheringState.COMPLETE) gatheringDone?.invoke()
                }
                override fun onIceConnectionChange(state: PeerConnectionAdapter.IceConnectionState) {
                    if (state == PeerConnectionAdapter.IceConnectionState.FAILED ||
                        state == PeerConnectionAdapter.IceConnectionState.CLOSED
                    ) close()
                }
                override fun onDataChannel(channel: fogsong.yoke.surface.PeerDataChannel) {
                    runCatching { channel.close() }
                }
            })
            setupTimer = scheduler.schedule(18_000L) { close() }
        }

        private fun waitIce(): CompletableFuture<Unit> {
            if (closed.get()) return failedFuture(TransferLinkLost())
            if (pc.iceGatheringState == PeerConnectionAdapter.IceGatheringState.COMPLETE) {
                return CompletableFuture.completedFuture(Unit)
            }
            val future = CompletableFuture<Unit>()
            val done = AtomicBoolean(false)
            var timer: PeerCancellable? = null
            var settle: PeerCancellable? = null
            fun finish() {
                if (!done.compareAndSet(false, true)) return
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
                val pat = if (route == PeerRoute.RELAY) RELAY_REGEX else SRFLX_REGEX
                if (settle == null && pat.containsMatchIn(sdp)) {
                    settle = scheduler.schedule(
                        if (route == PeerRoute.RELAY) PEER_RELAY_SETTLE_MS else PEER_DIRECT_SETTLE_MS,
                    ) { finish() }
                }
            }
            timer = scheduler.schedule(
                if (route == PeerRoute.RELAY) PEER_RELAY_ICE_TIMEOUT_MS else PEER_DIRECT_ICE_TIMEOUT_MS,
            ) { finish() }
            synchronized(this) { gatheringDone = { check() } }
            check()
            return future
        }

        private fun validatedSdp(): String {
            val sdp = pc.localSdp
            if (closed.get() || sdp.isNullOrBlank() || !CANDIDATE_REGEX.containsMatchIn(sdp)) {
                throw TransferLinkLost()
            }
            if (route == PeerRoute.RELAY && !RELAY_REGEX.containsMatchIn(sdp)) {
                throw TransferLinkLost()
            }
            return sdp
        }

        fun offer(): CompletableFuture<String> = pc.createOffer()
            .thenCompose { pc.setLocalDescriptionOffer(it) }
            .thenCompose { waitIce() }
            .thenApply { validatedSdp() }

        fun answer(offerSdp: String): CompletableFuture<String> = pc.setRemoteDescriptionOffer(offerSdp)
            .thenCompose { pc.createAnswer() }
            .thenCompose { pc.setLocalDescriptionAnswer(it) }
            .thenCompose { waitIce() }
            .thenApply {
                val sdp = validatedSdp()
                blockChannel.ready().whenComplete { _, err ->
                    if (err == null) clearSetupTimer() else close()
                }
                sdp
            }

        fun accept(answerSdp: String): CompletableFuture<Unit> = pc.setRemoteDescriptionAnswer(answerSdp)
            .thenCompose { blockChannel.ready() }
            .thenApply { clearSetupTimer() }

        private fun clearSetupTimer() {
            synchronized(this) {
                setupTimer?.cancel()
                setupTimer = null
            }
        }

        fun close() {
            if (!closed.compareAndSet(false, true)) return
            clearSetupTimer()
            gatheringDone?.invoke()
            gatheringDone = null
            blockChannel.close()
            pc.setListener(null)
            runCatching { pc.close() }
            onEnded()
        }
    }

    private inner class TransferHandle(
        val id: String,
        val cwdKey: String,
        val root: File,
        val scope: DocumentScope,
        val principal: String?,
        val size: Long,
        val channel: FileChannel,
        val hash: MessageDigest,
        val rtc: Boolean,
        val source: SourceMeta? = null,
        val target: TargetState? = null,
    ) {
        val lock = Any()
        var offset: Long = 0L
        var busy: Boolean = false
        @Volatile var cancelled: Boolean = false
        var committed: Boolean = false
        var pooled: Boolean = false
        var legacyUsed: Boolean = false
        var timer: PeerCancellable? = null
        var bound: BoundChannel? = null
        var lastReqOffset: Long? = null
        var lastReqData: ByteArray? = null
        var lastReply: PeerBlock? = null
        val legacyLinks = ConcurrentHashMap<PeerRoute, LegacyLink>()

        val writing: Boolean get() = target != null

        fun scheduleExpiry() {
            synchronized(lock) {
                timer?.cancel()
                if (!cancelled && !committed) {
                    timer = scheduler.schedule(TRANSFER_IDLE_MS) { cleanup(id, this) }
                }
            }
        }

        fun cancelExpiry() {
            synchronized(lock) {
                timer?.cancel()
                timer = null
            }
        }

        fun closePeers() {
            bound?.close()
            bound = null
            val links = legacyLinks.values.toList()
            legacyLinks.clear()
            links.forEach { it.close() }
        }
    }

    private val active = ConcurrentHashMap<String, TransferHandle>()
    private val starting = AtomicInteger(0)
    private val closed = AtomicBoolean(false)

    fun handleTransfer(params: JSONObject): JSONObject {
        check(!closed.get()) { "Transfer cancelled" }
        val rawCwd = params.requiredString("cwd", 4096)
        val principal = params.string("principal")?.also {
            require(HEX64_REGEX.matches(it)) { "Invalid transfer principal" }
        }
        val req = requireNotNull(params.optJSONObject("request")) { "Invalid file transfer request." }
        val op = req.requiredString("op", 16)
        return when (op) {
            "open" -> startOpen(rawCwd, principal, req.requiredString("path", 4096))
            "create" -> startCreate(
                rawCwd,
                principal,
                req.requiredString("dir", 4096),
                req.requiredString("name", 255),
                requireNotNull(req.integer("size")) { "Invalid transfer size" },
            )
            "read" -> advanceRead(
                rawCwd,
                principal,
                req.requiredString("id", 64),
                requireNotNull(req.integer("offset")) { "Invalid transfer offset" },
            )
            "write" -> advanceWrite(
                rawCwd,
                principal,
                req.requiredString("id", 64),
                requireNotNull(req.integer("offset")) { "Invalid transfer offset" },
                req.requiredString("data", 4 * ((TRANSFER_CHUNK + 2) / 3)),
            )
            "commit" -> advanceCommit(
                rawCwd,
                principal,
                req.requiredString("id", 64),
                req.string("sha256"),
            )
            "cancel" -> cancelTransfer(rawCwd, principal, req.requiredString("id", 64))
            else -> throw IllegalArgumentException("Invalid file transfer request.")
        }
    }

    fun handlePeerPool(params: JSONObject): CompletableFuture<JSONObject> {
        if (closed.get()) return failedFuture(IllegalStateException("Transfer cancelled"))
        val owner = runCatching { params.requiredString("owner", 128) }.getOrElse { return failedFuture(it) }
        val command = params.optJSONObject("command")
            ?: return failedFuture(IllegalArgumentException("Invalid peer pool command"))
        if (!command.has("transfer")) {
            return peerPool.handleCommand(owner, command)
        }
        return runCatching {
            val rawCwd = params.requiredString("cwd", 4096)
            val principal = params.string("principal")
                ?: throw IllegalStateException("Unknown or expired transfer")
            require(HEX64_REGEX.matches(principal)) { "Invalid transfer principal" }
            val op = command.requiredString("op", 16)
            val linkId = command.requiredString("link", 64).also {
                require(UUID_REGEX.matches(it.lowercase())) { "Invalid peer link id" }
            }.lowercase()
            val channelId = command.requiredString("channel", 64).also {
                require(UUID_REGEX.matches(it.lowercase())) { "Invalid peer channel id" }
            }.lowercase()
            val transferId = command.requiredString("transfer", 64)
            val link = peerPool.getLink(owner, linkId)
                ?: return@runCatching CompletableFuture.completedFuture(json("op" to "lost"))
            val cwdKey = canonicalCwdKey(rawCwd)
            val t = findTransfer(transferId, cwdKey, principal)
                ?: throw IllegalStateException("Unknown or expired transfer")
            if (t.cancelled || !t.rtc || t.legacyUsed) {
                throw IllegalStateException("Unknown or expired transfer")
            }
            val browser = owner.startsWith("browser:")
            if (browser && owner != "browser:$principal") {
                throw IllegalStateException("Invalid peer grant")
            }
            if (!browser && !owner.startsWith("device:")) {
                throw IllegalArgumentException("Invalid peer owner")
            }
            when (op) {
                "bind" -> handlePoolBind(t, link, owner, linkId, channelId, browser, command.opt("sender") == true)
                "keep" -> handlePoolKeep(t, owner, linkId, channelId)
                "push" -> handlePoolPush(
                    t,
                    owner,
                    linkId,
                    channelId,
                    browser,
                    requireNotNull(command.integer("offset")) { "Invalid transfer offset" },
                )
                else -> throw IllegalArgumentException("Unsupported peer pool command: $op")
            }
        }.getOrElse { err ->
            failedFuture(err)
        }
    }

    fun handleRtc(params: JSONObject): CompletableFuture<JSONObject> {
        if (closed.get()) return failedFuture(IllegalStateException("Transfer cancelled"))
        return runCatching {
            val rawCwd = params.requiredString("cwd", 4096)
            val principal = params.string("principal")
            val command = requireNotNull(params.optJSONObject("command")) { "Invalid RTC command" }
            val op = command.requiredString("op", 16)
            val transferId = command.requiredString("id", 64)
            val cwdKey = canonicalCwdKey(rawCwd)
            val t = findTransfer(transferId, cwdKey, principal)
                ?: throw IllegalStateException("Unknown or expired transfer")
            if (t.cancelled || t.pooled) throw IllegalStateException("Unknown or expired transfer")
            if (op == "local") {
                val targetId = command.requiredString("target", 64)
                val offset = requireNotNull(command.integer("offset")) { "Invalid transfer offset" }
                val dest = active[targetId]
                if (dest == null || dest.principal != principal || dest.cancelled || !dest.writing ||
                    t.writing || !INBOX_REGEX.matches(dest.target?.dir.orEmpty())
                ) {
                    throw IllegalStateException("Invalid local delivery")
                }
                return@runCatching supplyIo {
                    val block = exchangePeerBlock(t, PeerBlock(offset, ByteArray(0)))
                    if (block.data.isNotEmpty()) {
                        val reply = exchangePeerBlock(dest, PeerBlock(offset, block.data))
                        if (reply.offset != offset || reply.data.isNotEmpty() || reply.tag != null) {
                            throw IllegalStateException("Unexpected peer receipt")
                        }
                    }
                    json("op" to "sent", "offset" to (offset + block.data.size)).apply {
                        block.tag?.let { put("sha256", it) }
                    }
                }
            }
            if (!t.rtc) throw IllegalStateException("WebRTC unavailable")
            t.legacyUsed = true
            val route = PeerRoute.parse(command.requiredString("route", 16))
            when (op) {
                "close" -> {
                    t.legacyLinks.remove(route)?.close()
                    CompletableFuture.completedFuture(json("op" to "ok"))
                }
                "offer" -> {
                    val servers = PeerIceServer.parseList(command.optJSONArray("servers"))
                    if (route == PeerRoute.RELAY && servers.isEmpty()) {
                        throw IllegalStateException("Direct connection failed. TURN is not configured.")
                    }
                    val link = openLegacyLink(t, route, servers, responder = true)
                    link.offer()
                        .thenApply { sdp -> json("op" to "description", "sdp" to sdp) }
                        .exceptionally {
                            link.close()
                            json("op" to "lost")
                        }
                }
                "answer" -> {
                    if (t.writing) throw IllegalStateException("Invalid peer negotiation")
                    val servers = PeerIceServer.parseList(command.optJSONArray("servers"))
                    if (route == PeerRoute.RELAY && servers.isEmpty()) {
                        throw IllegalStateException("Direct connection failed. TURN is not configured.")
                    }
                    val offerSdp = command.requiredString("sdp", 32_768)
                    val link = openLegacyLink(t, route, servers, responder = false)
                    link.answer(offerSdp)
                        .thenApply { sdp -> json("op" to "description", "sdp" to sdp) }
                        .exceptionally {
                            link.close()
                            json("op" to "lost")
                        }
                }
                "accept" -> {
                    val sdp = command.requiredString("sdp", 32_768)
                    val link = t.legacyLinks[route]
                        ?: return@runCatching CompletableFuture.completedFuture(json("op" to "lost"))
                    link.accept(sdp)
                        .thenApply { json("op" to "ok") }
                        .exceptionally {
                            link.close()
                            json("op" to "lost")
                        }
                }
                "push" -> {
                    if (t.writing) throw IllegalStateException("Invalid peer delivery")
                    val offset = requireNotNull(command.integer("offset")) { "Invalid transfer offset" }
                    val link = t.legacyLinks[route]?.takeIf { it.available }
                        ?: return@runCatching CompletableFuture.completedFuture(json("op" to "lost"))
                    supplyIo { exchangePeerBlock(t, PeerBlock(offset, ByteArray(0))) }.thenCompose { block ->
                        if (block.data.isEmpty()) {
                            CompletableFuture.completedFuture(
                                json("op" to "sent", "offset" to offset).apply {
                                    block.tag?.let { put("sha256", it) }
                                },
                            )
                        } else {
                            link.blockChannel.exchange(offset, block.data).thenApply { reply ->
                                if (reply.offset != offset || reply.data.isNotEmpty() || reply.tag != null) {
                                    throw IllegalStateException("Unexpected peer receipt")
                                }
                                json("op" to "sent", "offset" to (offset + block.data.size)).apply {
                                    block.tag?.let { put("sha256", it) }
                                }
                            }
                        }
                    }.exceptionally {
                        link.close()
                        json("op" to "lost")
                    }
                }
                else -> throw IllegalArgumentException("Unsupported RTC command: $op")
            }
        }.getOrElse { failedFuture(it) }
    }

    private fun openLegacyLink(
        t: TransferHandle,
        route: PeerRoute,
        servers: List<PeerIceServer>,
        responder: Boolean,
    ): LegacyLink {
        t.legacyLinks.remove(route)?.close()
        val pc = peerPool.createSinglePeer(route, servers)
        val dc = pc.createDataChannel("transfer-v1", negotiated = true, id = 0, ordered = true)
        lateinit var link: LegacyLink
        val blockChannel = PeerBlockChannel(
            dc = dc,
            scheduler = scheduler,
            ended = { link.close() },
            onBlock = if (responder) { req -> supplyIo { exchangePeerBlock(t, req) } } else null,
            ignoreEmptyZeroAck = false,
        )
        link = LegacyLink(route, pc, blockChannel) { t.legacyLinks.remove(route, link) }
        t.legacyLinks[route] = link
        return link
    }

    private fun handlePoolBind(
        t: TransferHandle,
        link: PeerMultiplexLink,
        owner: String,
        linkId: String,
        channelId: String,
        browser: Boolean,
        sender: Boolean,
    ): CompletableFuture<JSONObject> {
        if (browser && sender) throw IllegalStateException("Invalid peer delivery")
        if (!browser && (if (sender) t.writing else !INBOX_REGEX.matches(t.target?.dir.orEmpty()))) {
            throw IllegalStateException("Invalid peer delivery")
        }
        t.pooled = true
        t.bound?.close()
        t.bound = null
        if (sender) {
            val ch = link.openBlocks(channelId) {
                synchronized(t.lock) {
                    if (t.bound?.channelId == channelId) t.bound = null
                }
            }
            val lease = BoundChannel(owner, linkId, channelId, true, link, ch, scheduler)
            lease.renew()
            t.bound = lease
            t.scheduleExpiry()
            return CompletableFuture.completedFuture(json("op" to "ok"))
        }
        val leaseRef = AtomicReference<BoundChannel?>(null)
        val readyFuture = link.listenBlocks(
            channelId = channelId,
            onBlock = { req ->
                supplyIo {
                    if (!browser) leaseRef.get()?.renew()
                    exchangePeerBlock(t, req)
                }
            },
            onClosed = {
                synchronized(t.lock) {
                    if (t.bound?.channelId == channelId) t.bound = null
                }
            },
        )
        return readyFuture.handle { ch, err ->
            if (err != null || ch == null) {
                val cause = unwrap(err)
                if (cause is IllegalStateException && cause.message == "Channel already used") throw cause
                if (link.available) throw IllegalStateException("WebRTC channel lost")
                json("op" to "lost")
            } else if (t.cancelled || !active.containsKey(t.id)) {
                link.unlisten(channelId)
                throw IllegalStateException("Unknown or expired transfer")
            } else {
                val lease = BoundChannel(owner, linkId, channelId, false, link, ch, scheduler)
                lease.renew()
                leaseRef.set(lease)
                t.bound = lease
                t.scheduleExpiry()
                json("op" to "ok")
            }
        }
    }

    private fun handlePoolKeep(
        t: TransferHandle,
        owner: String,
        linkId: String,
        channelId: String,
    ): CompletableFuture<JSONObject> {
        val lease = t.bound
        if (lease == null || lease.owner != owner || lease.linkId != linkId ||
            lease.channelId != channelId || !lease.available
        ) {
            val link = peerPool.getLink(owner, linkId)
            return if (link?.available == true) failedFuture(IllegalStateException("WebRTC channel lost"))
            else CompletableFuture.completedFuture(json("op" to "lost"))
        }
        return runCatching {
            lease.renew()
            t.scheduleExpiry()
            CompletableFuture.completedFuture(json("op" to "ok"))
        }.getOrElse {
            if (lease.link.available) failedFuture(IllegalStateException("WebRTC channel lost"))
            else CompletableFuture.completedFuture(json("op" to "lost"))
        }
    }

    private fun handlePoolPush(
        t: TransferHandle,
        owner: String,
        linkId: String,
        channelId: String,
        browser: Boolean,
        offset: Long,
    ): CompletableFuture<JSONObject> {
        if (browser || t.writing) throw IllegalStateException("Invalid peer delivery")
        val lease = t.bound
        if (lease == null || !lease.sender || lease.owner != owner ||
            lease.linkId != linkId || lease.channelId != channelId || !lease.available
        ) {
            val link = peerPool.getLink(owner, linkId)
            return if (link?.available == true) failedFuture(IllegalStateException("WebRTC channel lost"))
            else CompletableFuture.completedFuture(json("op" to "lost"))
        }
        runCatching {
            lease.renew()
            t.scheduleExpiry()
        }.onFailure {
            return if (lease.link.available) failedFuture(IllegalStateException("WebRTC channel lost"))
            else CompletableFuture.completedFuture(json("op" to "lost"))
        }
        return supplyIo { exchangePeerBlock(t, PeerBlock(offset, ByteArray(0))) }.thenCompose { block ->
            if (block.data.isEmpty()) {
                CompletableFuture.completedFuture(
                    json("op" to "sent", "offset" to offset).apply {
                        block.tag?.let { put("sha256", it) }
                    },
                )
            } else {
                lease.channel.exchange(offset, block.data).handle { reply, err ->
                    if (err != null || reply == null) {
                        lease.close()
                        if (lease.link.available) throw IllegalStateException("WebRTC channel lost")
                        json("op" to "lost")
                    } else {
                        if (reply.offset != offset || reply.data.isNotEmpty() || reply.tag != null) {
                            lease.close()
                            throw IllegalStateException("Unexpected peer receipt")
                        }
                        if (lease.available) runCatching { lease.renew() }
                        json("op" to "sent", "offset" to (offset + block.data.size)).apply {
                            block.tag?.let { put("sha256", it) }
                        }
                    }
                }
            }
        }
    }

    private fun startOpen(rawCwd: String, principal: String?, rawPath: String): JSONObject {
        check(starting.incrementAndGet() + active.size <= MAX_TRANSFERS) {
            starting.decrementAndGet()
            "Too many transfers"
        }
        try {
            val (cwdKey, scope, root, relPath) = resolveForOpen(rawCwd, rawPath)
            val segments = relPath.split('/')
            require(segments.isNotEmpty() && segments.all(::isValidName)) { "Invalid or private transfer name" }
            val name = segments.last()
            val dir = if (segments.size > 1) segments.dropLast(1).joinToString("/") else "."
            val (folder, _) = resolveDirectory(root, dir, create = false)
            val dest = File(folder, name).toPath()
            require(!Files.isSymbolicLink(dest)) { "Expected an unlinked regular file" }
            val attrs = runCatching {
                Files.readAttributes(dest, BasicFileAttributes::class.java, NOFOLLOW_LINKS)
            }.getOrElse { throw IllegalArgumentException("Expected an unlinked regular file") }
            require(attrs.isRegularFile && dest.toRealPath() == dest) {
                "Expected an unlinked regular file"
            }
            require(attrs.size() <= TRANSFER_LIMIT) { "File exceeds transfer limit" }
            scope.checkAccess()
            val channel = FileChannel.open(dest, StandardOpenOption.READ, NOFOLLOW_LINKS)
            val id = UUID.randomUUID().toString()
            val handle = try {
                val openedSize = channel.size()
                require(openedSize == attrs.size()) { "Source changed" }
                TransferHandle(
                    id = id,
                    cwdKey = cwdKey,
                    root = root,
                    scope = scope,
                    principal = principal,
                    size = openedSize,
                    channel = channel,
                    hash = MessageDigest.getInstance("SHA-256"),
                    rtc = rtcAvailable(),
                    source = SourceMeta(dest, attrs.fileKey(), openedSize, attrs.lastModifiedTime()),
                )
            } catch (e: Exception) {
                runCatching { channel.close() }
                throw e
            }
            active[id] = handle
            handle.scheduleExpiry()
            return json("op" to "open", "id" to id, "size" to handle.size).apply {
                if (handle.rtc) put("rtc", true)
            }
        } finally {
            starting.decrementAndGet()
        }
    }

    private fun startCreate(
        rawCwd: String,
        principal: String?,
        dir: String,
        name: String,
        size: Long,
    ): JSONObject {
        require(size in 0L..TRANSFER_LIMIT) { "File exceeds transfer limit" }
        require(isValidName(name)) { "Invalid or private transfer name" }
        check(starting.incrementAndGet() + active.size <= MAX_TRANSFERS) {
            starting.decrementAndGet()
            "Too many transfers"
        }
        try {
            val (scope, root) = workspaces.transferRoot(rawCwd)
            scope.checkAccess()
            val (folder, createdInbox) = resolveDirectory(root, dir, create = true)
            val dest = File(folder, name).toPath()
            if (Files.exists(dest, NOFOLLOW_LINKS)) {
                removeEmptyDir(createdInbox)
                throw IllegalStateException("File already exists")
            }
            val stagingDir = File(folder, ".transfer-${UUID.randomUUID()}")
            if (!stagingDir.mkdir()) {
                removeEmptyDir(createdInbox)
                throw IllegalStateException("Cannot create transfer staging directory")
            }
            val tmpFile = File(stagingDir, "data")
            val channel = try {
                FileChannel.open(
                    tmpFile.toPath(),
                    StandardOpenOption.CREATE_NEW,
                    StandardOpenOption.WRITE,
                    StandardOpenOption.READ,
                )
            } catch (e: Exception) {
                runCatching { tmpFile.delete() }
                runCatching { stagingDir.delete() }
                removeEmptyDir(createdInbox)
                throw e
            }
            val id = UUID.randomUUID().toString()
            val handle = TransferHandle(
                id = id,
                cwdKey = root.invariantSeparatorsPath,
                root = root,
                scope = scope,
                principal = principal,
                size = size,
                channel = channel,
                hash = MessageDigest.getInstance("SHA-256"),
                rtc = rtcAvailable(),
                target = TargetState(dir, name, folder, stagingDir, tmpFile, createdInbox),
            )
            active[id] = handle
            handle.scheduleExpiry()
            return json("op" to "create", "id" to id).apply {
                if (handle.rtc) put("rtc", true)
            }
        } finally {
            starting.decrementAndGet()
        }
    }

    private fun advanceRead(rawCwd: String, principal: String?, id: String, offset: Long): JSONObject {
        val t = findTransfer(id, canonicalCwdKey(rawCwd), principal)
            ?: throw IllegalStateException("Unknown or expired transfer")
        if (t.writing) throw IllegalStateException("Unexpected transfer operation")
        if (t.pooled || t.legacyUsed) throw IllegalStateException("Transfer busy")
        val block = synchronized(t.lock) {
            if (t.busy || t.cancelled) throw IllegalStateException("Transfer busy")
            t.busy = true
            t.cancelExpiry()
            try {
                readBlockLocked(t, offset)
            } catch (e: Exception) {
                t.busy = false
                cleanup(id, t)
                throw e
            } finally {
                t.busy = false
            }
        }
        if (t.cancelled || block.tag != null) cleanup(id, t) else t.scheduleExpiry()
        return json("op" to "read", "data" to Base64.getEncoder().encodeToString(block.data)).apply {
            block.tag?.let { put("sha256", it) }
        }
    }

    private fun advanceWrite(
        rawCwd: String,
        principal: String?,
        id: String,
        offset: Long,
        data: String,
    ): JSONObject {
        val t = findTransfer(id, canonicalCwdKey(rawCwd), principal)
            ?: throw IllegalStateException("Unknown or expired transfer")
        if (!t.writing) throw IllegalStateException("Unexpected transfer operation")
        if (t.pooled || t.legacyUsed) throw IllegalStateException("Transfer busy")
        val bytes = try {
            Base64.getDecoder().decode(data)
        } catch (_: IllegalArgumentException) {
            cleanup(id, t)
            throw IllegalArgumentException("Invalid transfer chunk")
        }
        if (Base64.getEncoder().encodeToString(bytes) != data) {
            cleanup(id, t)
            throw IllegalArgumentException("Invalid transfer chunk")
        }
        val nextOffset = synchronized(t.lock) {
            if (t.busy || t.cancelled) throw IllegalStateException("Transfer busy")
            t.busy = true
            t.cancelExpiry()
            try {
                writeBlockLocked(t, offset, bytes)
                t.offset
            } catch (e: Exception) {
                t.busy = false
                cleanup(id, t)
                throw e
            } finally {
                t.busy = false
            }
        }
        if (t.cancelled) cleanup(id, t) else t.scheduleExpiry()
        return json("op" to "write", "offset" to nextOffset)
    }

    private fun advanceCommit(
        rawCwd: String,
        principal: String?,
        id: String,
        expectedSha: String?,
    ): JSONObject {
        val t = findTransfer(id, canonicalCwdKey(rawCwd), principal)
            ?: throw IllegalStateException("Unknown or expired transfer")
        val target = t.target ?: throw IllegalStateException("Unexpected transfer operation")
        if (expectedSha != null) require(HEX64_REGEX.matches(expectedSha)) { "Invalid file transfer request." }
        return try {
            val result = synchronized(t.lock) {
                if (t.busy || t.cancelled) throw IllegalStateException("Transfer busy")
                t.busy = true
                t.cancelExpiry()
                try {
                    if (t.offset != t.size) throw IllegalStateException("Incomplete transfer")
                    val sha256 = t.hash.digest().toHex()
                    if (expectedSha != null && expectedSha != sha256) {
                        throw IllegalStateException("Transfer checksum mismatch")
                    }
                    t.channel.force(true)
                    t.channel.close()
                    t.scope.checkAccess()
                    val (folder, _) = resolveDirectory(t.root, target.dir, create = false)
                    val tmpPath = target.tmpFile.toPath()
                    require(target.stagingDir.isDirectory && !Files.isSymbolicLink(target.stagingDir.toPath())) {
                        "Invalid staging directory"
                    }
                    val staged = Files.readAttributes(tmpPath, BasicFileAttributes::class.java, NOFOLLOW_LINKS)
                    if (!staged.isRegularFile || staged.size() != t.size || t.cancelled) {
                        throw IllegalStateException("Upload changed or cancelled")
                    }
                    val dest = File(folder, target.name).toPath()
                    publishStagedFile(tmpPath, dest)
                    runCatching { Files.deleteIfExists(tmpPath) }
                    runCatching { Files.deleteIfExists(target.stagingDir.toPath()) }
                    target.createdInboxDir = null
                    t.committed = true
                    val relPath = if (target.dir == ".") target.name else "${target.dir}/${target.name}"
                    json("op" to "commit", "path" to relPath, "size" to t.size, "sha256" to sha256)
                } finally {
                    t.busy = false
                }
            }
            cleanup(id, t)
            result
        } catch (e: Exception) {
            cleanup(id, t)
            throw e
        }
    }

    private fun publishStagedFile(tmp: Path, dest: Path) {
        if (Files.exists(dest, NOFOLLOW_LINKS)) throw IllegalStateException("File already exists")
        try {
            Files.createLink(dest, tmp)
            return
        } catch (_: FileAlreadyExistsException) {
            throw IllegalStateException("File already exists")
        } catch (_: UnsupportedOperationException) {
            // Android /storage/emulated/0 FUSE/sdcardfs does not support hard links; fall through to atomic move.
        } catch (_: IOException) {
            if (Files.exists(dest, NOFOLLOW_LINKS)) throw IllegalStateException("File already exists")
        }
        try {
            Files.move(tmp, dest, StandardCopyOption.ATOMIC_MOVE)
        } catch (_: FileAlreadyExistsException) {
            throw IllegalStateException("File already exists")
        } catch (_: AtomicMoveNotSupportedException) {
            try {
                Files.move(tmp, dest)
            } catch (_: FileAlreadyExistsException) {
                throw IllegalStateException("File already exists")
            }
        }
    }

    private fun cancelTransfer(rawCwd: String, principal: String?, id: String): JSONObject {
        val t = findTransfer(id, canonicalCwdKey(rawCwd), principal)
        if (t != null) {
            t.cancelled = true
            cleanup(id, t)
        }
        return json("op" to "cancel")
    }

    private fun exchangePeerBlock(t: TransferHandle, req: PeerBlock): PeerBlock {
        if (t.cancelled || !active.containsKey(t.id)) throw TransferLinkLost()
        if (t.writing != req.data.isNotEmpty()) throw TransferLinkLost()
        return synchronized(t.lock) {
            if (t.cancelled || !active.containsKey(t.id)) throw TransferLinkLost()
            if (t.lastReqOffset == req.offset && t.lastReply != null) {
                if (!req.data.contentEquals(t.lastReqData ?: ByteArray(0))) {
                    throw IllegalStateException("Transfer retry mismatch")
                }
                return@synchronized t.lastReply!!
            }
            if (t.busy) throw IllegalStateException("Transfer busy")
            t.busy = true
            t.cancelExpiry()
            try {
                val reply = if (t.writing) {
                    writeBlockLocked(t, req.offset, req.data)
                    PeerBlock(req.offset, ByteArray(0), null)
                } else {
                    readBlockLocked(t, req.offset)
                }
                if (t.cancelled) throw TransferLinkLost()
                t.lastReqOffset = req.offset
                t.lastReqData = req.data.copyOf()
                t.lastReply = reply
                t.scheduleExpiry()
                reply
            } catch (e: Exception) {
                t.busy = false
                cleanup(t.id, t)
                throw e
            } finally {
                t.busy = false
            }
        }
    }

    private fun readBlockLocked(t: TransferHandle, offset: Long): PeerBlock {
        if (t.offset != offset) throw IllegalStateException("Unexpected transfer offset")
        val src = requireNotNull(t.source) { "Unexpected transfer operation" }
        val count = minOf(t.size - offset, TRANSFER_CHUNK.toLong()).toInt()
        val bytes = ByteArray(count)
        if (count > 0) {
            val buf = ByteBuffer.wrap(bytes)
            var pos = offset
            while (buf.hasRemaining()) {
                val n = t.channel.read(buf, pos)
                if (n <= 0) throw IllegalStateException("Source changed")
                pos += n
            }
        }
        t.scope.checkAccess()
        val current = Files.readAttributes(src.path, BasicFileAttributes::class.java, NOFOLLOW_LINKS)
        if (!current.isRegularFile || current.size() != src.size ||
            current.lastModifiedTime() != src.mtime || current.fileKey() != src.fileKey ||
            src.path.toRealPath() != src.path
        ) {
            throw IllegalStateException("Source changed")
        }
        t.hash.update(bytes)
        t.offset += count
        val sha256 = if (t.offset == t.size) t.hash.digest().toHex() else null
        return PeerBlock(offset, bytes, sha256)
    }

    private fun writeBlockLocked(t: TransferHandle, offset: Long, bytes: ByteArray) {
        if (t.offset != offset) throw IllegalStateException("Unexpected transfer offset")
        if (bytes.isEmpty() || bytes.size > TRANSFER_CHUNK || offset + bytes.size > t.size) {
            throw IllegalArgumentException("Invalid transfer chunk")
        }
        t.scope.checkAccess()
        val buf = ByteBuffer.wrap(bytes)
        var pos = offset
        while (buf.hasRemaining()) {
            val n = t.channel.write(buf, pos)
            if (n <= 0) throw IllegalStateException("Incomplete write")
            pos += n
        }
        t.hash.update(bytes)
        t.offset += bytes.size
    }

    private fun cleanup(id: String, t: TransferHandle) {
        if (!active.remove(id, t)) return
        t.cancelled = true
        t.cancelExpiry()
        t.closePeers()
        runCatching { t.channel.close() }
        if (!t.committed) {
            t.target?.let { target ->
                runCatching { Files.deleteIfExists(target.tmpFile.toPath()) }
                runCatching { Files.deleteIfExists(target.stagingDir.toPath()) }
                removeEmptyDir(target.createdInboxDir)
            }
        }
    }

    private fun removeEmptyDir(dir: File?) {
        if (dir == null) return
        runCatching {
            val path = dir.toPath()
            if (Files.isDirectory(path, NOFOLLOW_LINKS) && !Files.isSymbolicLink(path) &&
                path.toRealPath() == path
            ) {
                Files.deleteIfExists(path)
            }
        }
    }

    private fun resolveDirectory(root: File, dir: String, create: Boolean): Pair<File, File?> {
        if (dir == ".") return root to null
        val delivery = INBOX_REGEX.matches(dir)
        var folder = root
        var createdLeaf: File? = null
        val parts = dir.split('/')
        for ((index, name) in parts.withIndex()) {
            if (!(delivery && index == 0)) {
                require(isValidName(name)) { "Invalid or private transfer name" }
            }
            val next = File(folder, name)
            val nextPath = next.toPath()
            var made = false
            if (delivery && create && !Files.exists(nextPath, NOFOLLOW_LINKS)) {
                if (next.mkdir()) made = true
            }
            if (Files.isSymbolicLink(nextPath) || !Files.isDirectory(nextPath, NOFOLLOW_LINKS)) {
                throw IllegalStateException("Linked or invalid transfer directory")
            }
            if (nextPath.toRealPath() != nextPath || !nextPath.startsWith(root.toPath())) {
                throw IllegalStateException("Linked or invalid transfer directory")
            }
            if (made && index == parts.lastIndex) createdLeaf = next
            folder = next
        }
        return folder to createdLeaf
    }

    private data class OpenResolution(
        val cwdKey: String,
        val scope: DocumentScope,
        val root: File,
        val relPath: String,
    )

    private fun resolveForOpen(rawCwd: String, rawPath: String): OpenResolution {
        if (rawCwd == "/") {
            val (sharedScope, sharedDir) = workspaces.sharedRootOrNull()
                ?: throw IllegalStateException("Private or linked workspace")
            val sharedPrefix = sharedDir.invariantSeparatorsPath.removePrefix("/") + "/"
            require(rawPath.startsWith(sharedPrefix)) { "Private or linked workspace" }
            return OpenResolution("/", sharedScope, sharedDir, rawPath.removePrefix(sharedPrefix))
        }
        val (scope, root) = workspaces.transferRoot(rawCwd)
        return OpenResolution(root.invariantSeparatorsPath, scope, root, rawPath)
    }

    private fun canonicalCwdKey(rawCwd: String): String {
        if (rawCwd == "/") return "/"
        return workspaces.transferRoot(rawCwd).second.invariantSeparatorsPath
    }

    private fun findTransfer(id: String, cwdKey: String, principal: String?): TransferHandle? {
        val t = active[id] ?: return null
        return if (t.cwdKey == cwdKey && t.principal == principal) t else null
    }

    private fun <T> supplyIo(block: () -> T): CompletableFuture<T> =
        CompletableFuture.supplyAsync({ block() }, ioExecutor)

    fun closeAll() {
        val snapshot = active.entries.toList()
        for ((id, handle) in snapshot) {
            cleanup(id, handle)
        }
    }

    override fun close() {
        closed.set(true)
        closeAll()
    }

    companion object {
        const val TRANSFER_CHUNK = PEER_BLOCK_SIZE // 256 KiB
        const val TRANSFER_LIMIT = 1024L * 1024L * 1024L // 1 GiB
        const val MAX_TRANSFERS = 64
        const val TRANSFER_IDLE_MS = 120_000L
        const val CHANNEL_LEASE_MS = 20_000L

        private val INBOX_REGEX =
            Regex("^\\.agent-team/inbox/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$")
        private val UUID_REGEX =
            Regex("^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$")
        private val HEX64_REGEX = Regex("^[a-f0-9]{64}$")
        private val PRIVATE_NAME =
            Regex("^\\.(?:git|ssh|gnupg|aws|npmrc|netrc|env(?:\\..+)?|agent-team)$", RegexOption.IGNORE_CASE)
        private val CANDIDATE_REGEX = Regex("^a=candidate:", RegexOption.MULTILINE)
        private val SRFLX_REGEX = Regex("^a=candidate:.* typ srflx\\b", RegexOption.MULTILINE)
        private val RELAY_REGEX = Regex("^a=candidate:.* typ relay\\b", RegexOption.MULTILINE)

        internal fun isValidName(name: String): Boolean =
            name.isNotEmpty() && name.length <= 255 && name != "." && name != ".." &&
                !PRIVATE_NAME.matches(name) && name.none { it in "/\\:" || it.isISOControl() }

        private fun ByteArray.toHex(): String = joinToString("") { "%02x".format(it) }

        private fun unwrap(error: Throwable?): Throwable? =
            if (error is CompletionException && error.cause != null) error.cause else error

        private fun <T> failedFuture(error: Throwable): CompletableFuture<T> =
            CompletableFuture<T>().apply { completeExceptionally(error) }
    }
}
