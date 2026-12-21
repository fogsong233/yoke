
package com.arteam.node.runtime

import com.arteam.node.data.model.CenterUiState
import com.arteam.node.data.model.WorkspaceInfo
import com.arteam.node.data.model.PluginWorkspaceState
import com.arteam.node.data.model.applyPluginPatch
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PluginProtocolTest {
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
}
