package com.arteam.node

import java.util.UUID
import org.junit.Assert.*
import org.junit.Test

class CenterChannelTest {
    private val hostEpoch = UUID.randomUUID().toString()
    private val nodeEpoch = UUID.randomUUID().toString()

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
    }
}
