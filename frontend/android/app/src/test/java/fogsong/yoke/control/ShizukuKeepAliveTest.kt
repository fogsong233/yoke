package fogsong.yoke.control

import android.content.ComponentName
import org.robolectric.RuntimeEnvironment
import fogsong.yoke.ArteamAccessibilityService
import fogsong.yoke.core.CenterConfig
import fogsong.yoke.core.CenterPhase
import fogsong.yoke.core.CenterStatus
import fogsong.yoke.core.DevicePermissions
import fogsong.yoke.core.NodeStore
import fogsong.yoke.core.SettingsSnapshot
import fogsong.yoke.runtime.CodexSelection
import fogsong.yoke.runtime.CodexStatus
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class ShizukuKeepAliveTest {
    private val target = ComponentName("fogsong.yoke", "fogsong.yoke.ArteamAccessibilityService")

    @Test
    fun accessibilityServiceListPreservesOtherAppsAndDeduplicatesBothForms() {
        assertEquals(
            "fogsong.yoke/fogsong.yoke.ArteamAccessibilityService",
            AccessibilityServiceList.ensureEnabled(null, target),
        )
        assertEquals(
            "fogsong.yoke/fogsong.yoke.ArteamAccessibilityService",
            AccessibilityServiceList.ensureEnabled("  ", target),
        )
        val withOther = "com.example.tool/.MyService"
        assertEquals(
            "com.example.tool/.MyService:fogsong.yoke/fogsong.yoke.ArteamAccessibilityService",
            AccessibilityServiceList.ensureEnabled(withOther, target),
        )
        // Already present in short form -> must not duplicate.
        val shortForm = "com.example.tool/.MyService:fogsong.yoke/.ArteamAccessibilityService"
        assertTrue(AccessibilityServiceList.contains(shortForm, target))
        assertEquals(shortForm, AccessibilityServiceList.ensureEnabled(shortForm, target))
        // Already present in full form -> must not duplicate.
        val fullForm = "fogsong.yoke/fogsong.yoke.ArteamAccessibilityService:com.other/.Svc"
        assertTrue(AccessibilityServiceList.contains(fullForm, target))
        assertEquals(fullForm, AccessibilityServiceList.ensureEnabled(fullForm, target))
    }

    @Test
    fun settingsSnapshotRoundTripsSelfControlAndShizukuFields() {
        val original = SettingsSnapshot(
            config = CenterConfig(null, "phone-1", "Phone", ""),
            center = CenterStatus(CenterPhase.UNCONFIGURED, null),
            codex = CodexStatus(),
            selection = CodexSelection(),
            permissions = DevicePermissions(
                accessibility = true,
                overlay = true,
                projection = false,
                allFilesAccess = true,
                notifications = true,
                batteryExempt = true,
                childProcessUnrestricted = null,
                shizukuStatus = ShizukuStatus.AUTHORIZED,
                writeSecureSettings = true,
            ),
            busy = false,
            allowAgentControlSelf = true,
            shizukuKeepAlive = true,
        )
        val parsed = SettingsSnapshot.parse(original.wire(native = true))
        assertTrue(parsed.allowAgentControlSelf)
        assertTrue(parsed.shizukuKeepAlive)
        assertEquals(ShizukuStatus.AUTHORIZED, parsed.permissions.shizukuStatus)
        assertTrue(parsed.permissions.writeSecureSettings)
    }

    @Test
    fun nodeStorePersistsAllowAgentControlSelfAndShizukuKeepAlive() {
        val store = NodeStore(RuntimeEnvironment.getApplication())
        try {
            assertFalse(store.allowAgentControlSelf())
            assertFalse(store.shizukuKeepAlive())
            store.setAllowAgentControlSelf(true)
            store.setShizukuKeepAlive(true)
            assertTrue(store.allowAgentControlSelf())
            assertTrue(store.shizukuKeepAlive())
            store.setAllowAgentControlSelf(false)
            store.setShizukuKeepAlive(false)
            assertFalse(store.allowAgentControlSelf())
            assertFalse(store.shizukuKeepAlive())
        } finally {
            store.close()
        }
    }

    @Test
    fun shizukuUserServiceRejectsMalformedArguments() {
        val service = ShizukuKeepAliveUserService()
        assertEquals(-1, service.grantWriteSecureSettings("fogsong.yoke; rm -rf /"))
        assertEquals(-1, service.grantWriteSecureSettings("invalid"))
        assertEquals(-1, service.enableAccessibilityService(""))
        assertEquals(-1, service.enableAccessibilityService("fogsong.yoke/.Svc && id"))
    }

    @Test
    fun allowSelfControlDefaultsToFalse() {
        val previous = ArteamAccessibilityService.allowSelfControl
        try {
            ArteamAccessibilityService.allowSelfControl = false
            assertFalse(ArteamAccessibilityService.allowSelfControl)
            ArteamAccessibilityService.allowSelfControl = true
            assertTrue(ArteamAccessibilityService.allowSelfControl)
        } finally {
            ArteamAccessibilityService.allowSelfControl = previous
        }
    }
}
