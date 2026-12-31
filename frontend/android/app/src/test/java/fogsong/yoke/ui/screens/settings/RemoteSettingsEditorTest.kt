package fogsong.yoke.ui.screens.settings

import android.os.Handler
import android.os.Looper
import fogsong.yoke.core.CenterAddress
import fogsong.yoke.data.auth.CenterCookieJar
import fogsong.yoke.data.auth.SessionCipher
import fogsong.yoke.data.model.HostInfo
import fogsong.yoke.data.model.HarnessEdit
import fogsong.yoke.data.model.HarnessInstall
import fogsong.yoke.data.model.HarnessIssue
import fogsong.yoke.data.model.HarnessProxy
import fogsong.yoke.data.model.RemoteSettingsSnapshot
import fogsong.yoke.data.model.ModelOption
import fogsong.yoke.logic.CenterClient
import java.util.concurrent.TimeUnit
import java.io.File
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], manifest = Config.NONE)
class RemoteSettingsEditorTest {
    @Test
    fun harnessWireFixturePreservesMaskedFieldsAndTypedActions() {
        val fixture = JSONObject(File(requireNotNull(System.getProperty("yoke.harness.settings"))).readText())
        val settings = RemoteSettingsSnapshot.parse(fixture)
        val harnesses = requireNotNull(settings.harnesses)
        val acp = harnesses.entries.first()
        assertEquals(HarnessProxy.URL, acp.config.proxy)
        assertEquals("", acp.config.proxyUrl)
        assertEquals(listOf("EXISTING_TOKEN"), acp.envKeys)
        val cursor = harnesses.entries.last()
        assertEquals(HarnessIssue.MISSING_SDK, cursor.issue)
        assertEquals(HarnessInstall.INSTALLING, cursor.install)
        val edit = HarnessEdit.Save(acp.id, acp.mode, acp.config, """{"EXISTING_TOKEN":null}""")
            .payload(settings.version).getJSONObject("harness")
        assertFalse(edit.getJSONObject("config").has("proxy"))
        assertTrue(edit.getJSONObject("env").isNull("EXISTING_TOKEN"))
        assertEquals("two words", edit.getJSONObject("config").getJSONArray("args").getString(1))
        assertEquals("install", HarnessEdit.Install(cursor.id).payload(settings.version).getJSONObject("harness").getString("action"))
    }
    private class FakeCipher : SessionCipher {
        override fun encrypt(plain: String): String = "enc:$plain"
        override fun decrypt(encoded: String): String? =
            if (encoded.startsWith("enc:")) encoded.removePrefix("enc:") else null
    }

    private fun awaitCondition(timeoutMs: Long = 5_000L, step: () -> Boolean) {
        val deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(timeoutMs)
        while (System.nanoTime() < deadline) {
            shadowOf(Looper.getMainLooper()).idle()
            if (step()) return
            Thread.sleep(15)
        }
        shadowOf(Looper.getMainLooper()).idle()
        assertTrue("Condition timed out after ${timeoutMs}ms", step())
    }

    private fun changesBySection(arr: JSONArray): Map<String, JSONObject> {
        val out = LinkedHashMap<String, JSONObject>()
        for (i in 0 until arr.length()) {
            val obj = arr.getJSONObject(i)
            val key = obj.getString("section") + "\u0000" + obj.optString("name", "")
            out[key] = obj
        }
        return out
    }

