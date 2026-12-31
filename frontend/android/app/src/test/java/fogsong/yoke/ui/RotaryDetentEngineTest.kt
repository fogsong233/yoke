package fogsong.yoke.ui

import android.view.HapticFeedbackConstants
import fogsong.yoke.ui.screens.drawer.DrawerMode
import fogsong.yoke.ui.screens.drawer.RightEdgeGestureAxis
import fogsong.yoke.ui.screens.drawer.RotaryDetentEngine
import fogsong.yoke.ui.screens.drawer.classifyRightEdgeGesture
import fogsong.yoke.ui.screens.drawer.rotaryHaptic
import fogsong.yoke.ui.screens.drawer.shortestCycleDelta
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.abs
import kotlin.math.pow

class RotaryDetentEngineTest {

    @Test
    fun sessionsUsesAHeavierSystemHapticThanTheOtherSlots() {
        for (sdk in listOf(26, 33, 34, 35)) {
            assertEquals(HapticFeedbackConstants.LONG_PRESS, rotaryHaptic(DrawerMode.SESSIONS, sdk))
            val tick = if (sdk >= 34) HapticFeedbackConstants.SEGMENT_TICK else HapticFeedbackConstants.CLOCK_TICK
            for (mode in DrawerMode.entries.filterNot { it == DrawerMode.SESSIONS }) {
                assertEquals(tick, rotaryHaptic(mode, sdk))
            }
        }
    }

    @Test
    fun sessionsCatchesReleaseMomentumInBothDirectionsButDoesNotTrapTheNextGesture() {
        for (dir in listOf(-1, 1)) {
            val engine = RotaryDetentEngine(initialSlot = DrawerMode.fromIndex(-dir).index)
            val landing = engine.onDragDelta(17f * dir)
            assertEquals(DrawerMode.SESSIONS.index, landing.activeIndex)
            assertEquals(0, engine.endDrag(900f * dir).flickStepDelta)

            assertEquals(dir, engine.onDragDelta(9f * dir).stepDelta)
            assertEquals(dir, engine.onDragDelta(20f * dir).stepDelta)
            engine.onDragDelta(8f * dir)
            assertEquals(dir, engine.endDrag(900f * dir).flickStepDelta)
        }
    }

    @Test
    fun continuousDragHasOneFirmerNotchAndFlicksCanStillLandOnSessions() {
        for (dir in listOf(-1, 1)) {
            val engine = RotaryDetentEngine(initialSlot = DrawerMode.fromIndex(-dir).index)
            engine.onDragDelta(5f * dir)
            assertEquals(DrawerMode.SESSIONS.index, engine.endDrag(600f * dir).activeIndex)
            engine.onDragDelta(9f * dir)
            assertEquals(DrawerMode.SESSIONS.index, engine.onDragDelta(-12f * dir).activeIndex)
            assertEquals(0, engine.onDragDelta(-20f * dir).stepDelta)
            assertEquals(-dir, engine.onDragDelta(-4f * dir).stepDelta)
        }
    }

    @Test
    fun shortTravelBreakawayAndResponsiveWellPreviewMatchSpec() {
        val engine = RotaryDetentEngine()
        assertEquals(20f, engine.detentTravelDp, 0.001f)
        assertEquals(0.45f, engine.breakawayFraction, 0.001f)
        assertEquals(9.0f, engine.breakawayDp, 0.01f)

        engine.startDrag()
        // Halfway to breakaway: stays in slot 0 with crisp, responsive nonlinear preview.
        val half = engine.onDragDelta(engine.breakawayDp * 0.5f)
        assertEquals(0, half.activeIndex)
        assertEquals(0, half.stepDelta)
        val expectedHalf = 0.28f * 0.5.pow(1.30).toFloat()
        assertEquals(expectedHalf, half.previewOffset, 0.0005f)
        assertEquals(expectedHalf, half.targetVisualPos, 0.0005f)

        // Just under breakaway: still locked to slot 0, releasing snaps cleanly back to 0.
        val nearEdge = engine.onDragDelta(engine.breakawayDp * 0.45f)
        assertEquals(0, nearEdge.activeIndex)
        assertEquals(0, nearEdge.stepDelta)
        assertTrue(nearEdge.previewOffset in expectedHalf..0.28f)

        val release = engine.endDrag(velocityDpPerSec = 40f)
        assertEquals(0, release.activeIndex)
        assertEquals(0, release.flickStepDelta)
        assertEquals(0f, release.targetVisualPos, 0.0001f)
        assertFalse(engine.isDragging)
    }

