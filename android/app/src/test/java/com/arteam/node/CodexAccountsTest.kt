package com.arteam.node

import org.junit.Assert.*
import org.junit.Test

class CodexAccountsTest {
    @Test fun oauthUsesOfficialLoopbackAndAcceptsOnlyItsOwnCompletion() {
        val flow = AccountLoginFlow("local-attempt", LoginMode.CHATGPT)
        val url = "https://auth.openai.com/oauth/authorize?state=opaque&redirect_uri=http%3A%2F%2F127.0.0.1%3A1455%2Fauth%2Fcallback"
        assertNull(flow.prompt.url)
        flow.oauth(json("type" to "chatgpt", "loginId" to "codex-attempt", "authUrl" to url))
        assertEquals(url, flow.prompt.url)
        assertEquals("local-attempt", flow.prompt.id)
        fun complete(id: String, success: Boolean) = RpcFrame.Notification(
            "account/login/completed", json("loginId" to id, "success" to success),
        )
        assertNull(flow.completion(complete("previous-attempt", true)))
        assertEquals(false, flow.completion(complete("codex-attempt", false)))
        assertEquals(true, flow.completion(complete("codex-attempt", true)))
        assertThrows(IllegalArgumentException::class.java) {
            flow.oauth(json("type" to "chatgpt", "loginId" to "other", "authUrl" to url.replace("127.0.0.1", "example.org")))
        }
    }

    @Test fun ansiDeviceOutputWaitsForAnOfficialLinkAndOneTimeCode() {
        val reader = DeviceAuthOutput()
        val flow = AccountLoginFlow("device-attempt", LoginMode.DEVICE)
        assertNull(reader.read("Welcome to Codex [v0.177.3]"))
        assertNull(reader.read("   \u001b[4mhttps://auth.openai.com/codex/device\u001b[0m"))
        assertNull(reader.read("2. Enter this one-time code (expires in 15 minutes)"))
        val (link, code) = requireNotNull(reader.read("   \u001b[1mAB12-CD345\u001b[0m"))
        flow.device(link, code)
        assertEquals(LoginPrompt("device-attempt", LoginMode.DEVICE, link, "AB12-CD345"), flow.prompt)
        assertNull(reader.read("AB12-CD345"))
        assertNull(DeviceAuthOutput().read("AB12-CD345"))
    }

    @Test fun accountCatalogPaginatesAndUsesProviderDefaultsAndSupportedEffort() {
        val catalog = readCodexCatalog { method, request ->
            when (method) {
                "account/read" -> {
                    assertFalse(request.getBoolean("refreshToken"))
                    json("account" to json("type" to "chatgpt", "email" to "subscriber@example.com", "planType" to "plus"))
                }
                "model/list" -> {
                    assertFalse(request.getBoolean("includeHidden"))
                    val next = request.string("cursor") == "next"
                    val model = json("id" to "row-id", "model" to (if (next) "default-model" else "other-model"),
                        "displayName" to "Visible model", "isDefault" to next, "defaultReasoningEffort" to "medium",
                        "supportedReasoningEfforts" to jsonArray(listOf("medium", "high").map { json("reasoningEffort" to it) }))
                    json("data" to jsonArray(listOf(model)), "nextCursor" to (if (next) null else "next"))
                }
                else -> error(method)
            }
        }
        assertEquals("plus", catalog.account?.plan)
        assertEquals(listOf("other-model", "default-model"), catalog.models.map { it.name })
        assertEquals(CodexSelection("default-model", "medium"), catalog.resolve(CodexSelection()))
        assertEquals(CodexSelection("other-model", "high"), catalog.resolve(CodexSelection("other-model", "high")))
        assertEquals(CodexSelection("default-model", "medium"), catalog.resolve(CodexSelection("retired", "ultra")))
    }
}
