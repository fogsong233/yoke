package fogsong.yoke.ui

import android.content.ComponentName
import android.content.pm.ActivityInfo
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.unit.IntSize
import fogsong.yoke.MainActivity
import fogsong.yoke.data.auth.AppearanceStore
import fogsong.yoke.data.model.CenterUiState
import fogsong.yoke.data.model.RemoteSurfaceInfo
import fogsong.yoke.surface.SurfaceFrameRegion
import fogsong.yoke.surface.SurfaceQuality
import fogsong.yoke.surface.rankDecoderCodecs
import fogsong.yoke.surface.rankEncoderCodecs
import fogsong.yoke.surface.surfaceViewport
import org.webrtc.VideoCodecInfo
import fogsong.yoke.ui.screens.main.isTabletWorkspace
import fogsong.yoke.ui.screens.stage.StageTouchCoordinator
import fogsong.yoke.ui.screens.surface.RemoteAutoTakeoverPolicy
import fogsong.yoke.ui.screens.surface.RemoteModifierState
import fogsong.yoke.ui.screens.surface.RemoteViewportState
import fogsong.yoke.ui.screens.surface.SurfaceInput
import fogsong.yoke.ui.screens.surface.SurfaceKey
import fogsong.yoke.ui.screens.surface.SurfaceMapping
import fogsong.yoke.ui.screens.surface.SurfaceModifier
import fogsong.yoke.ui.screens.surface.TwoFingerGestureKind
import fogsong.yoke.ui.screens.surface.ViewportInsets
import fogsong.yoke.ui.screens.surface.VirtualMousePart
import fogsong.yoke.ui.screens.surface.classifyTwoFingerGesture
import fogsong.yoke.ui.screens.surface.clampCrossScrollStick
import fogsong.yoke.ui.screens.surface.computeVirtualMouseLayout
import fogsong.yoke.ui.screens.surface.computeSurfaceLayerTransform
import fogsong.yoke.ui.screens.surface.fitContentRect
import fogsong.yoke.ui.screens.surface.hitTestVirtualMouse
import fogsong.yoke.ui.screens.surface.ownsSurface
import fogsong.yoke.ui.screens.surface.virtualMouseCursorViewPos
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class SurfaceControlTest {
    @Test fun mainActivityHandlesRotationAndDisplayResizing() {
        val context = RuntimeEnvironment.getApplication()
        val activity = context.packageManager.getActivityInfo(ComponentName(context, MainActivity::class.java), 0)
        val expected = ActivityInfo.CONFIG_ORIENTATION or ActivityInfo.CONFIG_SCREEN_SIZE or
            ActivityInfo.CONFIG_SCREEN_LAYOUT or ActivityInfo.CONFIG_SMALLEST_SCREEN_SIZE or ActivityInfo.CONFIG_KEYBOARD_HIDDEN
        assertEquals(expected, activity.configChanges and expected)
    }

    @Test fun cropped4kFrameRestrictsInputButKeepsDesktopCoordinates() {
        val remote = IntSize(3840, 2160)
        val crop = SurfaceFrameRegion(1920, 1080, 960, 540)
        val sent = mutableListOf<JSONObject>()
        val input = SurfaceInput({ crop.contains(it.x, it.y) }) { sent.add(it) }
        for (bounds in listOf(Rect(-1920f, -1080f, 1920f, 1080f), Rect(-4200f, -2400f, 3480f, 1920f))) {
            val view = SurfaceMapping(bounds, remote)
            val target = Offset(2400f, 1350f)
            val anchor = view.toRemote(view.toView(target))!!
            val black = view.toRemote(view.toView(Offset(1200f, 1350f)))!!
            assertTrue(input.click(anchor))
            assertTrue(input.scroll(anchor, Offset(0f, 20f)))
            assertTrue(input.drag(anchor, Offset(2405f, 1380f), 50))
            assertFalse(input.click(black))
            assertFalse(input.scroll(black, Offset(0f, 20f)))
            assertFalse(input.drag(anchor, black, 50))
        }
        assertEquals(listOf("click", "scroll", "swipe", "click", "scroll", "swipe"), sent.map { it.getString("type") })
        assertEquals(2400, sent.first().getInt("x"))
        val cropped = surfaceViewport(Rect(-1920f, -1080f, 1920f, 1080f), IntSize(960, 540), SurfaceQuality.ORIGINAL)!!
        assertEquals(500000, cropped.region?.left)
        assertEquals(500000, cropped.region?.top)
        assertEquals(750000, cropped.region?.right)
        assertEquals(750000, cropped.region?.bottom)
    }

    @Test fun scaledPannedCanvasMapsToRemotePixelsAndRejectsGutters() {
        val size = IntSize(3840, 2160)
        val fitted = SurfaceMapping(Rect(0f, 500f, 720f, 905f), size)
        assertNull(fitted.toRemote(Offset(350f, 450f)))
        assertEquals(Offset(1920f, 1080f), fitted.toRemote(Offset(360f, 702.5f)))
        val panned = SurfaceMapping(Rect(-1024.75f, -511.5f, 2815.25f, 1648.5f), size)
        val target = Offset(1376f, 810f)
        assertEquals(Offset(351.25f, 298.5f), panned.toView(target))
        assertEquals(target, panned.toRemote(panned.toView(target)))
        assertEquals(Offset(3839f, 0f), panned.toRemote(Offset(5000f, -2000f), clamp = true))
        assertNull(SurfaceMapping(Rect.Zero, size).toRemote(target))
    }

    @Test fun changingLeaseTargetOrGeometryCancelsPendingGestures() {
        val display = RemoteSurfaceInfo("screen", "pc", "desktop", "Main", 3840, 2160,
            true, "human", leaseHolder = "human", leaseId = "current")
        val state = CenterUiState(connected = true, activeSurfaceId = display.id, activeSurfaceHostId = display.hostId,
            surfaces = listOf(display), surfaceGeometryEpoch = 4)
        assertTrue(state.ownsSurface(display, 4))
        assertFalse(state.ownsSurface(display, 3))
        val known = display.copy(geometryEpoch = 4)
        assertTrue(state.copy(surfaces = listOf(known)).ownsSurface(known, 4))
        assertFalse(state.copy(surfaces = listOf(known), surfaceGeometryEpoch = 5).ownsSurface(known, 5))
        assertFalse(state.copy(surfaces = listOf(known.copy(width = 1920))).ownsSurface(known, 4))
        assertFalse(state.copy(activeSurfaceHostId = "other").ownsSurface(display, 4))
        assertFalse(state.copy(connected = false).ownsSurface(display, 4))
        assertFalse(state.copy(surfaces = listOf(display.copy(leaseId = "replacement"))).ownsSurface(display, 4))
        assertFalse(state.copy(surfaces = listOf(display.copy(leaseHolder = "ai"))).ownsSurface(display, 4))
        assertFalse(state.copy(surfaces = listOf(display.copy(projection = "requesting"))).ownsSurface(display, 4))
    }

    @Test fun trackpadAndPcKeysUseExistingHumanInputContract() {
        val sent = mutableListOf<JSONObject>()
        val input = SurfaceInput { sent.add(it) }
        val at = Offset(150f, 560f)
        input.click(at, right = true)
        input.move(at)
        input.scroll(at, Offset(1f, -60f))
        input.drag(at, Offset(270f, 890f), 450L)
        input.key(SurfaceKey("c", code = "KeyC"), setOf(SurfaceModifier.CTRL))
        input.key(SurfaceKey("F12"), setOf(SurfaceModifier.WIN, SurfaceModifier.SHIFT))
        assertFalse(input.text(""))
        assertFalse(input.text("a".repeat(16_385)))
        assertFalse(input.navigate("x".repeat(8_191)))
        assertFalse(input.navigate(" "))
        assertEquals(listOf("click", "move", "scroll", "swipe", "key", "key"), sent.map { it.getString("type") })
        assertEquals("right", sent[0].getString("button"))
        assertFalse(sent[0].has("modifiers"))
        assertEquals(150, sent[1].getInt("x"))
        assertEquals(-60, sent[2].getInt("deltaY"))
        assertFalse(sent[2].has("modifiers"))
        assertEquals(890, sent[3].getInt("y2"))
        assertEquals(450L, sent[3].getLong("durationMs"))
        assertEquals("KeyC", sent[4].getString("code"))
        assertEquals("Control", sent[4].getJSONArray("modifiers").getString(0))
        assertEquals("F12", sent[5].getString("key"))
        assertEquals("Meta", sent[5].getJSONArray("modifiers").getString(0))
    }

    @Test fun rotatedPhoneNeverEntersTabletThreePaneLayoutAndTouchLockIsolatesRemoteScreen() {
        // Portrait & landscape phone dimensions must stay in phone layout so exiting fullscreen
        // after rotating never pops open the tablet left drawer sidebar.
        assertFalse(isTabletWorkspace(393f, 852f))
        assertFalse(isTabletWorkspace(852f, 393f))
        assertFalse(isTabletWorkspace(932f, 430f))
        // Real tablets & unfolded foldables keep multi-pane workspace layout.
        assertTrue(isTabletWorkspace(800f, 1280f))
        assertTrue(isTabletWorkspace(1280f, 800f))
        assertTrue(isTabletWorkspace(710f, 840f))

        val coordinator = StageTouchCoordinator()
        assertFalse(coordinator.isTouchLocked())
        assertFalse(coordinator.canActiveStageScrollHorizontally(30f))
        val firstOwner = Any()
        val secondOwner = Any()
        coordinator.acquireTouchLock("screen:pc/desktop:primary", firstOwner)
        assertTrue(coordinator.isTouchLocked())
        assertTrue(coordinator.hasActiveStageScroller())
        assertTrue(coordinator.canActiveStageScrollHorizontally(30f))
        assertTrue(coordinator.canActiveStageScrollHorizontally(-30f))
        // Replacing owner token prevents a stale dispose from dropping the active lock.
        coordinator.acquireTouchLock("screen:pc/desktop:primary", secondOwner)
        coordinator.releaseTouchLock("screen:pc/desktop:primary", firstOwner)
        assertTrue(coordinator.isTouchLocked())
        coordinator.releaseTouchLock("screen:pc/desktop:primary", secondOwner)
        assertFalse(coordinator.isTouchLocked())
        assertFalse(coordinator.canActiveStageScrollHorizontally(30f))
    }

    @Test fun autoTakeoverPolicyRespectsSettingsAiLeaseAndManualRelease() {
        assertTrue(
            RemoteAutoTakeoverPolicy.shouldAutoTakeover(
                enabled = true, ready = true, controlMode = "idle", leaseHolder = null,
                waitingForApproval = false, manuallyReleased = false, alreadyAttempted = false,
            ),
        )
        // Never steals control while an Agent is active.
        assertFalse(
            RemoteAutoTakeoverPolicy.shouldAutoTakeover(
                enabled = true, ready = true, controlMode = "ai", leaseHolder = "ai",
                waitingForApproval = false, manuallyReleased = false, alreadyAttempted = false,
            ),
        )
        // Disabled in Settings.
        assertFalse(
            RemoteAutoTakeoverPolicy.shouldAutoTakeover(
                enabled = false, ready = true, controlMode = "idle", leaseHolder = null,
                waitingForApproval = false, manuallyReleased = false, alreadyAttempted = false,
            ),
        )
        // Respects explicit user release and avoids retry loops.
        assertFalse(
            RemoteAutoTakeoverPolicy.shouldAutoTakeover(
                enabled = true, ready = true, controlMode = "idle", leaseHolder = null,
                waitingForApproval = false, manuallyReleased = true, alreadyAttempted = false,
            ),
        )
        assertFalse(
            RemoteAutoTakeoverPolicy.shouldAutoTakeover(
                enabled = true, ready = true, controlMode = "idle", leaseHolder = null,
                waitingForApproval = false, manuallyReleased = false, alreadyAttempted = true,
            ),
        )
        assertFalse(
            RemoteAutoTakeoverPolicy.shouldAutoTakeover(
                enabled = true, ready = true, controlMode = "idle", leaseHolder = null,
                waitingForApproval = true, manuallyReleased = false, alreadyAttempted = false,
            ),
        )
        // Offscreen Stage screen while chatting must never auto-claim control.
        assertFalse(
            RemoteAutoTakeoverPolicy.shouldAutoTakeover(
                enabled = true, ready = true, controlMode = "idle", leaseHolder = null,
                waitingForApproval = false, manuallyReleased = false, alreadyAttempted = false,
                visible = false,
            ),
        )
    }

    @Test fun twoFingerGestureDisambiguatesParallelScrollFromPinchZoom() {
        // Same-direction two-finger drag (even with realistic 12% finger-spacing wobble) locks to mouse scroll.
        assertEquals(
            TwoFingerGestureKind.TWO_FINGER_SCROLL,
            classifyTwoFingerGesture(
                initialSpan = 100f, currentSpan = 112f, centroidTravel = 44f,
                touchSlop = 16f, canScroll = true,
                finger1Travel = Offset(2f, 46f), finger2Travel = Offset(10f, 42f),
            ),
        )
        // Same-direction horizontal two-finger drag also locks to scroll, never pan.
        assertEquals(
            TwoFingerGestureKind.TWO_FINGER_SCROLL,
            classifyTwoFingerGesture(
                initialSpan = 160f, currentSpan = 165f, centroidTravel = 48f,
                touchSlop = 16f, canScroll = true,
                finger1Travel = Offset(-46f, 2f), finger2Travel = Offset(-50f, -1f),
            ),
        )
        // Opposite-direction spread / pinch locks to pure focal zoom.
        assertEquals(
            TwoFingerGestureKind.PINCH_ZOOM,
            classifyTwoFingerGesture(
                initialSpan = 200f, currentSpan = 258f, centroidTravel = 8f,
                touchSlop = 16f, canScroll = true,
                finger1Travel = Offset(-28f, -4f), finger2Travel = Offset(30f, 4f),
            ),
        )
        // View-only mode: opposing spread still zooms, while same-direction two-finger never pans/zooms.
        assertEquals(
            TwoFingerGestureKind.PINCH_ZOOM,
            classifyTwoFingerGesture(
                initialSpan = 200f, currentSpan = 260f, centroidTravel = 6f,
                touchSlop = 16f, canScroll = false,
                finger1Travel = Offset(-30f, 0f), finger2Travel = Offset(30f, 0f),
            ),
        )
        assertEquals(
            TwoFingerGestureKind.TWO_FINGER_SCROLL,
            classifyTwoFingerGesture(
                initialSpan = 200f, currentSpan = 204f, centroidTravel = 48f,
                touchSlop = 16f, canScroll = false,
                finger1Travel = Offset(0f, 48f), finger2Travel = Offset(0f, 46f),
            ),
        )
        // Micro jitter below slop stays undecided.
        assertEquals(
            TwoFingerGestureKind.UNDECIDED,
            classifyTwoFingerGesture(
                initialSpan = 200f, currentSpan = 202f, centroidTravel = 6f,
                touchSlop = 16f, canScroll = true,
                finger1Travel = Offset(0f, 6f), finger2Travel = Offset(0f, 5f),
            ),
        )
    }

    @Test fun leftModifierRailSupportsHoldLatchAndPointerModifiers() {
        val mod = RemoteModifierState()
        // 1. Scroll mode: quick tap latches/unlatches; press-and-hold used releases cleanly.
        mod.onScrollPressDown(1000L)
        assertTrue(mod.scrollModeActive)
        mod.onScrollPressUp(1120L)
        assertTrue(mod.scrollLatched)
        assertTrue(mod.scrollModeActive)
        mod.onScrollPressDown(2000L)
        mod.onScrollPressUp(2090L)
        assertFalse(mod.scrollModeActive)
        mod.onScrollPressDown(3000L)
        mod.markScrollUsed()
        mod.onScrollPressUp(3100L)
        assertFalse(mod.scrollModeActive)

        // 2. Right-click box: hold while tapping sends right-click and releases on lift.
        mod.onRightClickPressDown(4000L)
        assertTrue(mod.consumeClickRight())
        mod.onRightClickPressUp(4100L)
        assertFalse(mod.rightClickActive)
        // Quick unused tap arms one-shot right-click and clears after 1 click.
        mod.onRightClickPressDown(5000L)
        mod.onRightClickPressUp(5100L)
        assertTrue(mod.rightClickOneShot)
        assertTrue(mod.consumeClickRight())
        assertFalse(mod.rightClickActive)

        // 3. Ctrl box: hold keeps Ctrl active for click/scroll/drag.
        val sent = mutableListOf<JSONObject>()
        val input = SurfaceInput { sent.add(it) }
        mod.onCtrlPressDown(6000L)
        assertEquals(setOf(SurfaceModifier.CTRL), mod.activeModifiers)
        input.click(Offset(100f, 200f), modifiers = mod.activeModifiers)
        input.scroll(Offset(100f, 200f), Offset(0f, -120f), modifiers = mod.activeModifiers)
        input.drag(Offset(100f, 200f), Offset(200f, 260f), 180L, modifiers = mod.activeModifiers)
        mod.markCtrlUsed()
        mod.onCtrlPressUp(6150L)
        assertFalse(mod.ctrlActive)
        assertEquals("Control", sent[0].getJSONArray("modifiers").getString(0))
        assertEquals("Control", sent[1].getJSONArray("modifiers").getString(0))
        assertEquals("Control", sent[2].getJSONArray("modifiers").getString(0))
    }

    @Test fun viewportTransformZoomsAroundFocalPointReclaimsPillarboxAndShiftsForLandscapeIme() {
        val viewport = IntSize(2400, 1080)
        val remote = IntSize(1920, 1080)
        val insets = ViewportInsets(leftPx = 112f, rightPx = 112f)
        val state = RemoteViewportState()

        // At 1.0x desktop sits cleanly between left modifier rail and right dock rail.
        val fit = state.bounds(viewport, remote, insets, imeInsetPx = 0f, rightRailPxWhenZoomed = 112f)
        assertTrue(fit.left >= 111.9f)
        assertTrue(fit.right <= 2400f - 111.9f)
        assertEquals(1080f, fit.height, 0.5f)

        // Pinch-zoom around focal point keeps focal pixel steady and reclaims left pillarbox.
        val focal = Offset(600f, 540f)
        val beforeRemote = SurfaceMapping(fit, remote).toRemote(focal)!!
        state.applyTransform(
            viewport = viewport, remote = remote, baseInsets = insets, imeInsetPx = 0f,
            rightRailPxWhenZoomed = 112f, centroid = focal, zoomFactor = 2.4f, panDelta = Offset.Zero,
        )
        val zoomed = state.bounds(viewport, remote, insets, imeInsetPx = 0f, rightRailPxWhenZoomed = 112f)
        assertTrue("Expected zoomed desktop to reclaim left pillarbox", zoomed.left <= 0f)
        val afterView = SurfaceMapping(zoomed, remote).toView(beforeRemote)
        assertEquals(focal.x, afterView.x, 2f)
        assertEquals(focal.y, afterView.y, 2f)

        // Landscape IME opens (occupying bottom 680px -> top 400px visible strip):
        // Tapping near bottom of remote desktop (y=980) auto-shifts viewport upward so it is visible!
        state.reset()
        val bottomChatBox = Offset(960f, 980f)
        state.ensureAnchorVisibleAboveIme(
            viewport = viewport, remote = remote, baseInsets = insets,
            imeInsetPx = 680f, rightRailPxWhenZoomed = 0f, anchorRemote = bottomChatBox,
        )
        val shifted = state.bounds(viewport, remote, insets, imeInsetPx = 680f, rightRailPxWhenZoomed = 0f)
        val shiftedAnchor = SurfaceMapping(shifted, remote).toView(bottomChatBox)
        assertTrue("Anchor must rise above IME (${shiftedAnchor.y} < 400)", shiftedAnchor.y in 10f..390f)
        // Closing IME reclamps cleanly back to full fit.
        state.reclamp(viewport, remote, insets, imeInsetPx = 0f, rightRailPxWhenZoomed = 112f)
        val restored = state.bounds(viewport, remote, insets, imeInsetPx = 0f, rightRailPxWhenZoomed = 112f)
        assertEquals(0f, restored.top, 0.5f)
        assertEquals(1080f, restored.bottom, 0.5f)

        // GPU graphicsLayer transform maps fixed 1.0x baseRect corners onto exact 10x contentBounds
        // without ever resizing the underlying TextureView.
        val baseRect = fitContentRect(viewport, remote, insets)
        state.applyTransform(
            viewport = viewport, remote = remote, baseInsets = insets, imeInsetPx = 0f,
            rightRailPxWhenZoomed = 112f, centroid = Offset(1200f, 540f), zoomFactor = 10f, panDelta = Offset.Zero,
        )
        val maxZoomBounds = state.bounds(viewport, remote, insets, imeInsetPx = 0f, rightRailPxWhenZoomed = 112f)
        val layer = computeSurfaceLayerTransform(baseRect, maxZoomBounds)
        assertEquals(10f, layer.scaleX, 0.01f)
        assertEquals(10f, layer.scaleY, 0.01f)
        val mappedLeft = baseRect.center.x - (baseRect.width / 2f) * layer.scaleX + layer.translationX
        val mappedTop = baseRect.center.y - (baseRect.height / 2f) * layer.scaleY + layer.translationY
        assertEquals(maxZoomBounds.left, mappedLeft, 0.5f)
        assertEquals(maxZoomBounds.top, mappedTop, 0.5f)
    }

    @Test fun virtualMouseHitTestsPartsAndKeepsOffsetCursorInsideVisibleBounds() {
        assertEquals(VirtualMousePart.LEFT_BUTTON, hitTestVirtualMouse(Offset(18f, 20f), 92f, 132f))
        assertEquals(VirtualMousePart.RIGHT_BUTTON, hitTestVirtualMouse(Offset(76f, 20f), 92f, 132f))
        assertEquals(VirtualMousePart.SCROLL_WHEEL, hitTestVirtualMouse(Offset(46f, 30f), 92f, 132f))
        assertEquals(VirtualMousePart.PALM, hitTestVirtualMouse(Offset(46f, 96f), 92f, 132f))

        val visible = Rect(100f, 0f, 1800f, 1080f)
        assertEquals(
            Offset(478f, 276f),
            virtualMouseCursorViewPos(Offset(500f, 300f), Offset(-22f, -24f), visible),
        )
        // Near left/top edge clamps cleanly inside visible desktop bounds.
        assertEquals(
            Offset(100f, 0f),
            virtualMouseCursorViewPos(Offset(110f, 10f), Offset(-22f, -24f), visible),
        )
        // Dragging down past the bottom edge pins the frosted mouse body at the bottom while
        // the pointer smoothly extends below the body to reach the very bottom taskbar (y = 1080).
        val viewport = IntSize(2000, 1080)
        val mid = computeVirtualMouseLayout(
            rawCursor = Offset(600f, 400f),
            cursorOffsetFromBody = Offset(-22f, -24f),
            visibleContentBounds = visible,
            viewport = viewport,
            rightMarginPx = 112f,
            imeInsetPx = 0f,
            bodyW = 92f,
            bodyH = 132f,
        )
        assertEquals(Offset(600f, 400f), mid.cursorView)
        assertEquals(Offset(622f, 424f), mid.bodyTopLeft)
        val bottomEdge = computeVirtualMouseLayout(
            rawCursor = Offset(1795f, 1078f),
            cursorOffsetFromBody = Offset(-22f, -24f),
            visibleContentBounds = visible,
            viewport = viewport,
            rightMarginPx = 112f,
            imeInsetPx = 0f,
            bodyW = 92f,
            bodyH = 132f,
        )
        assertEquals(Offset(1795f, 1078f), bottomEdge.cursorView)
        assertEquals(1080f - 132f - 8f, bottomEdge.bodyTopLeft.y, 0.5f)
        assertEquals(2000f - 112f - 92f - 8f, bottomEdge.bodyTopLeft.x, 0.5f)
        assertTrue(bottomEdge.cursorView.y > bottomEdge.bodyTopLeft.y + 132f)
        // 4-way `+` scroll track locks puck strictly onto vertical or horizontal arm.
        assertEquals(Offset(0f, -30f), clampCrossScrollStick(Offset(8f, -30f), 42f))
        assertEquals(Offset(42f, 0f), clampCrossScrollStick(Offset(60f, 12f), 42f))
    }

    @Test fun appearanceStoreDefaultsAndPersistsAutoTakeoverRemote() {
        val context = RuntimeEnvironment.getApplication()
        val store = AppearanceStore.create(context)
        assertTrue(store.state.value.autoTakeoverRemote)
        store.update { it.copy(autoTakeoverRemote = false) }
        assertFalse(AppearanceStore.create(context).state.value.autoTakeoverRemote)
        store.update { it.copy(autoTakeoverRemote = true) }
        assertTrue(AppearanceStore.create(context).state.value.autoTakeoverRemote)
    }

    @Test fun surfaceInputSupportsLiveDownAndUpAndCodecRankingPrefersHardware() {
        val sent = mutableListOf<JSONObject>()
        val input = SurfaceInput({ it.x in 0f..1919f && it.y in 0f..1079f }) { sent.add(it) }
        assertTrue(input.down(Offset(100f, 200f), "right", setOf(SurfaceModifier.CTRL)))
        assertTrue(input.up(Offset(300f, 400f), "right"))
        assertTrue(input.up(null, "left"))
        assertEquals("down", sent[0].getString("type"))
        assertEquals("right", sent[0].getString("button"))
        assertEquals("Control", sent[0].getJSONArray("modifiers").getString(0))
        assertEquals(300, sent[1].getInt("x"))
        assertEquals("up", sent[2].getString("type"))
        assertFalse(sent[2].has("x"))

        fun codec(name: String, params: Map<String, String> = emptyMap()) =
            VideoCodecInfo(name, params, emptyList())
        val hwVp8 = codec("VP8")
        val hwH264Base = codec("H264", mapOf("profile-level-id" to "42e01f"))
        val hwH264High = codec("H264", mapOf("profile-level-id" to "640c1f"))
        val hwH265 = codec("H265")
        val hwAv1 = codec("AV1")
        val swAv1 = codec("AV1", mapOf("sw" to "1"))
        val swH265 = codec("H265", mapOf("sw" to "1"))
        val swVp8 = codec("VP8", mapOf("sw" to "1"))
        val swVp9 = codec("VP9", mapOf("sw" to "1"))

        val decoders = rankDecoderCodecs(
            hardware = listOf(hwVp8, hwH264Base, hwH264High, hwH265, hwAv1),
            software = listOf(swAv1, swH265, swVp9, swVp8),
        )
        assertEquals(listOf("AV1", "H265", "H264", "H264", "VP8", "VP9"), decoders.map { it.name })
        assertEquals("640c1f", decoders[2].params["profile-level-id"])

        val noHwAv1 = rankDecoderCodecs(
            hardware = listOf(hwH264Base),
            software = listOf(swAv1, swH265, swVp8),
        )
        assertEquals(listOf("H264", "VP8"), noHwAv1.map { it.name })

        val encoders = rankEncoderCodecs(
            hardware = listOf(hwVp8, hwH264High, hwH264Base),
            software = listOf(swVp9, codec("H264", mapOf("profile-level-id" to "42001f"))),
        )
        assertEquals(listOf("H264", "H264", "VP8", "H264", "VP9"), encoders.map { it.name })
        assertEquals("640c1f", encoders[0].params["profile-level-id"])
    }
}