    @Test
    fun nodeSharesHarnessProxyLiveBrowserServerAndRtcEditsSerializeCorrectly() {
        val nodeEdits = LinkedHashMap<String, Any?>()
        applyRemoteSettingEdit(nodeEdits, "portable", true, orig = false)
        applyRemoteSettingEdit(nodeEdits, "idle_reap_sec", 300, orig = 0)
        applyRemoteSettingEdit(nodeEdits, "proxy", "http://127.0.0.1:7897", orig = null)
        applyRemoteSettingEdit(nodeEdits, "codex_home", "/opt/codex", orig = null)
        applyRemoteSettingEdit(nodeEdits, "pdfimages", "/usr/bin/pdfimages", orig = null)
        applyRemoteSettingEdit(nodeEdits, "plugin_env_allowlist", "ALPHA, BETA", orig = null)
        applyRemoteSettingEdit(nodeEdits, "debug", true, orig = false)

        val shareAddEdits = LinkedHashMap<String, Any?>()
        applyRemoteSettingEdit(shareAddEdits, "label", "Books", orig = null)
        applyRemoteSettingEdit(shareAddEdits, "path", "/data/books", orig = null)

        val hpEdits = LinkedHashMap<String, Any?>()
        applyRemoteSettingEdit(hpEdits, "default", "http://127.0.0.1:8001", orig = null)
        applyRemoteSettingEdit(hpEdits, "codex", false, orig = null)
        // Explicit Inherit on a masked URL (`orig = true`) emits JSON null
        setRemoteSettingExplicitClear(hpEdits, "claude", clear = true, orig = true)
        applyRemoteSettingEdit(hpEdits, "no_proxy", "localhost, 127.0.0.1", orig = null)

        val liveBrowserEdits = LinkedHashMap<String, Any?>()
        applyRemoteSettingEdit(liveBrowserEdits, "enabled", true, orig = false)

        val serverEdits = LinkedHashMap<String, Any?>()
        applyRemoteSettingEdit(serverEdits, "port", 8443, orig = 9800)
        applyRemoteSettingEdit(serverEdits, "host", "127.0.0.1", orig = null)
        applyRemoteSettingEdit(serverEdits, "web_dir", "./web", orig = null)
        applyRemoteSettingEdit(serverEdits, "debug", true, orig = false)

        val rtcEdits = LinkedHashMap<String, Any?>()
        applyRemoteSettingEdit(rtcEdits, "stun", "stun:stun.example:3478", orig = null)
        setRemoteSettingExplicitClear(rtcEdits, "turn_secret", clear = true, orig = true)
        setRemoteSettingExplicitClear(rtcEdits, "turn_key_api_token", clear = true, orig = true)

        val arr = buildRemoteSettingsChanges(
            edits = mapOf(
                "node\u0000" to nodeEdits,
                "shares\u0000books" to shareAddEdits,
                "harness_proxy\u0000" to hpEdits,
                "live_browser\u0000" to liveBrowserEdits,
                "server\u0000" to serverEdits,
                "rtc\u0000" to rtcEdits,
            ),
            deletions = mapOf("shares\u0000old" to true),
            additions = mapOf("shares\u0000books" to "books"),
        )
        val map = changesBySection(arr)
        assertEquals(7, map.size)

        val nodeValues = map.getValue("node\u0000").getJSONObject("values")
        assertTrue(nodeValues.getBoolean("portable"))
        assertEquals(300, nodeValues.getInt("idle_reap_sec"))
        assertEquals("http://127.0.0.1:7897", nodeValues.getString("proxy"))
        assertEquals("ALPHA, BETA", nodeValues.getString("plugin_env_allowlist"))
        assertTrue(nodeValues.getBoolean("debug"))

        val booksShare = map.getValue("shares\u0000books").getJSONObject("values")
        assertEquals("Books", booksShare.getString("label"))
        assertEquals("/data/books", booksShare.getString("path"))
        assertTrue(map.getValue("shares\u0000old").isNull("values"))

        val hpValues = map.getValue("harness_proxy\u0000").getJSONObject("values")
        assertEquals("http://127.0.0.1:8001", hpValues.getString("default"))
        assertFalse(hpValues.getBoolean("codex"))
        assertTrue(hpValues.isNull("claude"))
        assertEquals("localhost, 127.0.0.1", hpValues.getString("no_proxy"))

        assertTrue(map.getValue("live_browser\u0000").getJSONObject("values").getBoolean("enabled"))

        val serverValues = map.getValue("server\u0000").getJSONObject("values")
        assertEquals(8443, serverValues.getInt("port"))
        assertEquals("127.0.0.1", serverValues.getString("host"))
        assertEquals("./web", serverValues.getString("web_dir"))
        assertTrue(serverValues.getBoolean("debug"))

        val rtcValues = map.getValue("rtc\u0000").getJSONObject("values")
        assertEquals("stun:stun.example:3478", rtcValues.getString("stun"))
        assertTrue(rtcValues.isNull("turn_secret"))
        assertTrue(rtcValues.isNull("turn_key_api_token"))
    }

