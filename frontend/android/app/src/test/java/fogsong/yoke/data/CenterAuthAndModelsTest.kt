package fogsong.yoke.data

import fogsong.yoke.core.CenterAddress
import fogsong.yoke.core.json

import android.os.Handler
import android.os.Looper
import fogsong.yoke.logic.CenterClient
import fogsong.yoke.data.auth.CenterCookieJar
import fogsong.yoke.data.model.HostInfo
import fogsong.yoke.logic.LoginResult
import fogsong.yoke.data.model.ModelOption
import fogsong.yoke.data.auth.SessionCipher
import fogsong.yoke.data.auth.PanelPasswords
import org.robolectric.RuntimeEnvironment
import kotlinx.coroutines.runBlocking
import okhttp3.Cookie
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], manifest = Config.NONE)
class CenterAuthAndModelsTest {
    private class FakeCipher : SessionCipher {
        override fun encrypt(plain: String): String = "enc:$plain"
        override fun decrypt(encoded: String): String? =
            if (encoded.startsWith("enc:")) encoded.removePrefix("enc:") else null
    }

    @Test fun panelPasswordIsOriginBoundSurvivesRestartAndCanBeForgotten() {
        val context = RuntimeEnvironment.getApplication()
        fun panel(origin: String) = PanelPasswords(context, origin, FakeCipher())
        val first = panel("https://panel.example")
        val second = panel("https://panel.example:8443")
        assertTrue(first.save("  alice  ", " secret "))
        assertTrue(second.read() == null)
        assertTrue(second.save(null, "another"))
        val restored = panel(first.origin)
        assertEquals("alice", restored.read()?.username)
        assertEquals(" secret ", restored.read()?.password)
        val broken = PanelPasswords(context, first.origin, object : SessionCipher {
            override fun encrypt(plain: String) = ""
            override fun decrypt(encoded: String): String? = null
        })
        assertFalse(broken.save(null, "not saved"))
        assertEquals(" secret ", restored.read()?.password)
        restored.forget()
        assertFalse(first.enabled)
        assertTrue(first.read() == null)
        assertEquals("another", second.read()?.password)
        assertTrue(second.read()?.username == null)
    }

    @Test
    fun cookieJarPersistsAndIsolatesOriginsAndDropsExpired() {
        var persisted: String? = null
        var now = 1_000_000L
        val jar1 = CenterCookieJar({ persisted }, { persisted = it }, FakeCipher()) { now }
        val urlA = "https://a.example/".toHttpUrl()
        val urlB = "https://b.example/".toHttpUrl()
        jar1.saveFromResponse(
            urlA,
            listOf(
                Cookie.Builder()
                    .name("__Host-agent_team_session")
                    .value("secret-token")
                    .hostOnlyDomain("a.example")
                    .path("/")
                    .secure()
                    .httpOnly()
                    .expiresAt(now + 60_000L)
                    .build(),
            ),
        )
        assertTrue(jar1.hasSessionCookie("https://a.example"))
        assertFalse(jar1.hasSessionCookie("https://b.example"))

        val jar2 = CenterCookieJar({ persisted }, { persisted = it }, FakeCipher()) { now }
        assertTrue(jar2.hasSessionCookie("https://a.example"))
        assertEquals(1, jar2.loadForRequest(urlA).size)
        assertEquals(0, jar2.loadForRequest(urlB).size)

        val scope = requireNotNull(jar1.outboxSession("https://a.example"))
        assertEquals(scope, jar2.outboxSession("https://a.example"))
        assertFalse(scope.contains("secret-token"))
        assertTrue(jar2.outboxSession("https://b.example") == null)
        val replacement = Cookie.Builder()
            .name("__Host-agent_team_session")
            .value("another-session")
            .hostOnlyDomain("a.example")
            .path("/")
            .secure()
            .httpOnly()
            .expiresAt(now + 60_000L)
            .build()
        jar2.saveFromResponse(urlA, listOf(replacement))
        assertFalse(scope == jar2.outboxSession("https://a.example"))
        now += 120_000L
        assertFalse(jar2.hasSessionCookie("https://a.example"))
        assertTrue(jar2.outboxSession("https://a.example") == null)
    }

