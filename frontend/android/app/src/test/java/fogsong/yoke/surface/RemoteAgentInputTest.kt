package fogsong.yoke.surface

import fogsong.yoke.core.json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class RemoteAgentInputTest {
    @Test fun usesAccessibilityIdsAndScreenCoordinates() {
        assertEquals(ScreenAction.Click("a7", null),
            remoteAgentInput(json("type" to "activate", "ref" to "a7")))
        assertEquals(ScreenAction.Text("a8", "hello", clear = true),
            remoteAgentInput(json("type" to "fill", "ref" to "a8", "text" to "hello")))
        assertEquals(ScreenAction.Click(null, ScreenPoint(45f, 60f)),
            remoteAgentInput(json("type" to "input", "input" to json("type" to "tap", "x" to 45, "y" to 60))))
    }

    @Test fun rejectsBrowserCommandsAndUnknownKeys() {
        assertThrows(IllegalArgumentException::class.java) {
            remoteAgentInput(json("type" to "input", "input" to json("type" to "navigate", "url" to "file:///")))
        }
        assertThrows(IllegalArgumentException::class.java) {
            remoteAgentInput(json("type" to "input", "input" to json("type" to "key", "key" to "POWER")))
        }
    }
}
