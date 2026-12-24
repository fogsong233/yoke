
package fogsong.yoke.runtime

import fogsong.yoke.data.auth.BloomTone
import fogsong.yoke.data.model.CenterUiState
import fogsong.yoke.data.model.CommandInfo
import fogsong.yoke.data.model.WorkspaceInfo
import fogsong.yoke.data.model.PluginWorkspaceState
import fogsong.yoke.data.model.applyPluginAssets
import fogsong.yoke.data.model.applyPluginPatch
import fogsong.yoke.data.model.composerCommands
import fogsong.yoke.data.model.resolveViewTitle
import fogsong.yoke.ui.components.BloomArtPaths
import fogsong.yoke.ui.screens.chat.components.buildPluginFetchFrame
import fogsong.yoke.ui.screens.chat.components.buildWebAppThemeJson
import fogsong.yoke.ui.theme.bloomPalette
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PluginProtocolTest {
    @Test fun parsesBothViewModesAndOmitsCommandsForAStandaloneWorkspace() {
        val state = CenterUiState(commands = listOf(CommandInfo("effort")))
        for (mode in listOf("fullscreen", "split", "launcher", "standalone")) {
            val workspace = requireNotNull(WorkspaceInfo.parse(JSONObject("""
                {"id":"view","view":{"viewId":"ops","mode":"$mode"},"agents":[]}
            """)))
            assertEquals(mode, workspace.view?.mode)
            assertEquals(emptyList<String>(), workspace.agents.map { it.id })
            val expected = if (mode == "standalone") emptyList() else listOf("effort")
            assertEquals(expected, state.composerCommands(workspace).map { it.name })
        }
    }

    @Test fun composerOnlyHidesAgentCompletionsForAnOptedInPlugin() {
        val workspace = requireNotNull(WorkspaceInfo.parse(JSONObject("""{"id":"cockpit"}""")))
        val state = CenterUiState(commands = listOf(CommandInfo("effort"), CommandInfo("compact")))
        val legacy = JSONObject("""{"workspaceId":"cockpit","summary":{"plugin":{"commands":[{"id":"status"}]}}}""")
        val mixed = requireNotNull(PluginWorkspaceState.parse(legacy))
        assertEquals(false, mixed.hideAgentCommands)
        assertEquals(listOf("status", "effort", "compact"),
            state.copy(pluginStates = mapOf(workspace.id to mixed)).composerCommands(workspace).map { it.name })
        legacy.getJSONObject("summary").getJSONObject("plugin").put("hideAgentCommands", true)
        val hidden = requireNotNull(PluginWorkspaceState.parse(legacy))
        assertEquals(true, hidden.hideAgentCommands)
        assertEquals(listOf("status"),
            state.copy(pluginStates = mapOf(workspace.id to hidden)).composerCommands(workspace).map { it.name })
        assertEquals(listOf("effort", "compact"), state.composerCommands(workspace).map { it.name })
    }

    @Test fun webAppBundleMustMatchWorkspaceWidgetAndApprovedHash() {
        val hash = "a".repeat(64)
        val page = requireNotNull(PluginWorkspaceState.parse(JSONObject("""
            {"workspaceId":"cockpit","summary":{"hash":"$hash","plugin":{
              "triggerStates":[{"id":"schedule","enabled":false,"running":0,"type":"cron"}]
            }},"view":{"id":"view:app","hash":"$hash","revision":0,
              "ui":{"kind":"web_app","viewId":"app","actions":[]}}}
        """)))
        assertEquals(false, page.triggers.single().getBoolean("enabled"))
        val state = CenterUiState(pluginStates = mapOf("cockpit" to page))
        val assets = JSONObject("""
            {"workspaceId":"cockpit","widgetId":"view:app","hash":"wrong","bundle":{
              "entry":"index.html","assets":{"index.html":"PHA+aGk8L3A+"}
            }}
        """)
        assertEquals(state, applyPluginAssets(state, assets))
        val updated = applyPluginAssets(state, assets.put("hash", hash))
        assertEquals("index.html", updated.pluginStates.getValue("cockpit").webAssets?.getString("entry"))
    }

    @Test fun restoresViewAndUpdatesPersistedCardAndPageInPlace() {
        val workspace = requireNotNull(WorkspaceInfo.parse(JSONObject("""
            {"id":"cockpit","view":{"viewId":"ops","mode":"fullscreen"},"messages":[
              {"id":"plugin:1","kind":"system","widget":{"id":"plugin:1","revision":0,"ui":{
                "kind":"ui","tree":{"id":"status","type":"markdown","text":"old"}
              }}}
            ]}
        """)))
        assertEquals("fullscreen", workspace.view?.mode)
        assertNull(WorkspaceInfo.parse(JSONObject("""{"id":"ordinary"}"""))?.view)
        val page = requireNotNull(PluginWorkspaceState.parse(JSONObject("""
            {"workspaceId":"cockpit","summary":{"plugin":{"commands":[{"id":"status"}],"probes":[{"id":"web","status":"up"}]}},
              "view":{"id":"view:ops","revision":1,"ui":{"kind":"ui","tree":{"id":"page","type":"page","children":[]}}}}
        """)))
        assertEquals("status", page.commands.single().name)
        assertEquals("up", page.probes.single().status)
        val state = CenterUiState(workspaces = listOf(workspace), pluginStates = mapOf("cockpit" to page))
        val updated = applyPluginPatch(state, JSONObject("""
            {"workspaceId":"cockpit","messageId":"plugin:1","widget":{"id":"plugin:1","revision":1,"ui":{
                "kind":"ui","tree":{"id":"status","type":"markdown","text":"new"}
            }}}
        """))
        assertEquals("new", updated.workspaces.single().messages.single().widget?.tree?.getString("text"))
        assertEquals(page, updated.pluginStates.getValue("cockpit"))
        val split = applyPluginPatch(updated, JSONObject("""
            {"workspaceId":"cockpit","widget":{"id":"view:ops","revision":2,"ui":{
                "kind":"ui","tree":{"id":"page","type":"page","title":"changed","children":[]}
            }}}
        """))
        assertEquals(2L, split.pluginStates.getValue("cockpit").view?.revision)
        assertEquals("changed", split.pluginStates.getValue("cockpit").view?.tree?.getString("title"))
    }

    @Test fun resolvesDeclaredViewTitleAndFallsBackCleanly() {
        val parsed = requireNotNull(PluginWorkspaceState.parse(JSONObject("""
            {"workspaceId":"w1","summary":{"plugin":{
              "views":[
                {"id":"nvda","title":"NVIDIA (NVDA) Live","kind":"web_app","mode":"launcher"},
                {"id":"ops","title":"Operations","kind":"ui"}
              ]
            }}}
        """)))
        assertEquals("NVIDIA (NVDA) Live", parsed.resolveViewTitle("nvda", "Fallback Name"))
        assertEquals("Operations", parsed.resolveViewTitle("ops", "Fallback Name"))
        assertEquals("Fallback Name", parsed.resolveViewTitle("missing", "Fallback Name"))
        assertEquals("Fallback Name", (null as PluginWorkspaceState?).resolveViewTitle("nvda", "Fallback Name"))
    }

    @Test fun viewQuiltAndBackUseRounded960SymbolPaths() {
        for (icon in listOf("view_quilt", "back")) {
            val d = BloomArtPaths.symbols[icon]
            assertNotNull("$icon must be in 960x960 symbols", d)
            assertTrue("$icon should contain rounded quadratic curves", d!!.contains('Q'))
            val nodes = BloomArtPaths.parseNodes(d)
            assertTrue("$icon should parse to multiple vector nodes", nodes.size >= 10)
        }
        assertFalse(BloomArtPaths.symbols.getValue("view_quilt").contains("M3 4H21"))
        assertFalse(BloomArtPaths.symbols.getValue("back").contains("M20 12H4"))
    }

    @Test fun buildsFullWebAppThemeTokensAndFetchRequestFrame() {
        val hex = Regex("^#[0-9a-f]{6}$")
        for (dark in listOf(false, true)) {
            val theme = buildWebAppThemeJson(bloomPalette(BloomTone.MONO, dark))
            assertEquals(if (dark) "dark" else "light", theme.getString("mode"))
            val tokens = theme.getJSONObject("tokens")
            for (key in listOf(
                "background", "surface", "surface2", "text", "secondary",
                "muted", "border", "accent", "ok", "danger", "warn",
            )) {
                assertTrue("token $key should be #rrggbb", hex.matches(tokens.getString(key)))
            }
        }

        val frame = buildPluginFetchFrame(
            workspaceId = "w1",
            widgetId = "view:nvda",
            hash = "a".repeat(64),
            requestId = "11111111-1111-4111-8111-111111111111",
            url = "https://api.example.test/quote",
            init = JSONObject()
                .put("method", "POST")
                .put("headers", JSONObject().put("Accept", "application/json"))
                .put("body", """{"symbol":"NVDA"}"""),
        )
        assertEquals("plugin_fetch", frame.getString("type"))
        assertEquals("w1", frame.getString("workspaceId"))
        assertEquals("view:nvda", frame.getString("widgetId"))
        assertEquals("POST", frame.getString("method"))
        assertEquals("application/json", frame.getJSONObject("headers").getString("Accept"))
        assertEquals("""{"symbol":"NVDA"}""", frame.getString("body"))
    }
}