    @Test
    fun centerLoginPostsFormWithOriginAndStoresCookie() = runBlocking {
        val server = MockWebServer()
        var loginRequest: RecordedRequest? = null
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                if (request.path == "/login" && request.method == "POST") {
                    loginRequest = request
                    return MockResponse()
                        .setResponseCode(303)
                        .setHeader("Location", "/")
                        .setHeader("Set-Cookie", "agent_team_local=abc123; Path=/; HttpOnly; Max-Age=3600")
                }
                return MockResponse().setResponseCode(401)
            }
        }
        server.start()
        var stored: String? = null
        val jar = CenterCookieJar({ stored }, { stored = it }, FakeCipher())
        val client = CenterClient(jar, Handler(Looper.getMainLooper()))
        try {
            val origin = server.url("/").toString().trimEnd('/')
            client.configure(CenterAddress.parse(origin))
            shadowOf(Looper.getMainLooper()).idle()
            val panel = PanelPasswords(RuntimeEnvironment.getApplication(), origin, FakeCipher())
            assertTrue(client.login("other", expectedOrigin = "https://other.example") is LoginResult.Failure)
            val result = client.login("my-panel-pass", expectedOrigin = origin, rememberIn = panel)
            assertEquals("my-panel-pass", panel.read()?.password)
            shadowOf(Looper.getMainLooper()).idle()
            assertTrue(result is LoginResult.Success)
            assertTrue(jar.hasSessionCookie(origin))
            val req = requireNotNull(loginRequest)
            assertEquals("POST", req.method)
            assertEquals("/login", req.path)
            assertEquals(origin, req.getHeader("Origin"))
            assertEquals("password=my-panel-pass", req.body.readUtf8())
        } finally {
            client.close()
            server.shutdown()
        }
    }

    @Test
    fun codexOnlyHostFiltersNonCodexModels() {
        val models = listOf(
            ModelOption("claude-opus-5-5", "Claude", "claude"),
            ModelOption("gpt-5-codex", "Codex", "codex"),
            ModelOption("agy/gemini-pro", "Gemini", "agy"),
        )
        val phone = HostInfo("phone", "Android", "remote", connected = true, codexOnly = true)
        val pc = HostInfo("pc", "PC", "remote", connected = true, codexOnly = false)
        assertEquals(listOf("gpt-5-codex"), phone.availableModels(models).map { it.id })
        assertEquals(3, pc.availableModels(models).size)
    }

    @Test
    fun remoteSettingsAndRawBytesEnforceOriginAndSettingsHeader() = runBlocking {
        val server = MockWebServer()
        var settingsGet: RecordedRequest? = null
        var settingsPatch: RecordedRequest? = null
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                return when {
                    request.path == "/api/settings?host=pc1" && request.method == "GET" -> {
                        settingsGet = request
                        MockResponse().setResponseCode(200).setBody(
                            """{"version":"v1","groups":[{"section":"projects","values":{"model":"gpt-5-codex"}}]}""",
                        )
                    }
                    request.path == "/api/settings?host=pc1" && request.method == "PATCH" -> {
                        settingsPatch = request
                        MockResponse().setResponseCode(200).setBody(
                            """{"version":"v2","groups":[{"section":"projects","values":{"model":"claude-opus-5-5"}}]}""",
                        )
                    }
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }
        server.start()
        var stored: String? = null
        val client = CenterClient(CenterCookieJar({ stored }, { stored = it }, FakeCipher()), Handler(Looper.getMainLooper()))
        try {
            val origin = server.url("/").toString().trimEnd('/')
            client.configure(CenterAddress.parse(origin))
            shadowOf(Looper.getMainLooper()).idle()

            val snap = client.fetchRemoteSettings("pc1").getOrThrow()
            assertEquals("v1", snap.version)
            assertEquals("gpt-5-codex", snap.group("projects")?.values?.get("model"))
            assertEquals("settings", settingsGet?.getHeader("X-Agent-Team"))
            assertEquals(origin, settingsGet?.getHeader("Origin"))

            val changes = org.json.JSONArray().put(
                org.json.JSONObject().put("section", "projects").put("values", org.json.JSONObject().put("model", "claude-opus-5-5")),
            )
            val updated = client.patchRemoteSettings("pc1", "v1", changes).getOrThrow()
            assertEquals("v2", updated.version)
            assertEquals("settings", settingsPatch?.getHeader("X-Agent-Team"))
            assertEquals(origin, settingsPatch?.getHeader("Origin"))

            // Cross-origin raw fetch must be rejected before hitting the network
            val blocked = client.fetchRawBytes("https://evil.example/secret.pdf")
            assertTrue(blocked.isFailure)
        } finally {
            client.close()
            server.shutdown()
        }
    }
}