    @Test
    fun compactHundredDpTravelCyclesAllFiveSlotsInBothDirections() {
        val engine = RotaryDetentEngine()
        engine.startDrag()

        // Cross forward breakaway (~9dp) -> snaps to slot 1.
        val first = engine.onDragDelta(9.5f)
        assertEquals(1, first.activeIndex)
        assertEquals(1, first.unwrappedIndex)
        assertEquals(1, first.stepDelta)

        // Continuous drag of 4 more 20dp detents cycles cleanly back to slot 0 (total ~89.5dp).
        val step2 = engine.onDragDelta(20f)
        assertEquals(2, step2.activeIndex)
        assertEquals(1, step2.stepDelta)

        val step3 = engine.onDragDelta(20f)
        assertEquals(3, step3.activeIndex)

        val step4 = engine.onDragDelta(20f)
        assertEquals(4, step4.activeIndex)

        val step5 = engine.onDragDelta(20f)
        assertEquals(0, step5.activeIndex)
        assertEquals(5, step5.unwrappedIndex)

        engine.endDrag(0f)

        // Reverse drag wraps cleanly from 0 -> 4 -> 3.
        engine.startDrag()
        val back1 = engine.onDragDelta(-9.5f)
        assertEquals(4, back1.activeIndex)
        assertEquals(4, back1.unwrappedIndex)
        assertEquals(-1, back1.stepDelta)

        val back2 = engine.onDragDelta(-20f)
        assertEquals(3, back2.activeIndex)
        assertEquals(3, back2.unwrappedIndex)
        assertEquals(-1, back2.stepDelta)
        engine.endDrag(0f)
    }

    @Test
    fun hysteresisPreventsChatterRightAfterDetentBreakaway() {
        val engine = RotaryDetentEngine()
        engine.startDrag()

        val step = engine.onDragDelta(9.2f)
        assertEquals(1, step.activeIndex)
        assertEquals(1, step.stepDelta)

        // Small reverse jitter (< (0.45 + 0.12) * 20 = 11.4dp) must NOT bounce back to 0.
        val jitter = engine.onDragDelta(-10f)
        assertEquals(1, jitter.activeIndex)
        assertEquals(0, jitter.stepDelta)

        // Intentional reverse past hysteresis threshold returns cleanly to 0.
        val intentionalBack = engine.onDragDelta(-3f)
        assertEquals(0, intentionalBack.activeIndex)
        assertEquals(-1, intentionalBack.stepDelta)
    }

    @Test
    fun singleLargeDragDeltaStepsMultipleDetentsAccurately() {
        val engine = RotaryDetentEngine()
        engine.startDrag()
        // First breakaway (9.0) + 2 full detents (40.0) = 49.0 -> 51dp advances 3 slots cleanly.
        val multi = engine.onDragDelta(51f)
        assertEquals(3, multi.stepDelta)
        assertEquals(3, multi.activeIndex)
        assertEquals(3, multi.unwrappedIndex)
    }

    @Test
    fun highVelocityFlickAdvancesOneExtraDetentOnRelease() {
        val engine = RotaryDetentEngine()
        engine.startDrag()
        val pre = engine.onDragDelta(5f)
        assertEquals(0, pre.activeIndex)

        val flick = engine.endDrag(velocityDpPerSec = 520f)
        assertEquals(1, flick.activeIndex)
        assertEquals(1, flick.flickStepDelta)
        assertEquals(1f, flick.targetVisualPos, 0.0001f)

        // Tiny jitter below flickMinDragDp must NOT trigger a flick even at high velocity.
        engine.startDrag()
        engine.onDragDelta(2f)
        val tiny = engine.endDrag(velocityDpPerSec = 900f)
        assertEquals(1, tiny.activeIndex)
        assertEquals(0, tiny.flickStepDelta)
    }

    @Test
    fun clickSelectionUsesShortestCyclicPath() {
        assertEquals(0, shortestCycleDelta(0, 0, 5))
        assertEquals(1, shortestCycleDelta(0, 1, 5))
        assertEquals(2, shortestCycleDelta(0, 2, 5))
        assertEquals(-2, shortestCycleDelta(0, 3, 5))
        assertEquals(-1, shortestCycleDelta(0, 4, 5))
        assertEquals(1, shortestCycleDelta(4, 0, 5))
        assertEquals(2, shortestCycleDelta(4, 1, 5))

        val engine = RotaryDetentEngine(initialSlot = 0)
        assertEquals(
            listOf(DrawerMode.DEVICES, DrawerMode.DOWNLOADS, DrawerMode.SESSIONS, DrawerMode.FILES, DrawerMode.CHANGES),
            (-2..2).map(DrawerMode::fromIndex),
        )
        assertEquals(-1, engine.selectSlot(DrawerMode.DOWNLOADS.index))
        assertEquals(DrawerMode.DOWNLOADS.index, engine.activeIndex)
        assertEquals(-1, engine.unwrappedIndex)

        assertEquals(2, engine.selectSlot(DrawerMode.FILES.index))
        assertEquals(DrawerMode.FILES.index, engine.activeIndex)
        assertEquals(1, engine.unwrappedIndex)
    }

