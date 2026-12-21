package com.arteam.node.surface

import com.arteam.node.core.json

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
        pacer.offerFrame(0)
        assertEquals(setOf(SurfaceTier.DIRECT, SurfaceTier.RELAY), pacer.due(0).toSet())
        assertTrue(pacer.sampled(SurfaceTier.DIRECT, 0, 42))
        assertTrue(pacer.sampled(SurfaceTier.RELAY, 0, 42))
        pacer.offerFrame(333)
        assertTrue(pacer.due(333).isEmpty())
        assertEquals(listOf(SurfaceTier.DIRECT), pacer.due(334))
        assertFalse(pacer.sampled(SurfaceTier.DIRECT, 334, 42))
        pacer.offerFrame(666)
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
        pacer.offerFrame(0)
        assertTrue(pacer.due(0).contains(SurfaceTier.DIRECT))
        pacer.humanInput(100)
        assertTrue(pacer.sampled(SurfaceTier.DIRECT, 100, 7))
        assertTrue(pacer.sampled(SurfaceTier.RELAY, 100, 7))
        pacer.offerFrame(183)
        assertTrue(pacer.due(183).isEmpty())
        assertEquals(listOf(SurfaceTier.DIRECT), pacer.due(184))
        assertTrue(pacer.sampled(SurfaceTier.DIRECT, 184, 8))
        pacer.offerFrame(300)
        assertEquals(listOf(SurfaceTier.DIRECT, SurfaceTier.RELAY), pacer.due(300))
        assertFalse(pacer.sampled(SurfaceTier.DIRECT, 300, 8))
        assertTrue(pacer.sampled(SurfaceTier.RELAY, 300, 8))
        assertTrue(pacer.wantsCapture(2_099, requested = false))
        assertFalse(pacer.wantsCapture(2_100, requested = false))
        assertTrue(pacer.due(2_100).isEmpty())
        assertTrue(pacer.wantsCapture(2_100, requested = true))
        pacer.humanControl(false, 2_100)
        assertTrue(pacer.wantsCapture(2_100, requested = false))
    }

    @Test fun aRelayViewerJoiningAnIdleTakeoverReceivesExactlyOneInitialFrame() {
        val pacer = FramePacer()
        pacer.watch("operator", SurfaceTier.DIRECT)
        pacer.humanControl(true, 0)
        pacer.offerFrame(10)
        assertTrue(pacer.sampled(SurfaceTier.DIRECT, 10, 7))
        assertFalse(pacer.wantsCapture(2_500, requested = false))

        pacer.watch("viewer", SurfaceTier.RELAY)
        assertTrue(pacer.wantsCapture(2_500, requested = false))
        pacer.offerFrame(2_500)
        assertEquals(listOf(SurfaceTier.RELAY), pacer.due(2_500))
        assertTrue(pacer.sampled(SurfaceTier.RELAY, 2_500, 7))
        assertFalse(pacer.wantsCapture(2_500, requested = false))
        assertFalse(pacer.watch("viewer", SurfaceTier.RELAY))
        assertFalse(pacer.wantsCapture(2_600, requested = false))
    }

    @Test fun aPendingFrameFinishesAfterTheTakeoverBurstBeforeCaptureStops() {
        val pacer = FramePacer()
        pacer.watch("operator", SurfaceTier.DIRECT)
        pacer.humanControl(true, 0)
        pacer.offerFrame(1_990)
        assertTrue(pacer.sampled(SurfaceTier.DIRECT, 1_990, 7))
        pacer.offerFrame(1_999)
        assertTrue(pacer.wantsCapture(2_000, requested = false))
        assertEquals(2_074L, pacer.nextFrameAt(2_000))
        assertTrue(pacer.due(2_073).isEmpty())
        assertEquals(listOf(SurfaceTier.DIRECT), pacer.due(2_074))
        assertTrue(pacer.sampled(SurfaceTier.DIRECT, 2_074, 8))
        assertFalse(pacer.wantsCapture(2_074, requested = false))
    }

    @Test fun aSubscribedRelayViewerCanRequestASnapshot() {
        val viewer = SurfaceViewer()
        viewer.select(SurfaceTier.RELAY)
        assertEquals(SurfaceTier.RELAY, viewer.snapshotWatch()?.tier)
        viewer.select(null)
        assertNull(viewer.snapshotWatch())
    }

    @Test fun keepsLatestChangeWhileAFrameIsInFlight() {
        val viewer = SurfaceViewer()
        viewer.select(SurfaceTier.DIRECT)
        fun frame(seq: Long, captureSeq: Long = seq) = SurfaceViewer.Delivery(json("seq" to seq), seq, captureSeq)
        val first = frame(1)
        val latest = frame(3)
        assertSame(first, viewer.offer(first))
        assertNull(viewer.offer(frame(2)))
        assertNull(viewer.offer(latest))
        assertNull(viewer.acknowledge(2))
        assertSame(latest, viewer.acknowledge(1))
        assertNull(viewer.acknowledge(3))
        assertNull(viewer.offer(frame(4, 3)))
        assertNull(viewer.offer(frame(5, 2)))
    }

    @Test fun staleSnapshotDoesNotCrossWatchSessionsAndUnwatchDropsQueuedFrames() {
        val viewer = SurfaceViewer()
        assertNull(viewer.snapshotWatch())
        viewer.select(SurfaceTier.SERVER)
        val original = viewer.snapshotWatch()
        assertNotNull(original)
        assertNotNull(viewer.offer(SurfaceViewer.Delivery(json(), 1, 1)))
        assertNull(viewer.offer(SurfaceViewer.Delivery(json(), 2, 2)))
        viewer.select(null)
        assertNull(viewer.snapshotWatch())
        viewer.select(SurfaceTier.SERVER)
        assertNotSame(original, viewer.snapshotWatch())
        assertNull(viewer.acknowledge(1))
        assertNotNull(viewer.offer(SurfaceViewer.Delivery(json(), 3, 2)))
    }

    @Test fun stoppingProjectionDiscardsTheFrameQueuedBehindAnAck() {
        val viewer = SurfaceViewer()
        viewer.select(SurfaceTier.DIRECT)
        assertNotNull(viewer.offer(SurfaceViewer.Delivery(json(), 1, 1)))
        assertNull(viewer.offer(SurfaceViewer.Delivery(json(), 2, 2)))
        viewer.clearPending()
        assertNull(viewer.acknowledge(1))
        assertNotNull(viewer.offer(SurfaceViewer.Delivery(json(), 3, 3)))
    }
}
