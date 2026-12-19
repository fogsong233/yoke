package com.arteam.node

import org.junit.Assert.*
import org.junit.Test

class SettingsSnapshotTest {
    @Test fun privateSettingsRoundTripWhileBridgeStatusContainsNoCredentialsOrPaths() {
        val token = "t".repeat(43)
        val login = LoginPrompt("flow-id", LoginMode.DEVICE, DeviceAuthOutput.VERIFICATION_URL, "AB12-CD345")
        val snapshot = SettingsSnapshot(
            CenterConfig(CenterAddress.parse("https://center.example/"), "android-a", "Pixel", token),
            CenterStatus(CenterPhase.ONLINE),
            CodexStatus(true, CodexCatalog(CodexAccount("chatgpt", "user@example.com", "plus"),
                listOf(CodexModel("default", "Default", true, listOf("medium"), "medium"))), login),
            CodexSelection(),
            DevicePermissions(true, false, true, true, "Private directory", true, false, null),
            false,
        )
        val native = snapshot.wire(native = true)
        assertEquals(snapshot, SettingsSnapshot.parse(native))
        val public = snapshot.wire(native = false)
        assertEquals("online", public.getJSONObject("center").string("state"))
        assertEquals("default", public.getJSONObject("codex").string("defaultModel"))
        assertTrue(public.getJSONObject("permissions").getBoolean("projection"))
        for (secret in listOf(token, "user@example.com", "AB12-CD345", "Private directory", "flow-id")) {
            assertFalse(public.toString().contains(secret))
        }
    }
}
