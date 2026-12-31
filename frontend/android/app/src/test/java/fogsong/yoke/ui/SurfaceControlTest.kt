package fogsong.yoke.ui

import android.content.ComponentName
import android.content.pm.ActivityInfo
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.unit.IntSize
import fogsong.yoke.data.model.CenterUiState
import fogsong.yoke.MainActivity
import fogsong.yoke.data.model.RemoteSurfaceInfo
import fogsong.yoke.ui.screens.surface.SurfaceInput
import fogsong.yoke.ui.screens.surface.SurfaceKey
import fogsong.yoke.ui.screens.surface.SurfaceMapping
import fogsong.yoke.ui.screens.surface.SurfaceModifier
import fogsong.yoke.ui.screens.surface.ownsSurface
import fogsong.yoke.surface.SurfaceFrameRegion
import fogsong.yoke.surface.SurfaceQuality
import fogsong.yoke.surface.surfaceViewport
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

    @Test fun hidingToolsNeverReenablesRemoteTouchWhilePanning() {
        val controls = fogsong.yoke.ui.screens.surface.SurfaceInteraction(true)
        controls.toggle()
        controls.select(fogsong.yoke.ui.screens.surface.SurfaceTool.PAN)
        controls.toggle()
        assertEquals(fogsong.yoke.ui.screens.surface.SurfaceTool.PAN, controls.tool)
        controls.toggle()
        assertEquals(fogsong.yoke.ui.screens.surface.SurfaceTool.PAN, controls.tool)
    }

    @Test
    fun scaledPannedCanvasMapsToRemotePixelsAndRejectsGutters() {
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

    @Test
    fun changingLeaseTargetOrGeometryCancelsPendingGestures() {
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

    @Test
    fun trackpadAndPcKeysUseExistingHumanInputContract() {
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
        assertEquals(150, sent[1].getInt("x"))
        assertEquals(-60, sent[2].getInt("deltaY"))
        assertEquals(890, sent[3].getInt("y2"))
        assertEquals(450L, sent[3].getLong("durationMs"))
        assertEquals("KeyC", sent[4].getString("code"))
        assertEquals("Control", sent[4].getJSONArray("modifiers").getString(0))
        assertEquals("F12", sent[5].getString("key"))
        assertEquals("Meta", sent[5].getJSONArray("modifiers").getString(0))
    }
}
