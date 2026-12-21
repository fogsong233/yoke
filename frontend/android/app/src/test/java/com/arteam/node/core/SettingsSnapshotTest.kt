package com.arteam.node.core

import com.arteam.node.control.AiControlScope
import com.arteam.node.runtime.CodexAccount
import com.arteam.node.runtime.CodexCatalog
import com.arteam.node.runtime.CodexModel
import com.arteam.node.runtime.CodexSelection
import com.arteam.node.runtime.CodexStatus
import com.arteam.node.runtime.DeviceAuthOutput
import com.arteam.node.runtime.LoginMode
import com.arteam.node.runtime.LoginPrompt

import org.junit.Assert.*
import org.junit.Test

class SettingsSnapshotTest {
    @Test fun authorizationAndLiveAccessibilityBindingAreDistinct() {
        val waiting = DevicePermissions(false, false, false, false, true, false, null, accessibilityConfigured = true)
        assertEquals(waiting, DevicePermissions.parse(waiting.wire(native = true)))
        assertFalse(waiting.wire(native = false).has("accessibilityConfigured"))
        assertFalse(waiting.accessibility)
    }

    @Test fun privateSettingsRoundTripWhileBridgeStatusContainsNoCredentialsOrDiagnostics() {
        val token = "t".repeat(43)
        val login = LoginPrompt("flow-id", LoginMode.DEVICE, DeviceAuthOutput.VERIFICATION_URL, "AB12-CD345")
        val snapshot = SettingsSnapshot(
            CenterConfig(CenterAddress.parse("https://center.example/"), "android-a", "Pixel", token),
            CenterStatus(CenterPhase.ONLINE),
            CodexStatus(
                checked = true,
                catalog = CodexCatalog(
                    CodexAccount("chatgpt", "user@example.com", "plus"),
                    listOf(CodexModel("default", "Default", true, listOf("medium"), "medium")),
                ),
                login = login,
                error = "sample error",
                diagnostics = listOf("[12:00:00][proxy] proxy CONNECT auth.openai.com:443 connected"),
            ),
            CodexSelection("default", "medium"),
            DevicePermissions(
                accessibility = true,
                overlay = false,
                projection = true,
                allFilesAccess = true,
                notifications = true,
                batteryExempt = false,
                childProcessUnrestricted = null,
            ),
            false, aiControlScope = AiControlScope.ALWAYS_ALLOW,
        )
        val native = snapshot.wire(native = true)
        assertEquals(snapshot, SettingsSnapshot.parse(native))
        native.remove("aiControlScope")
        assertEquals(AiControlScope.THIS_TURN, SettingsSnapshot.parse(native).aiControlScope)
        val public = snapshot.wire(native = false)
        assertEquals("online", public.getJSONObject("center").string("state"))
        assertEquals("default", public.getJSONObject("codex").string("defaultModel"))
        assertTrue(public.getJSONObject("permissions").getBoolean("projection"))
        assertTrue(public.getJSONObject("permissions").getBoolean("allFilesAccess"))
        for (secret in listOf(token, "user@example.com", "AB12-CD345", "flow-id", "sample error", "auth.openai.com:443")) {
            assertFalse("Public bridge status must not contain $secret", public.toString().contains(secret))
        }
    }
}