    @Test
    fun explicitSecretClearDiffersFromBlankInputAndUndoRemovesEdit() {
        val edits = LinkedHashMap<String, Any?>()
        // Typing blank on a configured masked secret omits key
        applyRemoteSettingEdit(edits, "turn_secret", null, orig = true)
        assertTrue(edits.isEmpty())

        // Explicit Clear emits JSON null
        setRemoteSettingExplicitClear(edits, "turn_secret", clear = true, orig = true)
        assertTrue(edits.containsKey("turn_secret"))
        assertNull(edits["turn_secret"])
        val clearChanges = buildRemoteSettingsChanges(mapOf("rtc\u0000" to edits), emptyMap(), emptyMap())
        assertEquals(1, clearChanges.length())
        assertTrue(clearChanges.getJSONObject(0).getJSONObject("values").isNull("turn_secret"))

        // Undo removes the pending clear
        setRemoteSettingExplicitClear(edits, "turn_secret", clear = false, orig = true)
        assertTrue(edits.isEmpty())

        // Clearing an already-unset field is a no-op
        setRemoteSettingExplicitClear(edits, "proxy", clear = true, orig = null)
        assertTrue(edits.isEmpty())
    }

    @Test
    fun initParsesManagedCenterExplicitlyAndFallsBackToSendAckCapability() {
        val server = MockWebServer()
        val frames = listOf(
            JSONObject().put("type", "init").put("managedCenter", true).put("config", JSONObject()).toString(),
            JSONObject().put("type", "init").put("managedCenter", false)
                .put("config", JSONObject().put("capabilities", JSONObject().put("sendAck", true))).toString(),
            JSONObject().put("type", "init")
                .put("config", JSONObject().put("capabilities", JSONObject().put("browserVisibility", true))).toString(),
            JSONObject().put("type", "init")
                .put("config", JSONObject().put("capabilities", JSONObject().put("sendAck", true))).toString(),
        )
        lateinit var ws: WebSocket
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse =
                MockResponse().withWebSocketUpgrade(object : WebSocketListener() {
                    override fun onOpen(webSocket: WebSocket, response: Response) {
                        ws = webSocket
                        webSocket.send(frames[0])
                    }

                    override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                        webSocket.close(code, reason)
                    }
                })
        }
        server.start()
        val client = CenterClient(CenterCookieJar({ null }, {}, FakeCipher()), Handler(Looper.getMainLooper()))
        try {
            client.configure(CenterAddress.parse(server.url("/").toString().trimEnd('/')))
            awaitCondition { client.state.value.initCount == 1 }
            assertTrue(client.state.value.managedCenter)

            ws.send(frames[1])
            awaitCondition { client.state.value.initCount == 2 }
            assertFalse(client.state.value.managedCenter)

            ws.send(frames[2])
            awaitCondition { client.state.value.initCount == 3 }
            assertFalse(client.state.value.managedCenter)

            ws.send(frames[3])
            awaitCondition { client.state.value.initCount == 4 }
            assertTrue(client.state.value.managedCenter)
        } finally {
            client.close()
            shadowOf(Looper.getMainLooper()).idle()
            server.shutdown()
        }
    }

    @Test
    fun hostInfoParsesPeerPoolAndPeerMedia() {
        val full = HostInfo.parse(
            JSONObject()
                .put("id", "pc-1")
                .put("label", "Desktop")
                .put("connected", true)
                .put("peerPool", 1)
                .put("peerMedia", true),
        )!!
        assertTrue(full.peerPool)
        assertTrue(full.peerMedia)

        val relayOnly = HostInfo.parse(
            JSONObject()
                .put("id", "pc-2")
                .put("label", "Relay")
                .put("connected", true)
                .put("peerPool", 0),
        )!!
        assertFalse(relayOnly.peerPool)
        assertFalse(relayOnly.peerMedia)
    }

    @Test
    fun defaultSettingsHostIdAndVisibleTabsMatchCenterAndNodeRoles() {
        val offline = HostInfo(id = "off", label = "Offline", type = "remote", connected = false)
        val phone = HostInfo(id = "phone", label = "Phone", type = "remote", connected = true, codexOnly = true)
        val desktop = HostInfo(id = "pc", label = "PC", type = "remote", connected = true, codexOnly = false)

        assertEquals("phone", defaultSettingsHostId(managedCenter = true, hosts = listOf(offline, phone, desktop), initialHostId = null))
        assertNull(defaultSettingsHostId(managedCenter = true, hosts = listOf(offline), initialHostId = null))
        assertEquals("pc", defaultSettingsHostId(managedCenter = true, hosts = listOf(offline, desktop), initialHostId = "off"))
        assertNull(defaultSettingsHostId(managedCenter = false, hosts = listOf(offline, phone, desktop), initialHostId = null))
        assertEquals("pc", defaultSettingsHostId(managedCenter = false, hosts = listOf(offline, desktop), initialHostId = "pc"))

        assertEquals(
            listOf(RemoteSettingsTab.GENERAL, RemoteSettingsTab.LOGIN),
            visibleRemoteSettingsTabs(null, null, managedCenter = false),
        )
        assertTrue(visibleRemoteSettingsTabs(null, null, managedCenter = true).isEmpty())
        assertEquals(
            listOf(RemoteSettingsTab.GENERAL),
            visibleRemoteSettingsTabs("phone", phone, managedCenter = true),
        )
        assertEquals(
            listOf(
                RemoteSettingsTab.GENERAL,
                RemoteSettingsTab.NODE,
                RemoteSettingsTab.ACCOUNTS,
                RemoteSettingsTab.PROVIDERS,
                RemoteSettingsTab.BROWSER,
            ),
            visibleRemoteSettingsTabs("pc", desktop, managedCenter = true),
        )
    }

    @Test
    fun modelSelectionOptionsIncludeAllModelsBeyondSixteenAndPreserveUnknownCurrent() {
        val models = buildList {
            for (i in 1..20) {
                add(ModelOption(id = "claude-$i", label = "Claude $i", backend = "claude", effortLevels = listOf("low", "high")))
            }
            add(ModelOption(id = "agy/gemini-4-neon", label = "Gemini 4 Neon", backend = "agy", effortLevels = listOf("medium", "high")))
            add(ModelOption(id = "agy/gemini-4-helium", label = "Gemini 4 Helium", backend = "agy", effortLevels = listOf("low", "medium", "high")))
            add(ModelOption(id = "agy/gemini-4-carbon", label = "Gemini 4 Carbon", backend = "agy"))
            add(ModelOption(id = "agy/gemini-4-hydrogen", label = "Gemini 4 Hydrogen", backend = "agy"))
            add(ModelOption(id = "qoder/auto", label = "Qoder Auto", backend = "qoder"))
        }

        val options = modelSelectionOptions(models, currentModelId = "legacy/custom-model")
        // 1 system default + 1 preserved unknown current + 25 models = 27
        assertEquals(27, options.size)
        val ids = options.mapNotNull { it.value }.toSet()
        assertTrue("legacy/custom-model" in ids)
        assertTrue("agy/gemini-4-helium" in ids)
        assertTrue("agy/gemini-4-neon" in ids)
        assertTrue("qoder/auto" in ids)

        val helium = models.first { it.id == "agy/gemini-4-helium" }
        val efforts = effortSelectionOptions(helium, currentEffort = "xhigh")
        assertEquals(listOf(null, "low", "medium", "high", "xhigh"), efforts.map { it.value })
    }

    @Test
    fun shareDraftValidationRejectsBadIdsDuplicatesAndBlankPaths() {
        assertTrue(isValidShareDraft("books_2026-a", "/data/books", emptySet()))
        assertFalse(isValidShareDraft("bad/id", "/data/books", emptySet()))
        assertFalse(isValidShareDraft("books", "/data/books", setOf("books")))
        assertFalse(isValidShareDraft("books", "   ", emptySet()))
        assertFalse(isValidShareDraft("a".repeat(65), "/data/books", emptySet()))
    }
}
