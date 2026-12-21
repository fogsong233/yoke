package com.arteam.node.control

import com.arteam.node.surface.ScreenBounds
import com.arteam.node.surface.screenSurface

import org.junit.Assert.*
import org.junit.Test

class ControlLeaseTest {
    @Test fun humanPreemptionInvalidatesAiPermitEvenAfterAiIsGrantedAgain() {
        val changes = mutableListOf<ControlLease?>()
        val leases = ControlLeases({ 10L }, { 100L }, changes::add)
        val ai = leases.grant("page", LeaseHolder.AI, "workspace", 500).permit
        assertEquals(ai, leases.forTurn("page", "workspace"))
        assertNull(leases.forTurn("another-page", "workspace"))
        assertNull(leases.forTurn("page", "wrong-workspace"))
        val human = leases.grant("page", LeaseHolder.HUMAN, null, 150).permit
        assertFalse(leases.permits(ai))
        assertTrue(leases.permits(human))
        assertNull(leases.forTurn("page", "workspace"))
        assertThrows(IllegalArgumentException::class.java) { leases.grant("page", LeaseHolder.AI, null, 1) }
        assertThrows(IllegalArgumentException::class.java) { leases.grant("other", LeaseHolder.HUMAN, null, 1) }
        assertTrue(leases.revoke(human.owner, human.leaseId))
        val next = leases.grant("page", LeaseHolder.AI, "workspace", 150).permit
        assertNotEquals(ai.leaseId, next.leaseId)
        assertFalse(leases.permits(ai))
        assertEquals(listOf(ai, human, null, next), changes.map { it?.permit })
    }

    @Test fun expiryUsesMonotonicTimeAndReportsWallClockExpiry() {
        var elapsed = 100L
        var wall = 200L
        val leases = ControlLeases({ elapsed }, { wall })
        val lease = leases.grant("page", LeaseHolder.AI, null, Long.MAX_VALUE)
        assertEquals(100L + ControlLeases.MAX_TTL_MS, lease.deadline)
        assertEquals(200L + ControlLeases.MAX_TTL_MS, lease.expiresAt)
        elapsed = requireNotNull(lease.deadline) - 1
        wall = 10L
        assertTrue(leases.permits(lease.permit))
        elapsed++
        assertFalse(leases.permits(lease.permit))
        assertNull(leases.current())
        assertThrows(IllegalArgumentException::class.java) { leases.grant("page", LeaseHolder.AI, null, 0L) }
    }

    @Test fun disconnectAndRestartDiscardLeasesAndStaleRevokesDoNotTouchNewOwners() {
        val leases = ControlLeases({ 0L })
        val ai = leases.grant("doc-a", LeaseHolder.AI, null, 10L).permit
        assertFalse(leases.revoke("doc-b"))
        assertFalse(leases.revoke("doc-a", "old-id"))
        assertTrue(leases.revoke("doc-a"))
        assertFalse(leases.permits(ai))
        val second = leases.grant("doc-b", LeaseHolder.AI, null, 10L).permit
        assertFalse(leases.revoke("doc-a"))
        assertTrue(leases.permits(second))
        val restarted = ControlLeases({ 0L })
        assertFalse(restarted.permits(second))
        assertNull(restarted.current())
    }

    @Test fun bothClientsSeeControlModeButOnlyTheCurrentConnectionReceivesTheLease() {
        val leases = ControlLeases({ 0L })
        val bounds = ScreenBounds(0, 0, 1080, 1920)
        fun state(connection: String) = screenSurface("android-1", bounds, true, leases.current(), connection)

        val ai = leases.grant("ai-doc", LeaseHolder.AI, "workspace", 1_000L)
        assertEquals("ai", state("ai-doc").getString("controlMode"))
        assertEquals(ai.permit.leaseId, state("ai-doc").getJSONObject("lease").getString("leaseId"))
        assertEquals("ai", state("other-doc").getString("controlMode"))
        assertFalse(state("other-doc").has("lease"))
        assertFalse(state("reconnected-ai-doc").has("lease"))

        val human = leases.grant("other-doc", LeaseHolder.HUMAN, null, 1_000L)
        assertEquals("human", state("ai-doc").getString("controlMode"))
        assertFalse(state("ai-doc").has("lease"))
        assertEquals(human.permit.leaseId, state("other-doc").getJSONObject("lease").getString("leaseId"))
        leases.revoke("other-doc")
        assertEquals("idle", state("other-doc").getString("controlMode"))
        assertFalse(state("other-doc").has("lease"))
    }

    @Test fun expiredLeaseCleansUpBeforeNewEmergencyOverlayIsPrepared() {
        var now = 0L
        var overlayAttached = false
        val leases = ControlLeases({ now }) { if (it == null) overlayAttached = false }
        val stale = leases.grant("page", LeaseHolder.AI, null, 10) { overlayAttached = true }
        now = 11L
        val next = leases.grant("page", LeaseHolder.AI, null, 10) { overlayAttached = true }
        assertTrue(overlayAttached)
        assertTrue(leases.permits(next.permit))
        assertFalse(leases.permits(stale.permit))
    }
}
