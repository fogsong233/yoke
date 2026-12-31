package fogsong.yoke.runtime

import fogsong.yoke.core.FailedOperation
import fogsong.yoke.core.FailureCode
import fogsong.yoke.core.InvalidRequest
import fogsong.yoke.kernel.DeviceKernel as K
import fogsong.yoke.kernel.FileSession
import fogsong.yoke.kernel.FileDelivery
import fogsong.yoke.transfer.TransferRules
import fogsong.yoke.core.DocumentScope
import fogsong.yoke.core.integer
import fogsong.yoke.core.json
import fogsong.yoke.core.requiredString
import fogsong.yoke.core.string
import fogsong.yoke.surface.AndroidPeerPool
import fogsong.yoke.surface.PEER_BLOCK_SIZE
import fogsong.yoke.surface.PEER_TRANSFER_WINDOW
import fogsong.yoke.surface.PEER_DIRECT_ICE_TIMEOUT_MS
import fogsong.yoke.surface.PEER_DIRECT_SETTLE_MS
import fogsong.yoke.surface.PEER_RELAY_ICE_TIMEOUT_MS
import fogsong.yoke.surface.PEER_RELAY_SETTLE_MS
import fogsong.yoke.surface.PeerBlock
import fogsong.yoke.surface.ChannelAlreadyUsed
import fogsong.yoke.surface.PeerBlockChannel
import fogsong.yoke.surface.PeerCancellable
import fogsong.yoke.surface.PeerConnectionAdapter
import fogsong.yoke.surface.PeerIceServer
import fogsong.yoke.surface.PeerMultiplexLink
import fogsong.yoke.surface.PeerOwner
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
import org.json.JSONObject

