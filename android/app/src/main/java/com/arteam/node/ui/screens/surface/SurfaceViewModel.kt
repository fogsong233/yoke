package com.arteam.node.ui.screens.surface

import androidx.lifecycle.ViewModel
import com.arteam.node.data.model.CenterUiState
import com.arteam.node.logic.CenterClient
import kotlinx.coroutines.flow.StateFlow
import org.json.JSONObject

/**
 * Encapsulates Live Surface lifecycle, lease control, and geometry-epoch-aware human input commands.
 */
internal class SurfaceViewModel(
    private val client: CenterClient,
) : ViewModel() {
    val state: StateFlow<CenterUiState> = client.state

    fun listSurfaces() {
        client.listSurfaces()
    }

    fun watch(hostId: String, surfaceId: String, tier: String = "server") {
        client.watchSurface(hostId, surfaceId, tier)
    }

    fun unwatch(hostId: String, surfaceId: String) {
        client.unwatchSurface(hostId, surfaceId)
    }

    fun snapshot(hostId: String, surfaceId: String) {
        client.requestSurfaceSnapshot(hostId, surfaceId)
    }

    fun grantLease(hostId: String, surfaceId: String) {
        client.grantSurfaceLease(hostId, surfaceId)
    }

    fun revokeLease(hostId: String, surfaceId: String, leaseId: String?) {
        client.revokeSurfaceLease(hostId, surfaceId, leaseId)
    }

    fun sendInput(hostId: String, surfaceId: String, leaseId: String, input: JSONObject) {
        client.sendHumanInput(
            hostId = hostId,
            surfaceId = surfaceId,
            leaseId = leaseId,
            input = input,
            geometryEpoch = state.value.surfaceGeometryEpoch,
        )
    }

    override fun onCleared() {
        val cur = state.value
        val hostId = cur.activeSurfaceHostId
        val surfaceId = cur.activeSurfaceId
        if (hostId != null && surfaceId != null) {
            client.unwatchSurface(hostId, surfaceId)
        }
    }
}
