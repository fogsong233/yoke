package fogsong.yoke.ui

import fogsong.yoke.data.model.*
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class SurfaceGrantOptionsTest {
    private val agent = AgentInfo("reviewer", "Reviewer", "model", "A", "#fff")
    private val workspace = WorkspaceInfo(
        "chat", "Team", "Project", "source", portable = true, agents = listOf(agent),
        projectLink = ProjectLink("project", "worker"),
    )
    private val ready = CenterUiState(connected = true, permissionsSupported = true)
    private val view = SurfaceGrantOption(SurfaceGrant.READ_ONLY, true)
    private val control = SurfaceGrantOption(SurfaceGrant.CONTROL, true)

    private fun grants(vararg rules: AccessRule, member: AgentInfo = agent) =
        ready.copy(permissions = AgentPermissions(1, rules.toList(), emptyList(), emptyList()))
            .surfaceGrants("target", workspace, member)

    @Test fun neverOffersReadOnlyToOldCentersOrBeforeTheInitialSnapshot() {
        assertEquals(listOf(control), ready.copy(permissionsSupported = false).surfaceGrants("target", workspace, agent))
        assertTrue(ready.surfaceGrants("target", workspace, agent).isEmpty())
        assertEquals(listOf(view, control), grants())
        assertTrue(grants(member = agent.copy(busy = true)).none { it.enabled })
    }

    @Test fun combinesTheTargetDeviceProjectAndAgentEvenWhenAgentRunsElsewhere() {
        val readOnly = AccessPreset.READ_ONLY.modes()
        for (scope in listOf(
            AccessScope(), AccessScope("target"), AccessScope(projectId = "project"),
            AccessScope(workspaceId = "chat"), AccessScope("target", workspaceId = "chat", agentId = "reviewer"),
        )) {
            assertEquals(listOf(view), grants(AccessRule(scope, readOnly),
                AccessRule(AccessScope("target", "project"), AccessPreset.ASK_FIRST.modes())))
        }
        assertEquals(listOf(view, control), grants(
            AccessRule(AccessScope("source"), readOnly), AccessRule(AccessScope(projectId = "other"), readOnly),
            AccessRule(AccessScope(workspaceId = "elsewhere", agentId = "reviewer"), readOnly),
            AccessRule(AccessScope(workspaceId = "chat", agentId = "other"), readOnly),
        ))
    }

    @Test fun denyingObservationDisablesBothChoicesIncludingPreviouslyAllowedControl() {
        val denied = AccessRule(AccessScope("target", "project"), mapOf(AccessAction.VIEW to AccessMode.DENY))
        assertEquals(listOf(view.copy(enabled = false), control.copy(enabled = false)), grants(denied))
        assertEquals(listOf(view.copy(enabled = false)), grants(
            denied, AccessRule(AccessScope("target"), AccessPreset.READ_ONLY.modes()),
        ))
    }
}