/** Android file descriptors, workspace access checks and WebRTC bindings for FileSession. */
internal class AndroidTransfers(
    private val workspaces: AndroidWorkspaces,
    private val peerPool: AndroidPeerPool,
    private val rtcAvailable: () -> Boolean = { true },
    private val scheduler: PeerScheduler = peerPool.peerScheduler,
    private val ioExecutor: ExecutorService = idleThreadPool(4),
) : AutoCloseable {
    private class TransferLinkLost : IllegalStateException("Peer link lost")

    private fun lost(link: PeerMultiplexLink?): JSONObject =
        if (link?.available == true) json("op" to "lost", "scope" to "channel")
        else json("op" to "lost")

    private data class TargetState(
        val dir: String,
        val receiptDir: String,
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

    // A channel label is only unique within one link. Keep the identity of
    // the pending listen too, so a rebind can revoke it before WebRTC opens.
    private class PoolBinding(val link: PeerMultiplexLink, val channelId: String) {
        var lease: BoundChannel? = null

        fun close() {
            lease?.close() ?: link.unlisten(channelId)
        }
    }

    private class BoundChannel(
        val owner: PeerOwner,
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
            setupTimer = scheduler.schedule(K.PEER_SETUP_MS.toLong()) { close() }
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
        size: Long,
        val channel: FileChannel,
        val hash: MessageDigest,
        val rtc: Boolean,
        val source: SourceMeta? = null,
        val target: TargetState? = null,
    ) {
        val lock = Any()
        val flow = FileSession().also {
            FailureCode.TOO_LARGE.require(it.step(K.FILE_OPEN, size, if (target != null) 1L else 0L) == K.FILE_READY)
        }
        var timer: PeerCancellable? = null
        var binding: PoolBinding? = null // guarded by lock
        val bound get() = synchronized(lock) { binding?.lease }
        val recent = arrayOfNulls<Pair<ByteArray, PeerBlock>>(PEER_TRANSFER_WINDOW)
        val legacyLinks = ConcurrentHashMap<PeerRoute, LegacyLink>()
        val legacyRelayGrants = AtomicInteger(0)

        val writing: Boolean get() = flow.writing == 1L
        val phase: Int get() = synchronized(flow) { flow.phase.toInt() }
        val pooled: Boolean get() = synchronized(flow) { flow.mode == K.FILE_POOL.toLong() }

        fun attach(mode: Int) {
            FailureCode.EXPIRED.check(flow.step(K.FILE_ATTACH, mode.toLong()) == K.FILE_READY)
        }

        fun scheduleExpiry() {
            synchronized(lock) {
                timer?.cancel()
                if (phase == K.FILE_READY) {
                    timer = scheduler.schedule(K.FILE_IDLE_MS.toLong()) { cancel(this) }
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
            val previous = synchronized(lock) { binding.also { binding = null } }
            previous?.close()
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
            "read", "write" -> transferBlock(
                rawCwd, principal, req.requiredString("id", 64),
                requireNotNull(req.integer("offset")) { "Invalid transfer offset" },
                if (op == "write") req.requiredString("data", 4 * ((TRANSFER_CHUNK + 2) / 3)) else null,
                req.opt("resume") == true,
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
        val owner = runCatching { PeerOwner.parse(params) }.getOrElse { return failedFuture(it) }
        val command = params.optJSONObject("command")
            ?: return failedFuture(IllegalArgumentException("Invalid peer pool command"))
        if (!command.has("transfer")) {
            return peerPool.handleCommand(owner, command)
        }
        return runCatching {
            val rawCwd = params.requiredString("cwd", 4096)
            val principal = params.string("principal")
                ?: throw FailedOperation(FailureCode.EXPIRED)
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
                ?: throw FailedOperation(FailureCode.EXPIRED)
            if (!t.rtc || (op != "bind" && !t.pooled)) {
                throw FailedOperation(FailureCode.EXPIRED)
            }
            val browser = owner.kind == PeerOwner.Kind.BROWSER
            if (browser && owner.id != principal) {
                throw IllegalStateException("Invalid peer grant")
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
                    (command.integer("count") ?: 1L).also { require(it in 1L..PEER_TRANSFER_WINDOW.toLong()) }.toInt(),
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
                ?: throw FailedOperation(FailureCode.EXPIRED)
            if (op == "local") {
                val targetId = command.requiredString("target", 64)
                val offset = requireNotNull(command.integer("offset")) { "Invalid transfer offset" }
                val dest = active[targetId]
                if (dest == null || dest.principal != principal || !dest.writing ||
                    t.writing || inboxId(dest.target?.dir.orEmpty()) == null
                ) {
                    throw IllegalStateException("Invalid local delivery")
                }
                dest.attach(K.FILE_PEER)
                t.attach(K.FILE_PEER)
                return@runCatching push(t, offset, 1) { blocks ->
                    supplyIo { listOf(exchangePeerBlock(dest, blocks.single())) }
                }
            }
            if (!t.rtc) throw IllegalStateException("WebRTC unavailable")
            if (op == "authorizeRelay") {
                t.attach(K.FILE_PEER)
                FailureCode.CAPACITY.require(t.legacyRelayGrants.incrementAndGet() <= K.LEGACY_RELAY_GRANTS)
                return@runCatching CompletableFuture.completedFuture(json("op" to "ok"))
            }
            val route = PeerRoute.parse(command.requiredString("route", 16))
            if (op == "drop" || op == "close") {
                t.legacyLinks.remove(route)?.close()
                return@runCatching CompletableFuture.completedFuture(json("op" to "ok"))
            }
            t.attach(K.FILE_PEER)
            when (op) {
                "offer" -> {
                    val servers = PeerIceServer.parseList(command.optJSONArray("servers"))
                    if (route == PeerRoute.RELAY && servers.isEmpty()) {
                        throw FailedOperation(FailureCode.RELAY_UNAVAILABLE)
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
                        throw FailedOperation(FailureCode.RELAY_UNAVAILABLE)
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
                    push(t, offset, 1) { blocks ->
                        link.blockChannel.exchangeWindow(blocks)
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
        owner: PeerOwner,
        linkId: String,
        channelId: String,
        browser: Boolean,
        sender: Boolean,
    ): CompletableFuture<JSONObject> {
        if (browser && sender) throw IllegalStateException("Invalid peer delivery")
        if (!browser && (if (sender) t.writing else inboxId(t.target?.dir.orEmpty()) == null)) {
            throw IllegalStateException("Invalid peer delivery")
        }
        val binding = PoolBinding(link, channelId)
        fun detached() {
            synchronized(t.lock) {
                if (t.binding === binding) t.binding = null
            }
        }
        var previous: PoolBinding? = null
        val readyFuture = synchronized(t.lock) {
            t.attach(K.FILE_POOL)
            val ready = if (sender) CompletableFuture.completedFuture(link.openBlocks(channelId, ::detached))
            else link.listenBlocks(channelId, onBlock = { req ->
                supplyIo {
                    synchronized(t.lock) {
                        if (t.binding !== binding) throw TransferLinkLost()
                        if (!browser) binding.lease?.renew()
                        exchangePeerBlock(t, req)
                    }
                }
            }, onClosed = ::detached)
            // Rejected labels belong to a different channel. Do not unlisten them.
            if (!ready.isCompletedExceptionally) {
                previous = t.binding
                t.binding = binding
            }
            ready
        }
        previous?.close()
        return readyFuture.handle { ch, err ->
            if (err != null || ch == null) {
                detached()
                val cause = unwrap(err)
                if (cause is ChannelAlreadyUsed) throw cause
                lost(link)
            } else {
                val lease = BoundChannel(owner, linkId, channelId, sender, link, ch, scheduler)
                try {
                    synchronized(t.lock) {
                        FailureCode.EXPIRED.check(t.binding === binding && t.pooled && active[t.id] === t)
                        lease.renew()
                        binding.lease = lease
                        t.scheduleExpiry()
                    }
                } catch (error: Exception) {
                    lease.close()
                    throw error
                }
                json("op" to "ok")
            }
        }
    }

    private fun handlePoolKeep(
        t: TransferHandle,
        owner: PeerOwner,
        linkId: String,
        channelId: String,
    ): CompletableFuture<JSONObject> {
        val lease = t.bound
        if (lease == null || lease.owner != owner || lease.linkId != linkId ||
            lease.channelId != channelId || !lease.available
        ) {
            val link = peerPool.getLink(owner, linkId)
            return CompletableFuture.completedFuture(lost(link))
        }
        return runCatching {
            lease.renew()
            t.scheduleExpiry()
            CompletableFuture.completedFuture(json("op" to "ok"))
        }.getOrElse {
            CompletableFuture.completedFuture(lost(lease.link))
        }
    }

    private fun handlePoolPush(
        t: TransferHandle,
        owner: PeerOwner,
        linkId: String,
        channelId: String,
        browser: Boolean,
        offset: Long,
        count: Int,
    ): CompletableFuture<JSONObject> {
        if (browser || t.writing) throw IllegalStateException("Invalid peer delivery")
        val lease = t.bound
        if (lease == null || !lease.sender || lease.owner != owner ||
            lease.linkId != linkId || lease.channelId != channelId || !lease.available
        ) {
            val link = peerPool.getLink(owner, linkId)
            return CompletableFuture.completedFuture(lost(link))
        }
        runCatching {
            lease.renew()
            t.scheduleExpiry()
        }.onFailure {
            return CompletableFuture.completedFuture(lost(lease.link))
        }
        return push(t, offset, count, { lease.available }) { blocks ->
            lease.channel.exchangeWindow(blocks).handle { replies, err ->
                if (err != null || replies == null) throw TransferLinkLost()
                replies
            }
        }.handle { reply, err ->
            val cause = unwrap(err)
            if (cause == null) {
                if (lease.available) runCatching { lease.renew() }
                reply
            } else {
                lease.close()
                if (cause !is TransferLinkLost) throw cause
                lost(lease.link)
            }
        }
    }

    private fun push(
        t: TransferHandle,
        offset: Long,
        count: Int,
        available: () -> Boolean = { true },
        send: (List<PeerBlock>) -> CompletableFuture<List<PeerBlock>>,
    ): CompletableFuture<JSONObject> {
        val window = FileDelivery()
        var action = window.step(K.FILE_DELIVER, offset, t.flow.size, count.toLong(), t.flow.writing)
        var sha256: String? = null
        return supplyIo {
            val blocks = mutableListOf<PeerBlock>()
            while (action == K.FILE_READ) {
                if (!available()) throw TransferLinkLost()
                val block = exchangePeerBlock(t, PeerBlock(window.cursor, ByteArray(0)))
                blocks.add(block.copy(tag = null))
                sha256 = block.tag
                action = window.step(K.FILE_COMPLETE, block.offset, block.data.size.toLong(), if (block.tag == null) 0L else 1L)
            }
            blocks
        }.thenCompose { blocks ->
            if (action == K.FILE_WRITE) send(blocks)
            else CompletableFuture.completedFuture(emptyList<PeerBlock>())
        }.thenApply { replies ->
            while (action == K.FILE_WRITE) {
                val ack = replies.getOrNull(window.acked.toInt())
                action = window.step(
                    K.FILE_ACK, ack?.offset ?: -1L, ack?.data?.size?.toLong() ?: -1L,
                    if (ack?.tag == null) 0L else 1L, replies.size.toLong(),
                )
            }
            check(action != K.FILE_RECEIPT) { "Unexpected peer receipt" }
            check(action == K.FILE_DONE) { "Invalid peer delivery" }
            json("op" to "sent", "offset" to window.cursor).apply {
                sha256?.let { put("sha256", it) }
            }
        }
    }

    private fun startOpen(rawCwd: String, principal: String?, rawPath: String): JSONObject {
        if (starting.incrementAndGet() + active.size > MAX_TRANSFERS) {
            starting.decrementAndGet()
            throw FailedOperation(FailureCode.TOO_MANY)
        }
        try {
            val (cwdKey, scope, root, relPath) = resolveForOpen(rawCwd, rawPath)
            val segments = relPath.split('/')
            val name = segments.last()
            FailureCode.INVALID_NAME.require(isValidName(name))
            val dir = if (segments.size > 1) segments.dropLast(1).joinToString("/") else "."
            val (folder, _) = resolveDirectory(root, inboxTarget(root, dir, false), create = false)
            val dest = File(folder, name).toPath()
            FailureCode.NOT_REGULAR.require(!Files.isSymbolicLink(dest))
            val attrs = runCatching {
                Files.readAttributes(dest, BasicFileAttributes::class.java, NOFOLLOW_LINKS)
            }.getOrElse { throw InvalidRequest(FailureCode.NOT_REGULAR) }
            FailureCode.NOT_REGULAR.require(attrs.isRegularFile && dest.toRealPath() == dest)
            FailureCode.TOO_LARGE.require(attrs.size() <= TRANSFER_LIMIT)
            scope.checkAccess()
            val channel = FileChannel.open(dest, StandardOpenOption.READ, NOFOLLOW_LINKS)
            val id = UUID.randomUUID().toString()
            val handle = try {
                val openedSize = channel.size()
                FailureCode.SOURCE_CHANGED.require(openedSize == attrs.size())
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
            return json("op" to "open", "id" to id, "size" to handle.flow.size).apply {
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
        FailureCode.TOO_LARGE.require(size in 0L..TRANSFER_LIMIT)
        FailureCode.INVALID_NAME.require(isValidName(name))
        if (starting.incrementAndGet() + active.size > MAX_TRANSFERS) {
            starting.decrementAndGet()
            throw FailedOperation(FailureCode.TOO_MANY)
        }
        try {
            val (scope, root) = workspaces.transferRoot(rawCwd)
            scope.checkAccess()
            val destination = inboxTarget(root, dir, true)
            val receiptDir = if (inboxId(dir) != null && dir.substringBefore('/') == K.STATE_LEGACY) dir else destination
            val (folder, createdInbox) = resolveDirectory(root, destination, create = true)
            val dest = File(folder, name).toPath()
            if (Files.exists(dest, NOFOLLOW_LINKS)) {
                removeEmptyDir(createdInbox)
                throw FailedOperation(FailureCode.FILE_EXISTS)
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
                target = TargetState(destination, receiptDir, name, folder, stagingDir, tmpFile, createdInbox),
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

    private fun result(action: Int): Int = when (action) {
        K.FILE_BUSY -> throw FailedOperation(FailureCode.BUSY)
        K.FILE_OPERATION -> error("Unexpected transfer operation")
        K.FILE_CHUNK -> throw InvalidRequest(FailureCode.INVALID_CHUNK)
        K.FILE_MISMATCH -> error("Transfer retry mismatch")
        K.FILE_OFFSET -> throw FailedOperation(FailureCode.INVALID_OFFSET)
        K.FILE_INCOMPLETE -> throw FailedOperation(FailureCode.INCOMPLETE)
        K.FILE_BAD_CHECKSUM -> throw FailedOperation(FailureCode.CHECKSUM)
        K.FILE_LOST -> throw TransferLinkLost()
        K.FILE_FAILED, K.FILE_CANCELLED -> error("Transfer cancelled")
        K.FILE_DONE -> throw FailedOperation(FailureCode.EXPIRED)
        K.FILE_READY, K.FILE_READ, K.FILE_WRITE, K.FILE_REPLAY, K.FILE_DIGEST, K.FILE_PUBLISH -> action
        else -> error("Unexpected transfer operation")
    }

    // Serialize descriptor access, including teardown. An independent cancellation
    // can still reach FileSession before the next native completion or publish.
    private fun <T> perform(t: TransferHandle, begin: () -> Int, io: (Int) -> T): T =
        synchronized(t.lock) {
            val action = begin()
            if (t.phase == K.FILE_FAILED) cleanup(t)
            result(action)
            t.cancelExpiry()
            try {
                io(action)
            } catch (e: Exception) {
                if (t.phase != K.FILE_READY) t.flow.step(K.FILE_FAIL)
                throw e
            } finally {
                if (t.phase == K.FILE_READY) t.scheduleExpiry() else cleanup(t)
            }
        }

    private fun transferBlock(
        rawCwd: String, principal: String?, id: String, offset: Long, data: String?, resume: Boolean,
    ): JSONObject {
        val t = findTransfer(id, canonicalCwdKey(rawCwd), principal)
            ?: throw FailedOperation(FailureCode.EXPIRED)
        val writing = if (data == null) 0L else 1L
        if (resume) {
            result(t.flow.step(K.FILE_ATTACH, K.FILE_RELAY.toLong(), writing))
            t.closePeers()
        }
        val bytes = if (data == null) ByteArray(0) else try {
            Base64.getDecoder().decode(data)
        } catch (_: IllegalArgumentException) {
            null
        }
        val valid = data == null || (bytes != null && Base64.getEncoder().encodeToString(bytes) == data)
        val request = PeerBlock(offset, bytes ?: ByteArray(0))
        val mode = if (resume) K.FILE_RELAY else K.FILE_DIRECT
        return synchronized(t.lock) {
            val block = exchangePeerBlock(t, request, mode, writing, if (valid) request.data.size else -1)
            if (data != null) json("op" to "write", "offset" to t.flow.end)
            else json("op" to "read", "data" to Base64.getEncoder().encodeToString(block.data)).apply {
                block.tag?.let { put("sha256", it) }
            }
        }
    }

    private fun advanceCommit(
        rawCwd: String,
        principal: String?,
        id: String,
        expectedSha: String?,
    ): JSONObject {
        val t = findTransfer(id, canonicalCwdKey(rawCwd), principal)
            ?: throw FailedOperation(FailureCode.EXPIRED)
        if (expectedSha != null) require(HEX64_REGEX.matches(expectedSha)) { "Invalid file transfer request." }
        return perform(t, { t.flow.step(K.FILE_COMMIT) }) {
            val target = requireNotNull(t.target)
            val sha256 = t.hash.digest().toHex()
            t.channel.force(true)
            t.channel.close()
            t.scope.checkAccess()
            val (folder, _) = resolveDirectory(t.root, target.dir, create = false)
            val tmpPath = target.tmpFile.toPath()
            require(target.stagingDir.isDirectory && !Files.isSymbolicLink(target.stagingDir.toPath())) {
                "Invalid staging directory"
            }
            val staged = Files.readAttributes(tmpPath, BasicFileAttributes::class.java, NOFOLLOW_LINKS)
            if (!staged.isRegularFile || staged.size() != t.flow.size) {
                throw IllegalStateException("Upload changed or cancelled")
            }
            val dest = File(folder, target.name).toPath()
            result(t.flow.step(K.FILE_CHECKSUM, if (expectedSha == null || expectedSha == sha256) 1L else 0L))
            publishStagedFile(tmpPath, dest)
            t.flow.step(K.FILE_PUBLISHED)
            runCatching { Files.deleteIfExists(tmpPath) }
            runCatching { Files.deleteIfExists(target.stagingDir.toPath()) }
            target.createdInboxDir = null
            val relPath = if (target.receiptDir == ".") target.name else "${target.receiptDir}/${target.name}"
            json("op" to "commit", "path" to relPath, "size" to t.flow.size, "sha256" to sha256)
        }
    }

    private fun publishStagedFile(tmp: Path, dest: Path) {
        if (Files.exists(dest, NOFOLLOW_LINKS)) throw FailedOperation(FailureCode.FILE_EXISTS)
        try {
            Files.createLink(dest, tmp)
            return
        } catch (_: FileAlreadyExistsException) {
            throw FailedOperation(FailureCode.FILE_EXISTS)
        } catch (_: UnsupportedOperationException) {
            // Android /storage/emulated/0 FUSE/sdcardfs does not support hard links; fall through to atomic move.
        } catch (_: IOException) {
            if (Files.exists(dest, NOFOLLOW_LINKS)) throw FailedOperation(FailureCode.FILE_EXISTS)
        }
        try {
            Files.move(tmp, dest, StandardCopyOption.ATOMIC_MOVE)
        } catch (_: FileAlreadyExistsException) {
            throw FailedOperation(FailureCode.FILE_EXISTS)
        } catch (_: AtomicMoveNotSupportedException) {
            try {
                Files.move(tmp, dest)
            } catch (_: FileAlreadyExistsException) {
                throw FailedOperation(FailureCode.FILE_EXISTS)
            }
        }
    }

    private fun cancelTransfer(rawCwd: String, principal: String?, id: String): JSONObject {
        findTransfer(id, canonicalCwdKey(rawCwd), principal)?.let(::cancel)
        return json("op" to "cancel")
    }

    private fun cancel(t: TransferHandle) {
        t.flow.step(K.FILE_CANCEL)
        synchronized(t.lock) { cleanup(t) }
    }

    private fun exchangePeerBlock(
        t: TransferHandle, req: PeerBlock, mode: Int = K.FILE_PEER,
        writing: Long = -1L, length: Int = req.data.size,
    ): PeerBlock = perform(t, {
        t.flow.step(K.FILE_BLOCK, req.offset, length.toLong(), mode.toLong(), writing)
    }) { action ->
        val slot = t.flow.slot.toInt()
        val reply = when (action) {
            K.FILE_REPLAY -> {
                val previous = requireNotNull(t.recent[slot])
                t.scope.checkAccess()
                t.source?.let { verifySource(it) }
                result(t.flow.step(K.FILE_MATCH, if (req.data.contentEquals(previous.first)) 1L else 0L))
                return@perform previous.second
            }
            K.FILE_READ -> {
                val bytes = ByteArray(t.flow.count.toInt())
                val buf = ByteBuffer.wrap(bytes)
                while (buf.hasRemaining()) {
                    if (t.channel.read(buf, req.offset + buf.position()) <= 0) break
                }
                t.scope.checkAccess()
                verifySource(requireNotNull(t.source))
                val done = result(t.flow.step(K.FILE_COMPLETE, buf.position().toLong()))
                t.hash.update(bytes)
                PeerBlock(req.offset, bytes, if (done == K.FILE_DIGEST) t.hash.digest().toHex() else null)
            }
            K.FILE_WRITE -> {
                t.scope.checkAccess()
                val buf = ByteBuffer.wrap(req.data)
                while (buf.hasRemaining()) {
                    if (t.channel.write(buf, req.offset + buf.position()) <= 0) break
                }
                result(t.flow.step(K.FILE_COMPLETE, buf.position().toLong()))
                t.hash.update(req.data)
                PeerBlock(req.offset, ByteArray(0))
            }
            else -> error("Unexpected transfer operation")
        }
        if (slot >= 0) t.recent[slot] = req.data to reply
        reply
    }

    private fun verifySource(src: SourceMeta) {
        val current = Files.readAttributes(src.path, BasicFileAttributes::class.java, NOFOLLOW_LINKS)
        if (!current.isRegularFile || current.size() != src.size ||
            current.lastModifiedTime() != src.mtime || current.fileKey() != src.fileKey ||
            src.path.toRealPath() != src.path
        ) {
            throw FailedOperation(FailureCode.SOURCE_CHANGED)
        }
    }

    private fun cleanup(t: TransferHandle) {
        if (!active.remove(t.id, t)) return
        t.cancelExpiry()
        t.closePeers()
        runCatching { t.channel.close() }
        if (t.phase != K.FILE_DONE) {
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

    private fun inboxTarget(root: File, dir: String, create: Boolean): String {
        val id = inboxId(dir) ?: return dir
        fun exists(name: String): Boolean = Files.exists(File(root, name).toPath(), NOFOLLOW_LINKS)
        if (!create && exists(dir.substringBefore('/'))) return dir
        val layout = K.stateLayout(
            if (exists(K.STATE_CURRENT)) 1 else 0,
            if (exists(K.STATE_LEGACY)) 1 else 0,
        )
        FailureCode.INVALID_DIRECTORY.require(layout != K.STATE_CONFLICT)
        val state = if (layout == K.STATE_COMPATIBLE) K.STATE_LEGACY else K.STATE_CURRENT
        return listOf(state, K.STATE_INBOX, id).joinToString("/")
    }

    private fun resolveDirectory(root: File, dir: String, create: Boolean): Pair<File, File?> {
        if (dir == ".") return root to null
        val delivery = inboxId(dir) != null
        var folder = root
        var createdLeaf: File? = null
        val parts = dir.split('/')
        for ((index, name) in parts.withIndex()) {
            if (!(delivery && index == 0)) {
                FailureCode.INVALID_NAME.require(isValidName(name))
            }
            val next = File(folder, name)
            val nextPath = next.toPath()
            var made = false
            if (delivery && create && !Files.exists(nextPath, NOFOLLOW_LINKS)) {
                if (next.mkdir()) made = true
            }
            if (Files.isSymbolicLink(nextPath) || !Files.isDirectory(nextPath, NOFOLLOW_LINKS)) {
                throw FailedOperation(FailureCode.INVALID_DIRECTORY)
            }
            if (nextPath.toRealPath() != nextPath || !nextPath.startsWith(root.toPath())) {
                throw FailedOperation(FailureCode.INVALID_DIRECTORY)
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
                ?: throw FailedOperation(FailureCode.PRIVATE_WORKSPACE)
            val sharedPrefix = sharedDir.invariantSeparatorsPath.removePrefix("/") + "/"
            FailureCode.PRIVATE_WORKSPACE.require(rawPath.startsWith(sharedPrefix))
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
        for ((_, handle) in snapshot) cancel(handle)
    }

    override fun close() {
        closed.set(true)
        closeAll()
    }

    companion object {
        val TRANSFER_CHUNK = PEER_BLOCK_SIZE
        val TRANSFER_LIMIT = TransferRules.limit
        const val MAX_TRANSFERS = K.FILE_MAX_ACTIVE
        const val CHANNEL_LEASE_MS = 20_000L

        private val UUID_REGEX =
            Regex("^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$")
        private val HEX64_REGEX = Regex("^[a-f0-9]{64}$")
        private val PRIVATE_NAME =
            Regex("^\\.(?:git|ssh|gnupg|aws|npmrc|netrc|env(?:\\..+)?)$", RegexOption.IGNORE_CASE)
        private val CANDIDATE_REGEX = Regex("^a=candidate:", RegexOption.MULTILINE)
        private val SRFLX_REGEX = Regex("^a=candidate:.* typ srflx\\b", RegexOption.MULTILINE)
        private val RELAY_REGEX = Regex("^a=candidate:.* typ relay\\b", RegexOption.MULTILINE)

        private fun inboxId(dir: String): String? {
            val parts = dir.split('/')
            return parts.getOrNull(2)?.takeIf {
                parts.size == 3 && parts[0] in listOf(K.STATE_CURRENT, K.STATE_LEGACY) &&
                    parts[1] == K.STATE_INBOX && UUID_REGEX.matches(it)
            }
        }

        internal fun isValidName(name: String): Boolean =
            name.isNotEmpty() && name.length <= 255 && name != "." && name != ".." &&
                !PRIVATE_NAME.matches(name) && !name.equals(K.STATE_CURRENT, true) &&
                !name.equals(K.STATE_LEGACY, true) && name.none { it in "/\\:" || it.isISOControl() }

        private fun ByteArray.toHex(): String = joinToString("") { "%02x".format(it) }

        private fun unwrap(error: Throwable?): Throwable? =
            if (error is CompletionException && error.cause != null) error.cause else error

        private fun <T> failedFuture(error: Throwable): CompletableFuture<T> =
            CompletableFuture<T>().apply { completeExceptionally(error) }
    }
}
