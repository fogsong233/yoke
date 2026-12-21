package com.arteam.node

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class YokeLogoTest {
    private fun render(id: Int, width: Int, height: Int): Bitmap {
        val drawable = checkNotNull(RuntimeEnvironment.getApplication().getDrawable(id))
        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        drawable.setBounds(0, 0, width, height)
        drawable.draw(Canvas(bitmap))
        return bitmap
    }

    @Test fun marksKeepTheirTransparentCounterAndDistinctFaces() {
        for ((id, face) in listOf(
            R.drawable.ic_yoke_mark_dark to 252,
            R.drawable.ic_yoke_mark_light to 80,
        )) {
            val bitmap = render(id, 400, 300)
            assertEquals(Color.TRANSPARENT, bitmap.getPixel(0, 0))
            assertEquals(Color.TRANSPARENT, bitmap.getPixel(200, 180))
            assertEquals(Color.rgb(face, face, face), bitmap.getPixel(136, 40))
            assertTrue(Color.red(bitmap.getPixel(164, 40)) in 1 until face)
        }
    }

    @Test fun launcherLayersRespectSystemMask() {
        val icon = render(R.drawable.ic_yoke_icon, 400, 400)
        assertEquals(Color.TRANSPARENT, icon.getPixel(0, 0))
        val black = Color.rgb(5, 5, 5)
        assertEquals(black, icon.getPixel(200, 200))
        assertEquals(black, render(R.drawable.ic_yoke_background, 108, 108).getPixel(0, 0))
        val foreground = render(R.drawable.ic_yoke_foreground, 432, 432)
        assertEquals(Color.rgb(252, 252, 252), foreground.getPixel(181, 157))
        for (y in 0 until 432) for (x in 0 until 432) {
            if (foreground.getPixel(x, y) != Color.TRANSPARENT) {
                assertTrue(Math.hypot(x - 215.5, y - 215.5) <= 132)
            }
        }
    }
}
