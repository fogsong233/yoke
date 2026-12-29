package fogsong.yoke.runtime

import fogsong.yoke.core.json
import fogsong.yoke.core.CodedFailure
import fogsong.yoke.core.FailureCode
import fogsong.yoke.surface.AndroidPeerPool
import fogsong.yoke.surface.PEER_BLOCK_SIZE
import fogsong.yoke.surface.PEER_CONTROL_LABEL
import fogsong.yoke.surface.PeerBlock
import fogsong.yoke.surface.PeerCancellable
import fogsong.yoke.surface.PeerConnectionAdapter
import fogsong.yoke.surface.PeerConnectionFactoryAdapter
import fogsong.yoke.surface.PeerDataChannel
import fogsong.yoke.surface.PeerIceServer
import fogsong.yoke.surface.PeerMediaMode
import fogsong.yoke.surface.PeerRoute
import fogsong.yoke.surface.PeerScheduler
import fogsong.yoke.surface.PeerVideoProfile
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.file.Files
import java.security.MessageDigest
import java.util.Base64
import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class AndroidTransfersTest {
    @get:Rule val temp = TemporaryFolder()

    private class ManualScheduler : PeerScheduler {
        data class Task(val at: Long, val action: () -> Unit, var cancelled: Boolean = false)
        var now = 0L
        private val tasks = mutableListOf<Task>()

        override fun schedule(delayMs: Long, action: () -> Unit): PeerCancellable {
            val task = Task(now + delayMs.coerceAtLeast(0L), action)
            synchronized(tasks) { tasks.add(task) }
            return object : PeerCancellable {
                override fun cancel() { task.cancelled = true }
            }
        }

        fun advance(ms: Long) {
            val target = now + ms
            while (true) {
                val next = synchronized(tasks) {
                    tasks.filter { !it.cancelled && it.at <= target }.minByOrNull { it.at }
                        ?.also { tasks.remove(it) }
                } ?: break
                now = next.at
                next.action()
            }
            now = target
        }
    }

    private class MemoryDataChannel(
        override val label: String,
        override var state: PeerDataChannel.State = PeerDataChannel.State.OPEN,
    ) : PeerDataChannel {
        override var bufferedAmount: Long = 0L
        val sentFrames = CopyOnWriteArrayList<ByteArray>()
        var closed = false
        var onSend: ((ByteArray) -> Unit)? = null
        private var listener: PeerDataChannel.Listener? = null

        override fun send(data: ByteArray): Boolean {
            if (closed || state != PeerDataChannel.State.OPEN) return false
            val copy = data.copyOf()
            sentFrames.add(copy)
            onSend?.invoke(copy)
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

        fun deliver(data: ByteArray) {
            listener?.onMessage(data, true)
        }
    }

    private class MemoryPeerConnection(
        val route: PeerRoute,
    ) : PeerConnectionAdapter {
        override var localSdp: String? = null
        override var iceGatheringState = PeerConnectionAdapter.IceGatheringState.COMPLETE
        override var iceConnectionState = PeerConnectionAdapter.IceConnectionState.CONNECTED
        override val hasVideoTrack = false
        override val hasAudioTrack = false
        var currentListener: PeerConnectionAdapter.Listener? = null
        val createdChannels = mutableMapOf<String, MemoryDataChannel>()
        var closed = false

        override fun setListener(listener: PeerConnectionAdapter.Listener?) {
            this.currentListener = listener
        }

        override fun createDataChannel(label: String, negotiated: Boolean, id: Int, ordered: Boolean): PeerDataChannel =
            MemoryDataChannel(label, PeerDataChannel.State.OPEN).also { createdChannels[label] = it }

        override fun createOffer(): CompletableFuture<String> =
            CompletableFuture.completedFuture("v=0\r\na=fingerprint:sha-256 AA:BB\r\na=candidate:1 1 UDP 1 1.2.3.4 5000 typ host\r\n")

        override fun setLocalDescriptionOffer(sdp: String): CompletableFuture<Unit> {
            localSdp = sdp
            return CompletableFuture.completedFuture(Unit)
        }

        override fun setRemoteDescriptionAnswer(sdp: String): CompletableFuture<Unit> =
            CompletableFuture.completedFuture(Unit)

        override fun setRemoteDescriptionOffer(sdp: String): CompletableFuture<Unit> =
            CompletableFuture.completedFuture(Unit)

        override fun createAnswer(): CompletableFuture<String> =
            CompletableFuture.completedFuture("v=0\r\na=fingerprint:sha-256 CC:DD\r\na=candidate:1 1 UDP 1 1.2.3.4 5000 typ host\r\n")

        override fun setLocalDescriptionAnswer(sdp: String): CompletableFuture<Unit> {
            localSdp = sdp
            return CompletableFuture.completedFuture(Unit)
        }

        override fun applyVideoProfile(profile: PeerVideoProfile) = Unit
        override fun close() { closed = true }
    }

    private class MemoryPeerFactory : PeerConnectionFactoryAdapter {
        val connections = mutableListOf<MemoryPeerConnection>()

        override fun createConnection(
            route: PeerRoute,
            servers: List<PeerIceServer>,
            media: PeerMediaMode?,
            surfaceId: String?,
            audioEnabled: Boolean,
        ): PeerConnectionAdapter = MemoryPeerConnection(route).also { connections.add(it) }

        override fun close() { connections.forEach { it.close() } }
    }

    private lateinit var files: File
    private lateinit var storage: File
    private lateinit var workspaces: AndroidWorkspaces
    private lateinit var scheduler: ManualScheduler
    private lateinit var factory: MemoryPeerFactory
    private lateinit var peerPool: AndroidPeerPool
    private lateinit var transfers: AndroidTransfers
    private val executor = Executors.newFixedThreadPool(2)
    private var granted = true

    @Before fun setup() {
        files = temp.newFolder("files").toPath().toRealPath().toFile()
        storage = temp.newFolder("shared").toPath().toRealPath().toFile()
        workspaces = AndroidWorkspaces(files, { storage }, { granted }, { CodexSelection() }, { it(CodexSelection()) })
        scheduler = ManualScheduler()
        factory = MemoryPeerFactory()
        peerPool = AndroidPeerPool(factory, scheduler)
        transfers = AndroidTransfers(workspaces, peerPool, scheduler = scheduler, ioExecutor = executor)
    }

    @After fun tearDown() {
        transfers.close()
        peerPool.close()
        executor.shutdownNow()
    }

    private fun sha256Hex(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

    private fun blockHeader(offset: Long, length: Int, tag: String? = null): ByteArray {
        val size = if (tag != null) 72 else 8
        return ByteArray(size).apply {
            val buf = ByteBuffer.wrap(this).order(ByteOrder.BIG_ENDIAN)
            buf.putInt((offset and 0xFFFF_FFFFL).toInt())
            buf.putInt(length)
            if (tag != null) buf.put(tag.toByteArray(Charsets.US_ASCII))
        }
    }

    @Test fun rejectsOversizedResumedWritesWithoutAdvancingTheCursor() {
        val ws = File(storage, "oversized").apply { mkdir() }
        fun request(q: JSONObject) = transfers.handleTransfer(json("cwd" to ws.absolutePath, "request" to q))
        val writer = request(json("op" to "create", "dir" to ".", "name" to "dest",
            "size" to PEER_BLOCK_SIZE + 2)).getString("id")
        fun write(bytes: Int) = request(json("op" to "write", "id" to writer, "offset" to 0,
            "data" to Base64.getEncoder().encodeToString(ByteArray(bytes)), "resume" to true))
        for (bytes in listOf(PEER_BLOCK_SIZE + 1, PEER_BLOCK_SIZE + 2)) {
            val error = assertThrows(IllegalArgumentException::class.java) { write(bytes) }
            assertEquals("Invalid transfer chunk", error.message)
            assertEquals(FailureCode.INVALID_CHUNK, (error as CodedFailure).code)
        }
        assertEquals(PEER_BLOCK_SIZE, write(PEER_BLOCK_SIZE).getInt("offset"))
        request(json("op" to "cancel", "id" to writer))
        val expired = assertThrows(IllegalStateException::class.java) { write(1) }
        assertEquals(FailureCode.EXPIRED, (expired as CodedFailure).code)
    }

    @Test fun replaysAWholeWindowOnTheSameGrantWithoutHashingOrWritingTwice() {
        val ws = File(storage, "window").apply { mkdir() }
        val payload = ByteArray(PEER_BLOCK_SIZE * 3 + 5) { (it / PEER_BLOCK_SIZE).toByte() }
        File(ws, "source").writeBytes(payload)
        fun request(q: JSONObject) = transfers.handleTransfer(json("cwd" to ws.absolutePath, "request" to q))
        val reader = request(json("op" to "open", "path" to "source")).getString("id")
        val writer = request(json("op" to "create", "dir" to ".", "name" to "dest", "size" to payload.size)).getString("id")
        repeat(2) {
            repeat(4) { i ->
                val offset = i * PEER_BLOCK_SIZE
                val block = request(json("op" to "read", "id" to reader, "offset" to offset, "resume" to true))
                if (i == 3) assertEquals(sha256Hex(payload), block.getString("sha256"))
                val receipt = request(json("op" to "write", "id" to writer, "offset" to offset,
                    "data" to block.getString("data"), "resume" to true))
                assertEquals(minOf(payload.size, offset + PEER_BLOCK_SIZE), receipt.getInt("offset"))
            }
        }
        assertThrows(IllegalStateException::class.java) {
            request(json("op" to "write", "id" to writer, "offset" to 0, "data" to "AQ==", "resume" to true))
        }
        request(json("op" to "commit", "id" to writer, "sha256" to sha256Hex(payload)))
        request(json("op" to "cancel", "id" to reader))
        assertArrayEquals(payload, File(ws, "dest").readBytes())
    }

    @Test fun chunkedRelayTransfersMultiBlockAndZeroByteFilesIntoInboxWithSha256Verification() {
        val ws = File(storage, "proj").apply { mkdir() }
        val payload = ByteArray(PEER_BLOCK_SIZE * 2 + 12345) { ((it * 31) and 0xFF).toByte() }
        File(ws, "bundle.zip").writeBytes(payload)
        val expectedSha = sha256Hex(payload)

        // Open and read in 256 KiB chunks.
        val opened = transfers.handleTransfer(json("cwd" to ws.absolutePath, "request" to json("op" to "open", "path" to "bundle.zip")))
        assertEquals("open", opened.getString("op"))
        assertEquals(payload.size.toLong(), opened.getLong("size"))
        assertTrue(opened.getBoolean("rtc"))
        val readerId = opened.getString("id")

        val inboxDir = ".agent-team/inbox/${UUID.randomUUID()}"
        val created = transfers.handleTransfer(
            json("cwd" to ws.absolutePath, "request" to json("op" to "create", "dir" to inboxDir, "name" to "received.zip", "size" to payload.size)),
        )
        val writerId = created.getString("id")

        var offset = 0
        var finalSha: String? = null
        while (offset < payload.size) {
            val block = transfers.handleTransfer(
                json("cwd" to ws.absolutePath, "request" to json("op" to "read", "id" to readerId, "offset" to offset)),
            )
            val data = block.getString("data")
            val chunk = Base64.getDecoder().decode(data)
            val written = transfers.handleTransfer(
                json("cwd" to ws.absolutePath, "request" to json("op" to "write", "id" to writerId, "offset" to offset, "data" to data)),
            )
            offset += chunk.size
            assertEquals(offset, written.getInt("offset"))
            if (offset == payload.size) finalSha = block.getString("sha256")
            else assertFalse(block.has("sha256"))
        }
        assertEquals(expectedSha, finalSha)

        val committed = transfers.handleTransfer(
            json("cwd" to ws.absolutePath, "request" to json("op" to "commit", "id" to writerId, "sha256" to expectedSha)),
        )
        assertEquals("$inboxDir/received.zip", committed.getString("path"))
        assertEquals(payload.size.toLong(), committed.getLong("size"))
        assertEquals(expectedSha, committed.getString("sha256"))
        assertArrayEquals(payload, File(ws, "$inboxDir/received.zip").readBytes())

        // Zero-byte file open/read and create/commit.
        File(ws, "empty.bin").writeBytes(ByteArray(0))
        val emptyOpen = transfers.handleTransfer(json("cwd" to ws.absolutePath, "request" to json("op" to "open", "path" to "empty.bin")))
        assertEquals(0L, emptyOpen.getLong("size"))
        val emptyRead = transfers.handleTransfer(json("cwd" to ws.absolutePath, "request" to json("op" to "read", "id" to emptyOpen.getString("id"), "offset" to 0)))
        assertEquals("", emptyRead.getString("data"))
        assertEquals(sha256Hex(ByteArray(0)), emptyRead.getString("sha256"))

        val emptyInbox = ".agent-team/inbox/${UUID.randomUUID()}"
        val emptyCreate = transfers.handleTransfer(json("cwd" to ws.absolutePath, "request" to json("op" to "create", "dir" to emptyInbox, "name" to "zero.bin", "size" to 0)))
        val emptyCommit = transfers.handleTransfer(json("cwd" to ws.absolutePath, "request" to json("op" to "commit", "id" to emptyCreate.getString("id"), "sha256" to sha256Hex(ByteArray(0)))))
        assertEquals("$emptyInbox/zero.bin", emptyCommit.getString("path"))
        assertEquals(0L, File(ws, "$emptyInbox/zero.bin").length())
    }

    @Test fun checksumMismatchCancelAndSecurityChecksCleanUpStagingAndRejectEscapes() {
        val ws = File(storage, "sec").apply { mkdir() }
        val inboxDir = ".agent-team/inbox/${UUID.randomUUID()}"
        val created = transfers.handleTransfer(
            json("cwd" to ws.absolutePath, "request" to json("op" to "create", "dir" to inboxDir, "name" to "bad.zip", "size" to 4)),
        )
        val id = created.getString("id")
        transfers.handleTransfer(
            json("cwd" to ws.absolutePath, "request" to json("op" to "write", "id" to id, "offset" to 0, "data" to Base64.getEncoder().encodeToString("test".toByteArray()))),
        )
        val err = assertThrows(IllegalStateException::class.java) {
            transfers.handleTransfer(json("cwd" to ws.absolutePath, "request" to json("op" to "commit", "id" to id, "sha256" to "0".repeat(64))))
        }
        assertEquals("Transfer checksum mismatch", err.message)
        assertEquals(FailureCode.CHECKSUM, (err as CodedFailure).code)
        assertFalse("Empty inbox uuid dir must be removed on failure", File(ws, inboxDir).exists())

        // Cancel removes staging and is idempotent.
        val cancelInbox = ".agent-team/inbox/${UUID.randomUUID()}"
        val c2 = transfers.handleTransfer(
            json("cwd" to ws.absolutePath, "request" to json("op" to "create", "dir" to cancelInbox, "name" to "c.zip", "size" to 10)),
        )
        assertEquals("cancel", transfers.handleTransfer(json("cwd" to ws.absolutePath, "request" to json("op" to "cancel", "id" to c2.getString("id")))).getString("op"))
        assertFalse(File(ws, cancelInbox).exists())
        assertEquals("cancel", transfers.handleTransfer(json("cwd" to ws.absolutePath, "request" to json("op" to "cancel", "id" to UUID.randomUUID().toString()))).getString("op"))

        // Security checks: traversal, private names, existing file, private task home vs task workspace.
        File(ws, "exists.txt").writeText("keep")
        assertThrows(IllegalStateException::class.java) {
            transfers.handleTransfer(json("cwd" to ws.absolutePath, "request" to json("op" to "create", "dir" to ".", "name" to "exists.txt", "size" to 1)))
        }
        for (badName in listOf(".env", ".git", "..", "a/b", "a\\b", ".agent-team")) {
            assertThrows(badName, IllegalArgumentException::class.java) {
                transfers.handleTransfer(json("cwd" to ws.absolutePath, "request" to json("op" to "create", "dir" to ".", "name" to badName, "size" to 1)))
            }
        }
        assertThrows(IllegalArgumentException::class.java) {
            transfers.handleTransfer(json("cwd" to ws.absolutePath, "request" to json("op" to "open", "path" to "../outside.txt")))
        }

        // Private task home itself is rejected, while its workspace child succeeds!
        granted = false
        val taskHome = workspaces.privateTaskDir("t1")
        val taskWs = workspaces.taskCwd("t1")
        assertThrows(IllegalArgumentException::class.java) {
            transfers.handleTransfer(json("cwd" to taskHome.absolutePath, "request" to json("op" to "create", "dir" to ".", "name" to "a.txt", "size" to 1)))
        }
        val taskCreated = transfers.handleTransfer(json("cwd" to taskWs.absolutePath, "request" to json("op" to "create", "dir" to ".", "name" to "a.txt", "size" to 1)))
        assertEquals("create", taskCreated.getString("op"))
        transfers.handleTransfer(json("cwd" to taskWs.absolutePath, "request" to json("op" to "cancel", "id" to taskCreated.getString("id"))))

        // Source modified mid-read fails with "Source changed".
        granted = true
        val changing = File(ws, "mut.bin").apply { writeBytes(ByteArray(PEER_BLOCK_SIZE + 10) { 1 }) }
        val openMut = transfers.handleTransfer(json("cwd" to ws.absolutePath, "request" to json("op" to "open", "path" to "mut.bin")))
        changing.writeBytes(ByteArray(PEER_BLOCK_SIZE + 20) { 2 })
        val changedErr = assertThrows(IllegalStateException::class.java) {
            transfers.handleTransfer(json("cwd" to ws.absolutePath, "request" to json("op" to "read", "id" to openMut.getString("id"), "offset" to 0)))
        }
        assertEquals("Source changed", changedErr.message)
        assertEquals(FailureCode.SOURCE_CHANGED, (changedErr as CodedFailure).code)
    }

    @Test fun replacingPendingBindFencesLateChannelEvenWhenTwoLinksShareALabel() {
        val ws = File(storage, "rebind").apply { mkdir() }
        File(ws, "source.txt").writeText("stable")
        val principal = "a".repeat(64)
        val owner = json("kind" to "browser", "id" to principal)
        val label = UUID.randomUUID().toString()
        val transfer = transfers.handleTransfer(json(
            "cwd" to ws.absolutePath, "principal" to principal,
            "request" to json("op" to "open", "path" to "source.txt"),
        )).getString("id")

        fun command(request: JSONObject) = transfers.handlePeerPool(json(
            "cwd" to ws.absolutePath, "principal" to principal, "owner" to owner, "command" to request,
        ))
        fun connect(): String {
            val link = UUID.randomUUID().toString()
            command(json("op" to "offer", "link" to link, "route" to "direct", "servers" to JSONArray())).join()
            command(json("op" to "accept", "link" to link, "sdp" to "v=0\r\na=fingerprint:sha-256 55:66\r\n")).join()
            return link
        }
        fun request(op: String, link: String) = command(json(
            "op" to op, "link" to link, "channel" to label, "transfer" to transfer,
        ))
        fun arrive(pc: MemoryPeerConnection) = MemoryDataChannel(label).also {
            pc.currentListener!!.onDataChannel(it)
        }

        val original = request("bind", connect())
        assertFalse(original.isDone)
        val replacement = connect()
        val current = request("bind", replacement)
        val live = arrive(factory.connections.last())
        assertEquals("ok", current.get(5, TimeUnit.SECONDS).getString("op"))
        val late = arrive(factory.connections.first())
        assertEquals("channel", original.get(5, TimeUnit.SECONDS).getString("scope"))
        assertTrue(late.closed)
        assertFalse(live.closed)
        assertEquals("ok", request("keep", replacement).get(5, TimeUnit.SECONDS).getString("op"))
        // A failed duplicate reservation must not tear down the current grant.
        assertTrue(request("bind", replacement).isCompletedExceptionally)
        assertEquals("ok", request("keep", replacement).get(5, TimeUnit.SECONDS).getString("op"))
        transfers.closeAll()
        assertTrue(live.closed)
    }

    @Test fun pooledPeerPoolTransfersReceiveAndSendAndBrowserDownloadOverBlockChannels() {
        val ws = File(storage, "p2p").apply { mkdir() }
        val principal = "a".repeat(64)
        val deviceOwner = json("kind" to "device", "id" to "b".repeat(64))
        val linkId = UUID.randomUUID().toString()

        // 1. Android as RECEIVER (Windows -> Android send_file via peer_pool).
        val offerReply = transfers.handlePeerPool(
            json("owner" to deviceOwner, "command" to json("op" to "offer", "link" to linkId, "route" to "direct", "servers" to JSONArray())),
        ).get(5, TimeUnit.SECONDS)
        assertEquals("description", offerReply.getString("op"))
        val acceptReply = transfers.handlePeerPool(
            json("owner" to deviceOwner, "command" to json("op" to "accept", "link" to linkId, "sdp" to "v=0\r\na=fingerprint:sha-256 11:22\r\n")),
        ).get(5, TimeUnit.SECONDS)
        assertEquals("ok", acceptReply.getString("op"))

        val inboxDir = ".agent-team/inbox/${UUID.randomUUID()}"
        val data = "hello-over-webrtc-data-channel!".toByteArray()
        val expectedSha = sha256Hex(data)
        val created = transfers.handleTransfer(
            json("cwd" to ws.absolutePath, "principal" to principal, "request" to json("op" to "create", "dir" to inboxDir, "name" to "p2p.bin", "size" to data.size)),
        )
        val writerId = created.getString("id")
        val recvChannelId = UUID.randomUUID().toString()
        val bindFuture = transfers.handlePeerPool(
            json(
                "cwd" to ws.absolutePath,
                "principal" to principal,
                "owner" to deviceOwner,
                "command" to json("op" to "bind", "link" to linkId, "channel" to recvChannelId, "transfer" to writerId),
            ),
        )
        val pc = factory.connections.single()
        val incomingDc = MemoryDataChannel(recvChannelId, PeerDataChannel.State.OPEN)
        pc.currentListener!!.onDataChannel(incomingDc)
        assertEquals("ok", bindFuture.get(5, TimeUnit.SECONDS).getString("op"))

        fun keep(link: String) = transfers.handlePeerPool(
            json(
                "cwd" to ws.absolutePath,
                "principal" to principal,
                "owner" to deviceOwner,
                "command" to json("op" to "keep", "link" to link, "channel" to UUID.randomUUID().toString(), "transfer" to writerId),
            ),
        ).get(5, TimeUnit.SECONDS)
        val channelLost = keep(linkId)
        assertEquals("lost", channelLost.getString("op"))
        assertEquals("channel", channelLost.getString("scope"))
        val linkLost = keep(UUID.randomUUID().toString())
        assertEquals("lost", linkLost.getString("op"))
        assertFalse(linkLost.has("scope"))

        // Deliver chunk from sender and await empty 8-byte receipt!
        val receiptLatch = CompletableFuture<ByteArray>()
        incomingDc.onSend = { frame -> receiptLatch.complete(frame) }
        incomingDc.deliver(blockHeader(0L, data.size))
        incomingDc.deliver(data)
        val receipt = receiptLatch.get(5, TimeUnit.SECONDS)
        assertArrayEquals(blockHeader(0L, 0), receipt)

        val committed = transfers.handleTransfer(
            json("cwd" to ws.absolutePath, "principal" to principal, "request" to json("op" to "commit", "id" to writerId, "sha256" to expectedSha)),
        )
        assertEquals("$inboxDir/p2p.bin", committed.getString("path"))
        assertArrayEquals(data, File(ws, "$inboxDir/p2p.bin").readBytes())

        // 2. Android as SENDER (Android -> Windows send_file via peer_pool answer + bind(sender=true) + push).
        val sendLinkId = UUID.randomUUID().toString()
        val answerReply = transfers.handlePeerPool(
            json(
                "owner" to deviceOwner,
                "command" to json(
                    "op" to "answer",
                    "link" to sendLinkId,
                    "route" to "direct",
                    "sdp" to "v=0\r\na=fingerprint:sha-256 33:44\r\n",
                    "servers" to JSONArray(),
                ),
            ),
        ).get(5, TimeUnit.SECONDS)
        assertEquals("description", answerReply.getString("op"))
        val sendPc = factory.connections.last()

        val sendBytes = "from-android-to-windows".toByteArray()
        File(ws, "out.txt").writeBytes(sendBytes)
        val opened = transfers.handleTransfer(
            json("cwd" to ws.absolutePath, "principal" to principal, "request" to json("op" to "open", "path" to "out.txt")),
        )
        val readerId = opened.getString("id")
        val sendChannelId = UUID.randomUUID().toString()
        val bindSender = transfers.handlePeerPool(
            json(
                "cwd" to ws.absolutePath,
                "principal" to principal,
                "owner" to deviceOwner,
                "command" to json("op" to "bind", "link" to sendLinkId, "channel" to sendChannelId, "transfer" to readerId, "sender" to true),
            ),
        ).get(5, TimeUnit.SECONDS)
        assertEquals("ok", bindSender.getString("op"))

        val outboundDc = requireNotNull(sendPc.createdChannels[sendChannelId])
        val receivedChunks = mutableListOf<ByteArray>()
        outboundDc.onSend = { frame ->
            receivedChunks.add(frame)
            if (receivedChunks.size == 2) {
                // Simulate remote receiver returning empty ACK for offset 0.
                outboundDc.deliver(blockHeader(0L, 0))
            }
        }
        val pushReply = transfers.handlePeerPool(
            json(
                "cwd" to ws.absolutePath,
                "principal" to principal,
                "owner" to deviceOwner,
                "command" to json("op" to "push", "link" to sendLinkId, "channel" to sendChannelId, "transfer" to readerId, "offset" to 0),
            ),
        ).get(5, TimeUnit.SECONDS)
        assertEquals("sent", pushReply.getString("op"))
        assertEquals(sendBytes.size, pushReply.getInt("offset"))
        assertEquals(sha256Hex(sendBytes), pushReply.getString("sha256"))
        assertArrayEquals(sendBytes, receivedChunks[1])

        // 3. Browser P2P download from Android (offset-0 empty request -> data + sha256 tag).
        val browserOwner = json("kind" to "browser", "id" to principal)
        val browserLink = UUID.randomUUID().toString()
        val browserChannel = UUID.randomUUID().toString()
        transfers.handlePeerPool(
            json("owner" to browserOwner, "command" to json("op" to "offer", "link" to browserLink, "route" to "direct", "servers" to JSONArray())),
        ).get(5, TimeUnit.SECONDS)
        transfers.handlePeerPool(
            json("owner" to browserOwner, "command" to json("op" to "accept", "link" to browserLink, "sdp" to "v=0\r\na=fingerprint:sha-256 55:66\r\n")),
        ).get(5, TimeUnit.SECONDS)
        val browserOpen = transfers.handleTransfer(
            json("cwd" to ws.absolutePath, "principal" to principal, "request" to json("op" to "open", "path" to "out.txt")),
        )
        val browserBind = transfers.handlePeerPool(
            json(
                "cwd" to ws.absolutePath,
                "principal" to principal,
                "owner" to browserOwner,
                "command" to json("op" to "bind", "link" to browserLink, "channel" to browserChannel, "transfer" to browserOpen.getString("id")),
            ),
        )
        val browserPc = factory.connections.last()
        val browserDc = MemoryDataChannel(browserChannel, PeerDataChannel.State.OPEN)
        browserPc.currentListener!!.onDataChannel(browserDc)
        assertEquals("ok", browserBind.get(5, TimeUnit.SECONDS).getString("op"))

        val replyDone = CompletableFuture<List<ByteArray>>()
        val frames = CopyOnWriteArrayList<ByteArray>()
        browserDc.onSend = { frame ->
            frames.add(frame)
            if (frames.size == 2) replyDone.complete(frames.toList())
        }
        browserDc.deliver(blockHeader(0L, 0))
        val dlFrames = replyDone.get(5, TimeUnit.SECONDS)
        assertEquals(72, dlFrames[0].size)
        assertEquals(sha256Hex(sendBytes), String(dlFrames[0], 8, 64, Charsets.US_ASCII))
        assertArrayEquals(sendBytes, dlFrames[1])
    }

    @Test fun rtcSupportsSameDeviceLocalCopyAndLegacyTransferV1Download() {
        val ws = File(storage, "local").apply { mkdir() }
        val principal = "c".repeat(64)
        val payload = "same-device-copy".toByteArray()
        File(ws, "src.txt").writeBytes(payload)

        // Same-device rtc op=local.
        val open = transfers.handleTransfer(json("cwd" to ws.absolutePath, "principal" to principal, "request" to json("op" to "open", "path" to "src.txt")))
        val inbox = ".agent-team/inbox/${UUID.randomUUID()}"
        val create = transfers.handleTransfer(
            json("cwd" to ws.absolutePath, "principal" to principal, "request" to json("op" to "create", "dir" to inbox, "name" to "dst.txt", "size" to payload.size)),
        )
        val sent = transfers.handleRtc(
            json(
                "cwd" to ws.absolutePath,
                "principal" to principal,
                "command" to json("op" to "local", "id" to open.getString("id"), "target" to create.getString("id"), "offset" to 0),
            ),
        ).get(5, TimeUnit.SECONDS)
        assertEquals("sent", sent.getString("op"))
        assertEquals(sha256Hex(payload), sent.getString("sha256"))
        transfers.handleTransfer(json("cwd" to ws.absolutePath, "principal" to principal, "request" to json("op" to "commit", "id" to create.getString("id"), "sha256" to sha256Hex(payload))))
        assertArrayEquals(payload, File(ws, "$inbox/dst.txt").readBytes())

        // Legacy single-link rtc offer/accept + transfer-v1 block 0 read (used by Android PeerDownload).
        val open2 = transfers.handleTransfer(json("cwd" to ws.absolutePath, "request" to json("op" to "open", "path" to "src.txt")))
        val id2 = open2.getString("id")
        val offer = transfers.handleRtc(
            json("cwd" to ws.absolutePath, "command" to json("op" to "offer", "id" to id2, "route" to "direct", "servers" to JSONArray())),
        ).get(5, TimeUnit.SECONDS)
        assertEquals("description", offer.getString("op"))
        val accept = transfers.handleRtc(
            json("cwd" to ws.absolutePath, "command" to json("op" to "accept", "id" to id2, "route" to "direct", "sdp" to "v=0\r\na=fingerprint:sha-256 77:88\r\n")),
        ).get(5, TimeUnit.SECONDS)
        assertEquals("ok", accept.getString("op"))

        val legacyDc = requireNotNull(factory.connections.last().createdChannels["transfer-v1"])
        val frames = CopyOnWriteArrayList<ByteArray>()
        val done = CompletableFuture<List<ByteArray>>()
        legacyDc.onSend = { frame ->
            frames.add(frame)
            if (frames.size == 2) done.complete(frames.toList())
        }
        legacyDc.deliver(blockHeader(0L, 0))
        val out = done.get(5, TimeUnit.SECONDS)
        assertEquals(72, out[0].size)
        assertArrayEquals(payload, out[1])
    }
}
