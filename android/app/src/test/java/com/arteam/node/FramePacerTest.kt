package com.arteam.node

import org.junit.Assert.*
import org.junit.Test

class FramePacerTest {
    @Test fun zeroCaptureWithoutViewersUnlessASnapshotWasRequested() {
        val pacer = FramePacer()
        assertFalse(pacer.wantsCapture(0, requested = false))
        assertTrue(pacer.wantsCapture(0, requested = true))
        assertTrue(pacer.due(0).isEmpty())
        pacer.watch("server-viewer", SurfaceTier.SERVER)
        assertFalse(pacer.wantsCapture(0, requested = false))
        assertTrue(pacer.due(0).isEmpty())
        pacer.watch("direct-a", SurfaceTier.DIRECT)
        pacer.watch("direct-b", SurfaceTier.DIRECT)
        pacer.unwatch("direct-a")
        assertTrue(pacer.wantsCapture(0, requested = false))
        pacer.unwatch("direct-b")
        assertFalse(pacer.wantsCapture(0, requested = false))
    }

    @Test fun directAndRelayThrottleIndependentlyAndDoNotEmitStaticFrames() {
        val pacer = FramePacer()
        pacer.watch("direct", SurfaceTier.DIRECT)
        pacer.watch("relay", SurfaceTier.RELAY)
        assertEquals(setOf(SurfaceTier.DIRECT, SurfaceTier.RELAY), pacer.due(0).toSet())
        assertTrue(pacer.sampled(SurfaceTier.DIRECT, 0, 42))
        assertTrue(pacer.sampled(SurfaceTier.RELAY, 0, 42))
        assertTrue(pacer.due(333).isEmpty())
        assertEquals(listOf(SurfaceTier.DIRECT), pacer.due(334))
        assertFalse(pacer.sampled(SurfaceTier.DIRECT, 334, 42))
        assertTrue(pacer.due(666).isEmpty())
        assertEquals(setOf(SurfaceTier.DIRECT, SurfaceTier.RELAY), pacer.due(668).toSet())
        assertTrue(pacer.sampled(SurfaceTier.RELAY, 668, 43))
        assertEquals(1280, SurfaceTier.DIRECT.width)
        assertEquals(640, SurfaceTier.RELAY.width)
        assertEquals(640, SurfaceTier.SERVER.width)
    }

    @Test fun takeoverUsesBoundedBurstAndPausesAfterTwoSeconds() {
        val pacer = FramePacer()
        pacer.watch("direct", SurfaceTier.DIRECT)
        pacer.watch("relay", SurfaceTier.RELAY)
        pacer.humanControl(true, 0)
        assertTrue(pacer.wantsCapture(0, requested = false))
        assertTrue(pacer.due(0).contains(SurfaceTier.DIRECT))
        pacer.humanInput(100)
        assertTrue(pacer.sampled(SurfaceTier.DIRECT, 100, 7))
        assertTrue(pacer.sampled(SurfaceTier.RELAY, 100, 7))
        assertTrue(pacer.due(183).isEmpty())
        assertEquals(listOf(SurfaceTier.DIRECT), pacer.due(184))
        assertTrue(pacer.sampled(SurfaceTier.DIRECT, 184, 8))
        assertEquals(listOf(SurfaceTier.DIRECT, SurfaceTier.RELAY), pacer.due(300))
        assertTrue(pacer.wantsCapture(2_099, requested = false))
        assertFalse(pacer.wantsCapture(2_100, requested = false))
        assertTrue(pacer.due(2_100).isEmpty())
        assertTrue(pacer.wantsCapture(2_100, requested = true))
        pacer.humanControl(false, 2_100)
        assertTrue(pacer.wantsCapture(2_100, requested = false))
    }

    @Test fun keepsLatestChangeWhileAFrameIsInFlight() {
        val viewer = SurfaceViewer()
        viewer.select(SurfaceTier.DIRECT)
        fun frame(seq: Long) = SurfaceViewer.Delivery(json("seq" to seq), seq)
        val first = frame(1)
        val latest = frame(3)
        assertSame(first, viewer.offer(first))
        assertNull(viewer.offer(frame(2)))
        assertNull(viewer.offer(latest))
        assertNull(viewer.acknowledge(2))
        assertSame(latest, viewer.acknowledge(1))
        assertNull(viewer.acknowledge(3))
    }

    @Test fun staleSnapshotDoesNotCrossWatchSessionsAndUnwatchDropsQueuedFrames() {
        val viewer = SurfaceViewer()
        assertNull(viewer.snapshotWatch())
        viewer.select(SurfaceTier.SERVER)
        val original = viewer.snapshotWatch()
        assertNotNull(original)
        assertNotNull(viewer.offer(SurfaceViewer.Delivery(json(), 1)))
        assertNull(viewer.offer(SurfaceViewer.Delivery(json(), 2)))
        viewer.select(null)
        assertNull(viewer.snapshotWatch())
        viewer.select(SurfaceTier.SERVER)
        assertNotSame(original, viewer.snapshotWatch())
        assertNull(viewer.acknowledge(1))
    }

    @Test fun stoppingProjectionDiscardsTheFrameQueuedBehindAnAck() {
        val viewer = SurfaceViewer()
        viewer.select(SurfaceTier.DIRECT)
        assertNotNull(viewer.offer(SurfaceViewer.Delivery(json(), 1)))
        assertNull(viewer.offer(SurfaceViewer.Delivery(json(), 2)))
        viewer.clearPending()
        assertNull(viewer.acknowledge(1))
        assertNotNull(viewer.offer(SurfaceViewer.Delivery(json(), 3)))
    }
}
