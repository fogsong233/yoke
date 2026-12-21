package com.arteam.node.core

import com.arteam.node.control.LeaseHolder
import com.arteam.node.control.ScreenPrompt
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

class SettingsPresentationTest {
    private val previousLocale = java.util.Locale.getDefault()

    @org.junit.Before fun chineseLabels() = java.util.Locale.setDefault(java.util.Locale.SIMPLIFIED_CHINESE)
    @org.junit.After fun restoreLocale() = java.util.Locale.setDefault(previousLocale)

    @Test fun toolCountsUseTheCurrentLanguageAndPlural() {
        val tool = com.arteam.node.data.model.StreamEvent("tool_use", toolName = "Read")
        val events = listOf(tool, tool.copy(kind = "tool_result"), tool.copy(kind = "error"))
        val timeline = com.arteam.node.logic.TimelineEngine
        assertEquals("1 次工具调用 · 1 个结果 · 1 个错误", timeline.stepSummary(events))
        assertEquals("1 个字符", timeline.formatCharCount(1))
        java.util.Locale.setDefault(java.util.Locale.US)
        assertEquals("1 tool call · 1 result · 1 error", timeline.stepSummary(events))
        assertEquals("2 tool calls", timeline.stepSummary(listOf(tool, tool)))
        assertEquals("0 events", timeline.stepSummary(emptyList()))
        assertEquals("2k chars", timeline.formatCharCount(2000))
    }

    @Test fun switchingLanguageUpdatesMenusAndCachedEnums() {
        assertEquals(listOf("复制", "引用", "全选", "复制全部"),
            listOf(UiText.copy, UiText.quote, UiText.select_all, UiText.copy_all))
        assertEquals("已在线", CenterPhase.ONLINE.label)
        java.util.Locale.setDefault(java.util.Locale.US)
        assertEquals(listOf("Copy", "Quote", "Select all", "Copy all"),
            listOf(UiText.copy, UiText.quote, UiText.select_all, UiText.copy_all))
        assertEquals("Online", CenterPhase.ONLINE.label)
        assertEquals("Auto · 用户模型", UiText.auto("用户模型"))
    }

    private val catalog = CodexCatalog(
        CodexAccount("chatgpt", "test@example.org", "plus"),
        listOf(
            CodexModel("fast", "Fast", true, listOf("low", "medium"), "medium"),
            CodexModel("smart", "Smart", false, listOf("medium", "high"), "high"),
        ),
    )
    private val permissions = DevicePermissions(false, false, false, false, true, false, null)

    @Test fun modelChangesPreserveOnlyCompatibleReasoningIncludingAutomaticMode() {
        assertEquals(CodexSelection("smart", "medium"), catalog.switchTo("smart", CodexSelection("fast", "medium")))
        assertEquals(CodexSelection("smart"), catalog.switchTo("smart", CodexSelection("fast", "low")))
        assertEquals(CodexSelection(), catalog.switchTo(null, CodexSelection("smart", "high")))
        assertEquals(CodexSelection(null, "medium"), catalog.switchTo(null, CodexSelection("smart", "medium")))
    }

    @Test fun accountStatusSeparatesLoadingSigningInAndSubscription() {
        assertEquals("读取中", CodexStatus().accountLabel)
        assertEquals("未登录", CodexStatus(checked = true).accountLabel)
        assertEquals("读取失败", CodexStatus(error = "not available").accountLabel)
        assertEquals("登录中", CodexStatus(login = LoginPrompt("id", LoginMode.DEVICE)).accountLabel)
        assertEquals("ChatGPT · Plus", CodexStatus(catalog = catalog).accountLabel)
    }

    @Test fun changingReasoningRetainsExtendedContextSelectedOnCenter() {
        val selection = CodexSelection("smart[1m]", "medium")
        assertEquals("Smart · 1M", catalog.modelLabel(selection))
        assertEquals(CodexSelection("smart[1m]", "high"), catalog.changeEffort(selection, "high"))
        assertEquals(CodexSelection("smart[1m]", "medium"), catalog.switchTo("smart[1m]", selection))
        assertEquals("自动 · Fast", catalog.modelLabel(CodexSelection()))
    }

    @Test fun sharingLabelsAndPendingStateStayNativeOnly() {
        val requested = permissions.copy(projectionPending = true)
        assertEquals("待命 · 按需启动", permissions.sharingLabel)
        assertEquals("等待本机确认", requested.sharingLabel)
        assertEquals("共享中", requested.copy(projection = true).sharingLabel)
        assertEquals(requested, DevicePermissions.parse(requested.wire(native = true)))
        assertFalse(requested.wire(native = false).has("projectionPending"))
        assertEquals("Yoke", nodeNotificationTitle(false, null))
        assertEquals("Yoke · 远程接管中 · 屏幕共享中", nodeNotificationTitle(true, LeaseHolder.HUMAN))
        assertEquals("Yoke · AI 控制中", nodeNotificationTitle(false, LeaseHolder.AI))
    }

    @Test fun diagnosticDisplayAndCopyExcludePairingLoginAndProxyCredentials() {
        val token = "X".repeat(43)
        val config = CenterConfig(CenterAddress.parse("https://center.example/"), "android", "Phone", token)
        val login = LoginPrompt("session", LoginMode.DEVICE, DeviceAuthOutput.VERIFICATION_URL, "ABC1-DE23")
        val snapshot = SettingsSnapshot(
            config, CenterStatus(CenterPhase.ERROR, "denied $token"),
            CodexStatus(true, catalog, login, "login ABC1-DE23 failed for test@example.org",
                listOf("proxy Authorization: Bearer PRIVATE", "error at ${login.url}")),
            CodexSelection(), permissions, false,
        )
        val lines = snapshot.diagnosticLines().joinToString()
        assertTrue(lines.contains("denied"))
        assertTrue(lines.contains("proxy"))
        for (secret in listOf(token, login.code!!, login.url!!, "test@example.org", "PRIVATE")) {
            assertFalse(lines.contains(secret))
        }
    }

    @Test fun promptsDistinguishControllerFromViewerAndCountDownToExpiry() {
        val view = ScreenPrompt("one", "https://example.org", 31_000)
        val control = view.copy(controller = LeaseHolder.AI, ttlMs = 120_000)
        assertEquals("共享手机屏幕？", view.title)
        assertEquals("允许 AI 查看屏幕？", view.copy(aiCapture = true).title)
        assertTrue(control.title.contains("AI 控制"))
        assertTrue(control.description.contains("120 秒"))
        assertEquals(30L, view.remainingSeconds(1_000))
        assertEquals(1L, view.remainingSeconds(30_999))
        assertEquals(0L, view.remainingSeconds(31_001))
    }
}
