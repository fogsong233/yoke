package com.arteam.node.runtime

import com.arteam.node.core.json
import com.arteam.node.core.jsonArray
import com.arteam.node.core.sanitizeDiagnostic
import com.arteam.node.core.string

import java.io.ByteArrayInputStream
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
        fun complete(id: String, success: Boolean, err: String? = null) = RpcFrame.Notification(
            "account/login/completed",
            json("loginId" to id, "success" to success).apply { err?.let { put("error", it) } },
        )
        assertNull(flow.completion(complete("previous-attempt", true)))
        assertEquals(false to "denied", flow.completion(complete("codex-attempt", false, "denied")))
        assertEquals(true to null, flow.completion(complete("codex-attempt", true)))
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

    @Test fun deviceAuthOutputHandlesInlineProseOscHyperlinksAndReverseOrder() {
        // Inline prose + OSC 8 hyperlink + prefixed code
        val reader1 = DeviceAuthOutput()
        assertNull(reader1.read("1. Open \u001b]8;;https://auth.openai.com/codex/device\u001b\\https://auth.openai.com/codex/device\u001b]8;;\u001b\\ in your browser"))
        assertEquals(
            DeviceAuthOutput.VERIFICATION_URL to "WXYZ-98765",
            reader1.read("2. Enter code: WXYZ-98765 (valid 15 min)"),
        )

        // Single line containing both URL and code
        val reader2 = DeviceAuthOutput()
        assertEquals(
            DeviceAuthOutput.VERIFICATION_URL to "QWER-1234",
            reader2.read("Visit https://auth.openai.com/codex/device and enter QWER-1234"),
        )

        // Code before URL
        val reader3 = DeviceAuthOutput()
        assertNull(reader3.read("Code: ZXC1-VBN23"))
        assertEquals(
            DeviceAuthOutput.VERIFICATION_URL to "ZXC1-VBN23",
            reader3.read("URL: https://auth.openai.com/codex/device/"),
        )
    }

    @Test fun deviceAuthLineReaderHandlesNoTrailingNewlineAndCarriageReturns() {
        val lines = mutableListOf<String>()
        val raw = "Step 1\rStep 2\nFinal error without newline"
        readDeviceAuthLines(ByteArrayInputStream(raw.toByteArray(Charsets.UTF_8))) { lines.add(it) }
        assertEquals(listOf("Step 1", "Step 2", "Final error without newline"), lines)
    }

    @Test fun diagnosticSanitizerRedactsTokensKeysCookiesAndProxyCredentials() {
        val raw = "proxy http://codex:mySecretPass@127.0.0.1:4567 Authorization: Bearer tok_123456 " +
            "key=sk-proj-abcdef1234567890 cookie: sid=abc jwt=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.sig " +
            "https://auth.openai.com/cb?code=secretcode&state=secretstate"
        val cleaned = sanitizeDiagnostic(raw, maxLength = 500)
        for (secret in listOf("mySecretPass", "tok_123456", "sk-proj-abcdef1234567890", "eyJhbGciOiJIUzI1NiJ9", "secretcode", "secretstate")) {
            assertFalse("Must redact $secret from: $cleaned", cleaned.contains(secret))
        }
        assertTrue(cleaned.contains("[REDACTED]"))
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
        val longContext = CodexSelection("other-model[1m]", "high")
        assertEquals("other-model", catalog.selectedModel(longContext)?.name)
        assertEquals(longContext, catalog.resolve(longContext))
        assertEquals(CodexSelection("default-model", "medium"), catalog.resolve(CodexSelection("retired", "ultra")))
    }
}
