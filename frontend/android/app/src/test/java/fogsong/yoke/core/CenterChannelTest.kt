package fogsong.yoke.core

import fogsong.yoke.control.LeaseHolder
import fogsong.yoke.runtime.CodexSelection
import fogsong.yoke.surface.CenterLeaseOffer

import java.io.File
import java.util.UUID
import java.util.concurrent.CompletionException
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class CenterChannelTest {
    private val hostEpoch = UUID.randomUUID().toString()
    private val nodeEpoch = UUID.randomUUID().toString()

    @Test fun deviceFailureCodesSurviveAsyncRejectionAndDisplayTextChanges() {
        val expected = JSONObject(File(requireNotNull(System.getProperty("yoke.device.failures"))).readText())
        val channel = CenterChannel(nodeEpoch)
        channel.open()
        channel.receive(json("epoch" to hostEpoch, "received" to 0)) { json() }
        channel.receive(json("ack" to 1)) { json() }
        val sent = mutableListOf<JSONObject>()
        val responder = CenterResponder { value, error, code ->
            sent.add(channel.reply(UUID.randomUUID().toString(), value, error, code))
        }
        for (code in FailureCode.entries) {
            responder.fail(CompletionException(FailedOperation(code, "Transfer access revoked.")), "failed")
            assertEquals("Transfer access revoked.", sent.last().getString("error"))
            assertFalse(sent.last().has("payload"))
        }
        assertEquals(expected.keys().asSequence().toSet(), sent.map { it.getString("code") }.toSet())
        responder.fail(IllegalStateException("Transfer access revoked"), "failed")
        assertFalse(sent.last().has("code"))
    }

    @Test fun duplicateAcknowledgementAndLargeSequenceGapSurviveKernelNarrowing() {
        val channel = CenterChannel(nodeEpoch)
        fun capabilities() = centerCapabilities(CodexSelection())
        channel.open()
        channel.receive(json("epoch" to hostEpoch, "received" to 0), ::capabilities)
        channel.receive(json("ack" to 1), ::capabilities)
        val first = json("seq" to 1, "method" to "action")
        assertEquals("action", channel.receive(first, ::capabilities).call?.method)
        val duplicate = channel.receive(first, ::capabilities)
        assertNull(duplicate.call)
        assertEquals(1L, duplicate.outgoing.single().integer("ack"))
        for (seq in listOf(0L, 3L, (1L shl 32) + 2, Long.MAX_VALUE)) {
            assertThrows(IllegalArgumentException::class.java) {
                channel.receive(json("seq" to seq, "method" to "action"), ::capabilities)
            }
        }
        channel.notify("surface_frame", json())
        channel.open()
        val forgotten = channel.receive(json("epoch" to hostEpoch, "received" to 0), ::capabilities)
        assertEquals(1L, forgotten.outgoing.single().integer("seq"))
    }

    @Test fun reconnectReplaysOnlyPlaceholdersAndRejectsOldControlDuringRegistration() {
        val channel = CenterChannel(nodeEpoch)
        fun capabilities() = centerCapabilities(CodexSelection())
        assertEquals(nodeEpoch, channel.open().string("epoch"))
        val settings = channel.receive(json("epoch" to hostEpoch, "received" to 0), ::capabilities).outgoing.single()
        assertEquals("settings", settings.string("method"))
        assertFalse(channel.registered)
        channel.receive(json("ack" to 1), ::capabilities)
        assertTrue(channel.registered)
        channel.notify("surface_frame", json("data" to "private-pixels"))
        val hello = channel.open()
        assertEquals(hostEpoch, hello.string("peer"))
        val replay = channel.receive(json("epoch" to hostEpoch, "peer" to nodeEpoch, "received" to 1), ::capabilities)
        assertEquals(2, replay.outgoing.size)
        assertEquals(2L, replay.outgoing[0].integer("seq"))
        assertFalse(replay.outgoing[0].has("method"))
        assertFalse(replay.outgoing[0].toString().contains("private-pixels"))
        assertEquals(3L, replay.outgoing[1].integer("seq"))
        val old = json("seq" to 1, "method" to "surface_lease_grant", "payload" to json())
        assertNull(channel.receive(old, ::capabilities).call)
        channel.receive(json("ack" to 3), ::capabilities)
        assertNull(channel.receive(old, ::capabilities).call)
        val fresh = json("seq" to 2, "id" to UUID.randomUUID().toString(), "method" to "node_sync_pull", "payload" to json())
        assertEquals("node_sync_pull", channel.receive(fresh, ::capabilities).call?.method)
        assertThrows(IllegalArgumentException::class.java) { channel.receive(json("ack" to 4), ::capabilities) }
    }

    @Test fun reconnectWithFull128AckWindowRecoversCleanlyWithoutFailing() {
        val channel = CenterChannel(nodeEpoch)
        fun capabilities() = centerCapabilities(CodexSelection("gpt-5", "high"))
        channel.open()
        channel.receive(json("epoch" to hostEpoch, "received" to 0), ::capabilities)
        channel.receive(json("ack" to 1), ::capabilities)
        assertTrue(channel.registered)

        // Fill the entire 128-message unacknowledged window (seq 2..129).
        repeat(CenterChannel.MAX_WINDOW) { idx ->
            channel.notify("surface_frame", json("seq" to idx))
        }
        assertTrue(channel.windowFull)
        assertThrows(IllegalArgumentException::class.java) {
            channel.notify("surface_frame", json("overflow" to true))
        }

        // Reconnect while peer has still only acknowledged seq 1 (so 128 remain in outbox).
        channel.open()
        val replay = channel.receive(json("epoch" to hostEpoch, "peer" to nodeEpoch, "received" to 1), ::capabilities)
        assertEquals(CenterChannel.MAX_WINDOW, replay.outgoing.size)
        assertFalse("Must not emit settings before an ack frees a window slot", channel.registered)
        assertTrue(replay.outgoing.none { it.string("method") == "settings" })

        // As soon as the peer acks even one replayed message, settings is emitted and registration finishes.
        val afterFirstAck = channel.receive(json("ack" to 2), ::capabilities)
        val settings = afterFirstAck.outgoing.single()
        assertEquals("settings", settings.string("method"))
        val settingsSeq = settings.getLong("seq")
        assertEquals(130L, settingsSeq)
        assertFalse(channel.registered)

        channel.receive(json("ack" to settingsSeq), ::capabilities)
        assertTrue(channel.registered)
        assertFalse(channel.windowFull)
    }

    @Test fun serverEpochChangeStartsANewAckWindow() {
        val channel = CenterChannel(nodeEpoch)
        fun capabilities() = centerCapabilities(CodexSelection())
        channel.open()
        channel.receive(json("epoch" to hostEpoch, "received" to 0), ::capabilities)
        channel.notify("surface_overlay", json())
        channel.open()
        val next = channel.receive(json("epoch" to UUID.randomUUID().toString(), "received" to 0), ::capabilities)
        assertEquals(1L, next.outgoing.single().integer("seq"))
        assertFalse(channel.registered)
    }

    @Test fun centerLeaseMustMatchItsTargetAndTimeWindow() {
        val request = json("holder" to "human", "ttlMs" to 30_000,
            "lease" to json("leaseId" to "remote-lease", "holder" to "human", "grantedAt" to 10_000, "expiresAt" to 40_000))
        assertEquals(CenterLeaseOffer("remote-lease", LeaseHolder.HUMAN, null, 27_000), CenterLeaseOffer.read(request, 13_000))
        assertThrows(IllegalArgumentException::class.java) { CenterLeaseOffer.read(request, 40_000) }
        assertThrows(IllegalArgumentException::class.java) { CenterLeaseOffer.read(request.put("holder", "ai"), 13_000) }
        request.getJSONObject("lease").put("holder", "ai")
        assertThrows(IllegalArgumentException::class.java) { CenterLeaseOffer.read(request, 13_000) }
        request.getJSONObject("lease").put("workspaceId", "project")
        assertEquals("project", CenterLeaseOffer.read(request.put("workspaceId", "project"), 13_000).workspace)
    }
}
