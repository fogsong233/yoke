package fogsong.yoke.surface

import fogsong.yoke.core.json
import fogsong.yoke.runtime.http

import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CopyOnWriteArrayList
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class PeerProtocolTest {
    private class ManualScheduler : PeerScheduler {
        data class Task(val at: Long, val action: () -> Unit, var cancelled: Boolean = false)

        var now = 0L
        private val tasks = mutableListOf<Task>()

        override fun schedule(delayMs: Long, action: () -> Unit): PeerCancellable {
            val task = Task(now + delayMs.coerceAtLeast(0L), action)
            tasks.add(task)
            return object : PeerCancellable {
                override fun cancel() {
                    task.cancelled = true
                }
            }
        }

        fun advance(ms: Long) {
            val target = now + ms
            while (true) {
                val next = tasks.filter { !it.cancelled && it.at <= target }.minByOrNull { it.at } ?: break
                tasks.remove(next)
                now = next.at
                next.action()
            }
            now = target
        }
    }

    private class FakeDataChannel(
        override val label: String,
        override var state: PeerDataChannel.State = PeerDataChannel.State.CONNECTING,
    ) : PeerDataChannel {
        override var bufferedAmount: Long = 0L
        val sentFrames = CopyOnWriteArrayList<ByteArray>()
        var closed = false
        private var listener: PeerDataChannel.Listener? = null

        override fun send(data: ByteArray): Boolean {
            if (closed || state != PeerDataChannel.State.OPEN) return false
            sentFrames.add(data.copyOf())
            return true
        }

        override fun close() {
            if (closed) return
            closed = true
            state = PeerDataChannel.State.CLOSED
            listener?.onStateChange()
        }

        override fun setListener(listener: PeerDataChannel.Listener?) {
            this.listener = listener
        }

        fun open() {
            state = PeerDataChannel.State.OPEN
            listener?.onStateChange()
        }

        fun deliver(data: ByteArray, binary: Boolean = true) {
            listener?.onMessage(data, binary)
        }
    }

    private class FakePeerConnection(
        val route: PeerRoute,
        val servers: List<PeerIceServer>,
        override val hasVideoTrack: Boolean,
        override val hasAudioTrack: Boolean,
    ) : PeerConnectionAdapter {
        override var localSdp: String? = null
        override var iceGatheringState = PeerConnectionAdapter.IceGatheringState.NEW
        override var iceConnectionState = PeerConnectionAdapter.IceConnectionState.NEW
        var currentListener: PeerConnectionAdapter.Listener? = null
        var streaming = false
        override fun setMediaActive(enabled: Boolean) { streaming = enabled }
        var createdControl: FakeDataChannel? = null
        var controlNegotiated = false
        var controlId = -1
        var controlOrdered = false
        var acceptedAnswer: String? = null
        var acceptedOffer: String? = null
        var lastProfile: PeerVideoProfile? = null
        var closed = false
        var offerSdp = "v=0\r\na=fingerprint:sha-256 AA:BB\r\n"
        var answerSdp = "v=0\r\na=fingerprint:sha-256 EE:FF\r\n"

        override fun setListener(listener: PeerConnectionAdapter.Listener?) {
            this.currentListener = listener
        }

        override fun createDataChannel(label: String, negotiated: Boolean, id: Int, ordered: Boolean): PeerDataChannel {
            val dc = FakeDataChannel(label)
            if (label == PEER_CONTROL_LABEL) {
                createdControl = dc
                controlNegotiated = negotiated
                controlId = id
                controlOrdered = ordered
            }
            return dc
        }

        override fun createOffer(): CompletableFuture<String> = CompletableFuture.completedFuture(offerSdp)

        override fun setLocalDescriptionOffer(sdp: String): CompletableFuture<Unit> {
            localSdp = sdp
            return CompletableFuture.completedFuture(Unit)
        }

        override fun setRemoteDescriptionAnswer(sdp: String): CompletableFuture<Unit> {
            acceptedAnswer = sdp
            return CompletableFuture.completedFuture(Unit)
        }

        override fun setRemoteDescriptionOffer(sdp: String): CompletableFuture<Unit> {
            acceptedOffer = sdp
            return CompletableFuture.completedFuture(Unit)
        }

        override fun createAnswer(): CompletableFuture<String> = CompletableFuture.completedFuture(answerSdp)

        override fun setLocalDescriptionAnswer(sdp: String): CompletableFuture<Unit> {
            localSdp = sdp
            return CompletableFuture.completedFuture(Unit)
        }

        override fun applyVideoProfile(profile: PeerVideoProfile) {
            lastProfile = profile
        }

        override fun close() {
            closed = true
        }

        fun emitCandidate(candidateLine: String) {
            localSdp = (localSdp ?: "") + candidateLine + "\r\n"
            currentListener?.onIceCandidate()
        }

        fun setGathering(state: PeerConnectionAdapter.IceGatheringState) {
            iceGatheringState = state
            currentListener?.onIceGatheringChange(state)
        }

        fun setConnection(state: PeerConnectionAdapter.IceConnectionState) {
            iceConnectionState = state
            currentListener?.onIceConnectionChange(state)
        }
    }

    private class FakePeerFactory(
        var audioAvailable: Boolean = false,
    ) : PeerConnectionFactoryAdapter {
        val created = mutableListOf<FakePeerConnection>()
        var lastGlobalProfile: PeerVideoProfile? = null
        var closed = false

        override fun createConnection(
            route: PeerRoute,
            servers: List<PeerIceServer>,
            media: PeerMediaMode?,
            surfaceId: String?,
            audioEnabled: Boolean,
        ): PeerConnectionAdapter {
            val pc = FakePeerConnection(
                route = route,
                servers = servers,
                hasVideoTrack = media != null,
                hasAudioTrack = media == PeerMediaMode.AV && audioEnabled,
            )
            created.add(pc)
            return pc
        }

        override fun updateVideoProfile(profile: PeerVideoProfile) {
            lastGlobalProfile = profile
        }

        override fun isAudioStreamingAvailable(): Boolean = audioAvailable

        override fun close() {
            closed = true
        }
    }

    private fun blockHeader(offset: Long, length: Int, tag: String? = null): ByteArray {
        val size = if (tag != null) 72 else 8
        return ByteArray(size).apply {
            val buf = ByteBuffer.wrap(this).order(ByteOrder.BIG_ENDIAN)
            buf.putInt((offset and 0xFFFF_FFFFL).toInt())
            buf.putInt(length)
            if (tag != null) buf.put(tag.toByteArray(Charsets.US_ASCII))
        }
    }

    private fun browserOwner(ch: Char = 'a') = PeerOwner(PeerOwner.Kind.BROWSER, ch.toString().repeat(64))

    @Test fun peerOwnerRequiresExplicitKindAndId() {
        val owner = browserOwner()
        assertEquals(owner, PeerOwner.browser(json("owner" to owner.wire())))
        for (raw in listOf(
            owner.id,
            json("kind" to "other", "id" to owner.id),
            json("kind" to "browser", "id" to "abc"),
            json("kind" to "browser", "id" to owner.id, "extra" to 1),
        )) {
            assertThrows(IllegalArgumentException::class.java) { PeerOwner.parse(json("owner" to raw)) }
        }
    }

    @Test fun peerPacketCodecMatchesServerByteFormat() {
        val header = json("type" to "surface_overlay", "label" to "点击😀")
        val payload = byteArrayOf(1, 2, 3, 4, 5)
        val encoded = requireNotNull(PeerPacketCodec.encode(header, payload))
        val jsonLen = ByteBuffer.wrap(encoded, 0, 4).order(ByteOrder.BIG_ENDIAN).int
        assertEquals(header.toString().toByteArray(Charsets.UTF_8).size, jsonLen)
        assertEquals(4 + jsonLen + payload.size, encoded.size)

        val decoded = PeerPacketCodec.decode(0L, encoded)
        assertEquals(header.toString(), decoded.header)
        assertArrayEquals(payload, decoded.payload)

        // JSON-only packet
        val onlyJson = requireNotNull(PeerPacketCodec.encode(json("type" to "surface_human_input")))
        val decodedJson = PeerPacketCodec.decode(0L, onlyJson)
        assertNull(decodedJson.payload)
        assertEquals("surface_human_input", JSONObject(decodedJson.header).getString("type"))

        // Rejects oversized packets, nonzero offset, bad boundary, short buffers
        assertNull(PeerPacketCodec.encode(json("x" to "a".repeat(PEER_BLOCK_SIZE))))
        assertThrows(IllegalArgumentException::class.java) { PeerPacketCodec.decode(1L, encoded) }
        assertThrows(IllegalArgumentException::class.java) { PeerPacketCodec.decode(0L, byteArrayOf(0, 0, 0, 1)) }
        assertThrows(IllegalArgumentException::class.java) { PeerPacketCodec.decode(0L, byteArrayOf(0, 0, 0, 0, 65)) }
        assertThrows(IllegalArgumentException::class.java) { PeerPacketCodec.decode(0L, byteArrayOf(0, 0, 0, 99, 65)) }
    }

    @Test fun blockChannelFragmentsReassemblesEchoesAndSupportsFullDuplex() {
        val scheduler = ManualScheduler()
        val dc = FakeDataChannel("11111111-1111-4111-8111-111111111111", PeerDataChannel.State.OPEN)
        val received = mutableListOf<PeerBlock>()
        var closed = false
        val channel = PeerBlockChannel(
            dc = dc,
            scheduler = scheduler,
            ended = { closed = true },
            onBlock = { block ->
                received.add(block)
                CompletableFuture.completedFuture(PeerBlock(block.offset, ByteArray(0)))
            },
        )

        // Outbound 40KB block -> 1 header (8 bytes BE) + 3 chunks (16KB, 16KB, 8KB).
        val large = ByteArray(40 * 1024) { (it and 0xFF).toByte() }
        assertTrue(channel.sendBlock(PeerBlock(0L, large)))
        assertEquals(4, dc.sentFrames.size)
        assertEquals(8, dc.sentFrames[0].size)
        val hdr = ByteBuffer.wrap(dc.sentFrames[0]).order(ByteOrder.BIG_ENDIAN)
        assertEquals(0, hdr.int)
        assertEquals(large.size, hdr.int)
        assertEquals(16 * 1024, dc.sentFrames[1].size)
        assertEquals(16 * 1024, dc.sentFrames[2].size)
        assertEquals(8 * 1024, dc.sentFrames[3].size)

        // Unsolicited empty ACK from peer's receivePeerPacket is ignored safely.
        dc.sentFrames.clear()
        dc.deliver(blockHeader(0L, 0))
        assertFalse(closed)
        assertTrue(dc.sentFrames.isEmpty())

        // Inbound multi-chunk peer packet -> decoded and answered with empty block.
        val inboundPacket = requireNotNull(PeerPacketCodec.encode(json("type" to "surface_human_input", "ok" to true)))
        val split = inboundPacket.size / 2
        dc.deliver(blockHeader(0L, inboundPacket.size))
        dc.deliver(inboundPacket.copyOfRange(0, split))
        dc.deliver(inboundPacket.copyOfRange(split, inboundPacket.size))
        assertEquals(1, received.size)
        assertArrayEquals(inboundPacket, received[0].data)
        assertEquals(1, dc.sentFrames.size)
        assertArrayEquals(blockHeader(0L, 0), dc.sentFrames[0])

        // Echo block (offset = 0xFFFFFFFF).
        dc.sentFrames.clear()
        val echoPayload = byteArrayOf(9, 8, 7, 6)
        dc.deliver(blockHeader(PEER_ECHO, echoPayload.size))
        dc.deliver(echoPayload)
        assertEquals(2, dc.sentFrames.size)
        assertArrayEquals(blockHeader(PEER_ECHO, echoPayload.size), dc.sentFrames[0])
        assertArrayEquals(echoPayload, dc.sentFrames[1])

        // Outbound sendPacket with binary payload while channel remains open.
        dc.sentFrames.clear()
        val overlayJson = json("type" to "surface_overlay", "action" to "tap")
        assertTrue(channel.sendPacket(overlayJson))
        assertEquals(2, dc.sentFrames.size)
        val decoded = PeerPacketCodec.decode(0L, dc.sentFrames[1])
        assertEquals(overlayJson.toString(), decoded.header)

        // Unidirectional notification frame (peerNotifyOffset = 0xfffffffe): no 8-byte receipt!
        val notifyReceived = mutableListOf<PeerBlock>()
        val notifyDc = FakeDataChannel("44444444-4444-4444-8444-444444444444", PeerDataChannel.State.OPEN)
        var notifyClosed = false
        PeerBlockChannel(
            dc = notifyDc,
            scheduler = scheduler,
            ended = { notifyClosed = true },
            onNotify = { notifyReceived.add(it) },
        )
        val notifyPacket = requireNotNull(PeerPacketCodec.encode(json("type" to "surface_human_input", "leaseId" to "l1")))
        notifyDc.deliver(blockHeader(PEER_NOTIFY_OFFSET, notifyPacket.size))
        notifyDc.deliver(notifyPacket)
        assertFalse(notifyClosed)
        assertEquals(1, notifyReceived.size)
        assertTrue("peerNotifyOffset must not send an 8-byte receipt", notifyDc.sentFrames.isEmpty())
        val decodedNotify = PeerPacketCodec.decode(PEER_NOTIFY_OFFSET, notifyReceived[0].data)
        assertEquals("surface_human_input", JSONObject(decodedNotify.header).getString("type"))

        // Non-binary frame closes the channel.
        dc.deliver(byteArrayOf(1, 2, 3), binary = false)
        assertTrue(closed)
    }

    @Test fun sendsFourOrderedRequestsBeforeWaitingForTheFirstReceiptAndBoundsTheWindow() {
        val scheduler = ManualScheduler()
        val dc = FakeDataChannel("window", PeerDataChannel.State.OPEN)
        val sender = PeerBlockChannel(dc, scheduler, {})
        val blocks = List(PEER_TRANSFER_WINDOW) { PeerBlock(it.toLong(), ByteArray(0)) }
        val responses = sender.exchangeWindow(blocks)
        assertEquals(4, dc.sentFrames.size)
        assertFalse(responses.isDone)
        blocks.forEach { dc.deliver(blockHeader(it.offset, 0)) }
        assertEquals(blocks, responses.get())
        assertThrows(IllegalArgumentException::class.java) { sender.exchangeWindow(blocks + blocks) }
        sender.close()
    }

    @Test fun handlesAWindowInOrderWhenTheFirstDiskWriteIsDelayed() {
        val scheduler = ManualScheduler()
        val dc = FakeDataChannel("window", PeerDataChannel.State.OPEN)
        val first = CompletableFuture<PeerBlock>()
        val received = mutableListOf<Long>()
        val receiver = PeerBlockChannel(dc, scheduler, {}, onBlock = { req ->
            received.add(req.offset)
            if (req.offset == 0L) first else CompletableFuture.completedFuture(PeerBlock(req.offset, ByteArray(0)))
        })
        repeat(4) {
            dc.deliver(blockHeader(it.toLong(), 1))
            dc.deliver(byteArrayOf(it.toByte()))
        }
        assertEquals(listOf(0L), received)
        first.complete(PeerBlock(0L, ByteArray(0)))
        assertEquals(listOf(0L, 1L, 2L, 3L), received)
        assertEquals(4, dc.sentFrames.size)
        receiver.close()
    }

    @Test fun slowWindowAdvancesWithEveryReceiptAndExpiresOnlyWhenStalled() {
        val scheduler = ManualScheduler()
        val dc = FakeDataChannel("slow", PeerDataChannel.State.OPEN)
        val sender = PeerBlockChannel(dc, scheduler, {})
        val blocks = List(PEER_TRANSFER_WINDOW) { PeerBlock(it.toLong(), ByteArray(0)) }
        val completed = sender.exchangeWindow(blocks)
        blocks.forEach {
            scheduler.advance(2_100)
            assertTrue(sender.available)
            dc.deliver(blockHeader(it.offset, 0))
        }
        assertEquals(blocks, completed.get())
        val stalled = sender.exchangeWindow(blocks)
        scheduler.advance(2_100)
        dc.deliver(blockHeader(0, 0))
        scheduler.advance(6_999)
        assertFalse(stalled.isDone)
        scheduler.advance(1)
        assertTrue(stalled.isCompletedExceptionally)
        assertFalse(sender.available)
    }

    @Test fun blockChannelRejectsInvalidHeaderAndOversizedFrame() {
        val scheduler = ManualScheduler()
        val dc = FakeDataChannel("22222222-2222-4222-8222-222222222222", PeerDataChannel.State.OPEN)
        var closed = false
        PeerBlockChannel(dc, scheduler, ended = { closed = true })
        // 5-byte header is invalid (must be 8 or 72).
        dc.deliver(byteArrayOf(0, 0, 0, 0, 1))
        assertTrue(closed)

        val dc2 = FakeDataChannel("33333333-3333-4333-8333-333333333333", PeerDataChannel.State.OPEN)
        var closed2 = false
        PeerBlockChannel(dc2, scheduler, ended = { closed2 = true })
        dc2.deliver(blockHeader(0L, PEER_BLOCK_SIZE + 1))
        assertTrue(closed2)
    }

    @Test fun videoProfileScalesToEvenDimensionsForPortraitAndLandscape() {
        val (pw, ph) = PeerVideoProfile.DIRECT.scaledSize(1080, 2400)
        assertEquals(0, pw % 2)
        assertEquals(0, ph % 2)
        assertTrue(pw <= 1080 && ph <= 1920)

        val (lw, lh) = PeerVideoProfile.DIRECT.scaledSize(2400, 1080)
        assertEquals(0, lw % 2)
        assertEquals(0, lh % 2)
        assertTrue(lw <= 1920 && lh <= 1080)

        val (rw, rh) = PeerVideoProfile.RELAY.scaledSize(1080, 2400)
        assertEquals(0, rw % 2)
        assertEquals(0, rh % 2)
        assertTrue(rw <= 720 && rh <= 1280)
        assertTrue(PeerVideoProfile.RELAY.maxFps < PeerVideoProfile.DIRECT.maxFps)
        assertTrue(PeerVideoProfile.RELAY.maxBitrateBps < PeerVideoProfile.DIRECT.maxBitrateBps)
        assertEquals(60, PeerVideoProfile.DIRECT.maxFps)
        assertEquals(10_000_000, PeerVideoProfile.DIRECT.maxBitrateBps)
        assertEquals(45, PeerVideoProfile.RELAY.maxFps)
        assertEquals(4_000_000, PeerVideoProfile.RELAY.maxBitrateBps)
    }

    @Test fun iceGatheringFollowsDirectAndRelayRulesAndGraceTimer() {
        val scheduler = ManualScheduler()
        val pc = FakePeerConnection(PeerRoute.DIRECT, emptyList(), hasVideoTrack = true, hasAudioTrack = false)
        var ended = false
        val link = PeerMultiplexLink(pc, UUID.randomUUID().toString(), browserOwner(), PeerRoute.DIRECT,
            PeerMediaMode.VIDEO, SCREEN_ID, scheduler) { ended = true }

        // Control channel must be negotiated id=0 ordered=true labeled peer-pool-v1.
        assertTrue(link.available)
        assertTrue(pc.controlNegotiated)
        assertEquals(0, pc.controlId)
        assertTrue(pc.controlOrdered)

        // Direct offer settles 200ms after srflx candidate.
        val offerFuture = link.createOfferAndGather()
        assertFalse(offerFuture.isDone)
        pc.emitCandidate("a=candidate:1 1 UDP 2122260223 192.168.1.2 5000 typ host")
        assertFalse(offerFuture.isDone)
        pc.emitCandidate("a=candidate:2 1 UDP 1686052607 1.2.3.4 5000 typ srflx raddr 192.168.1.2 rport 5000")
        scheduler.advance(199)
        assertFalse(offerFuture.isDone)
        scheduler.advance(1)
        assertTrue(offerFuture.isDone)
        assertTrue(offerFuture.get().contains("typ srflx"))

        // Accept waits for control channel OPEN.
        val acceptFuture = link.accept("v=0\r\na=fingerprint:sha-256 CC:DD\r\n")
        assertFalse(acceptFuture.isDone)
        pc.createdControl!!.open()
        assertTrue(acceptFuture.isDone)

        // DISCONNECTED waits 2000ms before closing; reconnecting cancels it.
        pc.setConnection(PeerConnectionAdapter.IceConnectionState.DISCONNECTED)
        scheduler.advance(1999)
        assertFalse(ended)
        pc.setConnection(PeerConnectionAdapter.IceConnectionState.CONNECTED)
        scheduler.advance(500)
        assertFalse(ended)

        // FAILED closes immediately.
        pc.setConnection(PeerConnectionAdapter.IceConnectionState.FAILED)
        assertTrue(ended)
        assertTrue(pc.closed)
    }

    @Test fun relayOfferRequiresTurnServersAndRelayCandidate() {
        val scheduler = ManualScheduler()
        val factory = FakePeerFactory()
        val pool = AndroidPeerPool(factory, scheduler)
        val linkId = UUID.randomUUID().toString()
        val owner = browserOwner()

        // Relay without servers fails immediately.
        val noServers = pool.handleCommand(owner, json("op" to "offer", "link" to linkId, "route" to "relay", "servers" to JSONArray()))
        assertTrue(noServers.isCompletedExceptionally)

        // Relay with TURN server but only host candidate returns { op: "lost" }.
        val relayServers = JSONArray().put(json("urls" to JSONArray().put("turn:turn.example:3478")))
        val offerFuture = pool.handleCommand(owner, json(
            "op" to "offer", "link" to linkId, "route" to "relay", "servers" to relayServers,
            "media" to "video", "surfaceId" to SCREEN_ID,
        ))
        val pc = factory.created.single()
        pc.emitCandidate("a=candidate:1 1 UDP 2122260223 192.168.1.2 5000 typ host")
        scheduler.advance(PEER_RELAY_ICE_TIMEOUT_MS)
        assertEquals("lost", offerFuture.get().getString("op"))
        assertTrue(pc.closed)
        assertFalse(pool.hasAnyPeers())
    }

    @Test fun fallbackImageOnlyReachesBoundDataChannel() {
        val factory = FakePeerFactory(audioAvailable = false)
        val pool = AndroidPeerPool(factory = factory, scheduler = ManualScheduler(),
            audioEnabled = { false }, onPeerInput = { _, _ -> })
        val owner = browserOwner()
        val link = UUID.randomUUID().toString()
        val label = UUID.randomUUID().toString()
        val offer = pool.handleCommand(owner, json("op" to "offer", "link" to link,
            "route" to "direct", "servers" to JSONArray()))
        val pc = factory.created.single()
        pc.emitCandidate("a=candidate:1 1 UDP 1 1.2.3.4 5000 typ host")
        pc.setGathering(PeerConnectionAdapter.IceGatheringState.COMPLETE)
        assertEquals("description", offer.get().getString("op"))
        val channel = FakeDataChannel(label, PeerDataChannel.State.OPEN)
        pc.currentListener!!.onDataChannel(channel)
        val header = json("type" to "surface_frame", "hostId" to "phone")
        val bytes = byteArrayOf(5, 6, 7)
        pool.sendFallbackFrame(header, bytes)
        assertTrue(channel.sentFrames.isEmpty())
        pool.bindSurfacePeers(listOf(PeerBinding(owner, link, label)))
        pool.sendFallbackFrame(header, bytes)
        assertEquals(2, channel.sentFrames.size)
        val decoded = PeerPacketCodec.decode(0L, channel.sentFrames.last())
        assertTrue(bytes.contentEquals(decoded.payload))
        pool.bindSurfacePeers(emptyList())
        pool.sendFallbackFrame(header, bytes)
        assertEquals(2, channel.sentFrames.size)
        pool.close()
    }

    @Test fun poolHandlesAudioDegradationProfileAdaptationOwnerIsolationAndCleanup() {
        val scheduler = ManualScheduler()
        val factory = FakePeerFactory(audioAvailable = false)
        val inputs = mutableListOf<Pair<PeerBinding, JSONObject>>()
        val pool = AndroidPeerPool(
            factory = factory,
            scheduler = scheduler,
            audioEnabled = { true },
            onPeerInput = { binding, packet -> inputs.add(binding to packet) },
        )
        val ownerA = browserOwner('a')
        val ownerB = browserOwner('b')
        val linkDirect = UUID.randomUUID().toString()
        val linkRelay = UUID.randomUUID().toString()
        val channelId = UUID.randomUUID().toString()

        // Offer with media=av degrades to video-only when audioAvailable=false.
        val f1 = pool.handleCommand(ownerA, json(
            "op" to "offer", "link" to linkDirect, "route" to "direct", "servers" to JSONArray(),
            "media" to "av", "surfaceId" to SCREEN_ID,
        ))
        val pc1 = factory.created[0]
        assertTrue(pc1.hasVideoTrack)
        assertFalse(pc1.hasAudioTrack)
        assertFalse(pc1.streaming)
        assertFalse(pool.hasActiveMediaPeers())
        assertNull(factory.lastGlobalProfile)
        pc1.emitCandidate("a=candidate:1 1 UDP 1 1.2.3.4 5000 typ host")
        pc1.setGathering(PeerConnectionAdapter.IceGatheringState.COMPLETE)
        assertEquals("description", f1.get().getString("op"))

        // Another owner cannot accept or drop ownerA's link.
        assertEquals("lost", pool.handleCommand(ownerB, json("op" to "accept", "link" to linkDirect, "sdp" to "v=0\r\na=fingerprint:sha-256 11:22\r\n")).get().getString("op"))
        pool.handleCommand(ownerB, json("op" to "drop", "link" to linkDirect)).get()
        assertFalse(pc1.closed)

        // Incoming DataChannel buffered before bindSurfacePeers delivers packets once bound.
        val incomingDc = FakeDataChannel(channelId, PeerDataChannel.State.OPEN)
        pc1.currentListener!!.onDataChannel(incomingDc)
        val binding = PeerBinding(ownerA, linkDirect, channelId)
        pool.bindSurfacePeers(listOf(binding))
        assertTrue(pool.isPeerBound(ownerA, linkDirect, channelId))
        assertTrue(pc1.streaming)
        assertEquals(PeerVideoProfile.DIRECT, factory.lastGlobalProfile)

        val inputJson = json("type" to "surface_human_input", "hostId" to "android-1", "surfaceId" to SCREEN_ID, "leaseId" to "l1")
        val packetBytes = requireNotNull(PeerPacketCodec.encode(inputJson))
        incomingDc.deliver(blockHeader(0L, packetBytes.size))
        incomingDc.deliver(packetBytes)
        assertEquals(1, inputs.size)
        assertEquals(binding, inputs[0].first)
        assertEquals("surface_human_input", inputs[0].second.getString("type"))

        // A speculative TURN offer cannot see the current projection or affect its bitrate.
        val relayServers = JSONArray().put(json("urls" to JSONArray().put("turn:turn.example:3478")))
        pool.handleCommand(ownerB, json(
            "op" to "offer", "link" to linkRelay, "route" to "relay", "servers" to relayServers,
            "media" to "video", "surfaceId" to SCREEN_ID,
        ))
        val pc2 = factory.created.last()
        assertFalse(pc2.streaming)
        assertEquals(PeerVideoProfile.DIRECT, factory.lastGlobalProfile)
        val second = PeerBinding(ownerB, linkRelay, UUID.randomUUID().toString())
        pool.bindSurfacePeers(listOf(binding, second))
        assertTrue(pc2.streaming)
        assertEquals(PeerVideoProfile.RELAY, factory.lastGlobalProfile)
        assertEquals(PeerVideoProfile.RELAY, pc1.lastProfile)

        // Dropping relay peer restores DIRECT profile.
        pool.handleCommand(ownerB, json("op" to "drop", "link" to linkRelay)).get()
        assertEquals(PeerVideoProfile.DIRECT, factory.lastGlobalProfile)
        assertEquals(PeerVideoProfile.DIRECT, pc1.lastProfile)
        pool.bindSurfacePeers(emptyList())
        assertFalse(pc1.streaming)
        assertFalse(pool.hasActiveMediaPeers())

        // closeAll drops everything and clears bindings.
        pool.closeAll()
        assertTrue(pc1.closed)
        assertFalse(pool.hasActiveMediaPeers())
        assertFalse(pool.isPeerBound(ownerA, linkDirect, channelId))
    }

    @Test fun parsesValidAndRejectsInvalidPeerCommandsAndBindings() {
        val validUuid = UUID.randomUUID().toString()
        val offer = PeerPoolCommand.parse(json(
            "op" to "offer", "link" to validUuid, "route" to "direct",
            "servers" to JSONArray().put(json("urls" to JSONArray().put("stun:stun.example:3478"))),
            "media" to "av", "surfaceId" to SCREEN_ID,
        )) as PeerPoolCommand.Offer
        assertEquals(PeerMediaMode.AV, offer.media)
        assertEquals(SCREEN_ID, offer.surfaceId)

        assertThrows(IllegalArgumentException::class.java) {
            PeerPoolCommand.parse(json("op" to "offer", "link" to "bad-id", "route" to "direct"))
        }
        assertThrows(IllegalArgumentException::class.java) {
            PeerPoolCommand.parse(json("op" to "offer", "link" to validUuid, "route" to "direct", "media" to "audio"))
        }
        assertThrows(IllegalArgumentException::class.java) {
            PeerPoolCommand.parse(json("op" to "offer", "link" to validUuid, "route" to "direct",
                "servers" to JSONArray().put(json("urls" to JSONArray().put("http://evil")))))
        }
        assertThrows(IllegalArgumentException::class.java) {
            PeerBinding.parseList(JSONArray().put(json(
                "owner" to PeerOwner(PeerOwner.Kind.DEVICE, "a".repeat(64)).wire(),
                "link" to validUuid, "channel" to validUuid,
            )))
        }
    }

    @Test fun poolSupportsDeviceAnswerAndBlockChannelsWithoutSwallowingOffsetZeroReads() {
        val scheduler = ManualScheduler()
        val factory = FakePeerFactory()
        val pool = AndroidPeerPool(factory, scheduler)
        val owner = PeerOwner(PeerOwner.Kind.DEVICE, "d".repeat(64))
        val linkId = UUID.randomUUID().toString()
        val channelId = UUID.randomUUID().toString()

        val answerFuture = pool.handleCommand(
            owner,
            json(
                "op" to "answer",
                "link" to linkId,
                "route" to "direct",
                "sdp" to "v=0\r\na=fingerprint:sha-256 11:22\r\n",
                "servers" to JSONArray(),
            ),
        )
        val pc = factory.created.single()
        assertEquals("v=0\r\na=fingerprint:sha-256 11:22\r\n", pc.acceptedOffer)
        pc.emitCandidate("a=candidate:1 1 UDP 1 1.2.3.4 5000 typ host")
        pc.setGathering(PeerConnectionAdapter.IceGatheringState.COMPLETE)
        assertEquals("description", answerFuture.get().getString("op"))
        pc.createdControl!!.open()

        val link = requireNotNull(pool.getLink(owner, linkId))
        val requestedOffsets = mutableListOf<Long>()
        val boundFuture = link.listenBlocks(channelId, onBlock = { block ->
            requestedOffsets.add(block.offset)
            CompletableFuture.completedFuture(PeerBlock(block.offset, byteArrayOf(42, 43), "a".repeat(64)))
        })
        assertFalse(boundFuture.isDone)
        val incoming = FakeDataChannel(channelId, PeerDataChannel.State.OPEN)
        pc.currentListener!!.onDataChannel(incoming)
        assertTrue(boundFuture.isDone)

        // Offset-0 empty read request MUST reach onBlock (not be swallowed as a surface ACK!).
        incoming.deliver(blockHeader(0L, 0))
        assertEquals(listOf(0L), requestedOffsets)
        assertEquals(2, incoming.sentFrames.size)
        assertEquals(72, incoming.sentFrames[0].size)
        assertArrayEquals(byteArrayOf(42, 43), incoming.sentFrames[1])

        // Reusing the same channel id must fail.
        val duplicate = link.listenBlocks(channelId, onBlock = { CompletableFuture.completedFuture(it) })
        assertTrue(duplicate.isCompletedExceptionally)
        pool.close()
    }
}