    @Test
    fun slotLayoutAnchorsActiveAtSlotZeroWithSteppedDecayAndSeamlessWrap() {
        val rest = RotaryDetentEngine.slotLayout(0f, 5)
        assertEquals(5, rest.size)
        // Slot 0 is active anchor.
        assertEquals(0f, rest[0].position, 0.0001f)
        assertEquals(1.00f, rest[0].alpha, 0.001f)
        assertEquals(1.00f, rest[0].scale, 0.001f)
        assertEquals(1.00f, rest[0].pillAlpha, 0.001f)

        // Monotonic stepped decay across slots 0..4 with high OLED legibility.
        for (i in 0 until 4) {
            assertTrue("alpha decays $i -> ${i + 1}", rest[i].alpha > rest[i + 1].alpha)
            assertTrue("scale decays $i -> ${i + 1}", rest[i].scale > rest[i + 1].scale)
            assertEquals((i + 1).toFloat(), rest[i + 1].position, 0.0001f)
        }
        assertEquals(0.74f, rest[1].alpha, 0.001f)
        assertEquals(0.56f, rest[2].alpha, 0.001f)
        assertEquals(0.42f, rest[3].alpha, 0.001f)
        assertEquals(0.30f, rest[4].alpha, 0.001f)

        // At visualPos = 1.0, slot 1 becomes the left anchor and slot 0 wraps seamlessly to slot 4.
        val shifted = RotaryDetentEngine.slotLayout(1f, 5)
        assertEquals(0f, shifted[1].position, 0.0001f)
        assertEquals(1f, shifted[1].alpha, 0.001f)
        assertEquals(4f, shifted[0].position, 0.0001f)
        assertEquals(0.30f, shifted[0].alpha, 0.001f)

        // Mid-transition continuity: no alpha jumps or NaN across a full negative-to-positive sweep.
        var prev = RotaryDetentEngine.slotLayout(-2f, 5)
        for (step in -199..300) {
            val cur = RotaryDetentEngine.slotLayout(step / 100f, 5)
            for (slot in 0 until 5) {
                assertTrue(cur[slot].alpha in 0f..1f)
                assertTrue(cur[slot].scale.isFinite())
                assertTrue(abs(cur[slot].alpha - prev[slot].alpha) < 0.08f)
            }
            prev = cur
        }
    }

    @Test
    fun contentSwipePhasesMatchOneToOneWheelPosition() {
        val rest = RotaryDetentEngine.contentSwipe(0f, 5)
        assertEquals(0, rest.baseSlot)
        assertEquals(1, rest.nextSlot)
        assertEquals(0f, rest.progress, 0.0001f)
        assertEquals(0f, rest.baseTranslationXFraction, 0.0001f)
        assertEquals(1f, rest.baseAlpha, 0.0001f)
        assertEquals(1f, rest.baseScale, 0.0001f)

        val mid = RotaryDetentEngine.contentSwipe(2.5f, 5)
        assertEquals(2, mid.baseSlot)
        assertEquals(3, mid.nextSlot)
        assertEquals(0.5f, mid.progress, 0.0001f)
        assertEquals(-0.5f, mid.baseTranslationXFraction, 0.0001f)
        assertEquals(0.5f, mid.nextTranslationXFraction, 0.0001f)
        assertEquals(0.725f, mid.baseAlpha, 0.001f)
        assertEquals(0.725f, mid.nextAlpha, 0.001f)
        assertEquals(0.985f, mid.baseScale, 0.001f)
        assertEquals(0.985f, mid.nextScale, 0.001f)

        // Negative preview pulls slot 0 slightly right (+0.08w) while slot 4 peeks on the left.
        val negPreview = RotaryDetentEngine.contentSwipe(-0.08f, 5)
        assertEquals(4, negPreview.baseSlot)
        assertEquals(0, negPreview.nextSlot)
        assertEquals(0.08f, negPreview.nextTranslationXFraction, 0.001f)
        assertEquals(-0.92f, negPreview.baseTranslationXFraction, 0.001f)
    }

    @Test
    fun rightEdgeThreeStateGestureClassifierIsMutuallyExclusive() {
        // Under touch slop -> tap candidate (UNDECIDED).
        assertEquals(RightEdgeGestureAxis.UNDECIDED, classifyRightEdgeGesture(3f, 4f, 12f, true))
        // Horizontal or equal -> horizontal close.
        assertEquals(RightEdgeGestureAxis.HORIZONTAL_CLOSE, classifyRightEdgeGesture(-18f, 6f, 12f, true))
        assertEquals(RightEdgeGestureAxis.HORIZONTAL_CLOSE, classifyRightEdgeGesture(-14f, 14f, 12f, true))
        // Vertical dominant -> rotary wheel.
        assertEquals(RightEdgeGestureAxis.VERTICAL_WHEEL, classifyRightEdgeGesture(4f, -18f, 12f, true))
        assertEquals(RightEdgeGestureAxis.VERTICAL_WHEEL, classifyRightEdgeGesture(-8f, 20f, 12f, true))
        // Disabled wheel falls back to horizontal close.
        assertEquals(RightEdgeGestureAxis.HORIZONTAL_CLOSE, classifyRightEdgeGesture(4f, -24f, 12f, false))
    }
}
