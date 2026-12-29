package fogsong.yoke.kernel

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotSame
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], manifest = Config.NONE)
class DeviceKernelLoaderTest {
    @Test fun sandboxCallsHostJniThroughTheSharedLoader() {
        assertNotSame(javaClass.classLoader, DeviceKernel::class.java.classLoader)
        assertEquals(123, DeviceKernel.windowEnd(123, 0, 1))
    }
}
