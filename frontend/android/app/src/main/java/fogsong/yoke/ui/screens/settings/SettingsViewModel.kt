package fogsong.yoke.ui.screens.settings

import fogsong.yoke.core.UiText
import androidx.lifecycle.ViewModel
import fogsong.yoke.data.model.CenterUiState
import fogsong.yoke.logic.CenterClient
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

internal enum class SettingsPage(private val display: () -> String) {
    ROOT({ UiText.settings }),
    APPEARANCE({ UiText.appearance }),
    CENTER_GENERAL({ UiText.center_and_workspaces }),
    LOCAL_NODE({ UiText.local_node_and_codex }),
    DEVICES({ UiText.device_management }),
    P2P({ UiText.p2p_status }),
    PERMISSIONS({ UiText.screen_sharing_and_permissions }),
    DOWNLOADS({ UiText.downloads }),
    ADVANCED({ UiText.diagnostics_and_advanced_settings });

    val title get() = display()
}

/**
 * Holds navigation state and Center state access for SettingsActivity / SettingsScreen.
 */
internal class SettingsViewModel(
    private val centerClient: CenterClient,
) : ViewModel() {
    private val mutablePage = MutableStateFlow(SettingsPage.ROOT)
    val currentPage: StateFlow<SettingsPage> = mutablePage.asStateFlow()

    val centerState: StateFlow<CenterUiState> = centerClient.state

    fun navigate(page: SettingsPage) {
        mutablePage.value = page
    }

    fun navigateByName(name: String?) {
        if (name.isNullOrBlank()) return
        SettingsPage.entries.firstOrNull { it.name.equals(name, ignoreCase = true) }?.let {
            mutablePage.value = it
        }
    }

    fun popBack(): Boolean {
        if (mutablePage.value == SettingsPage.ROOT) return false
        mutablePage.value = SettingsPage.ROOT
        return true
    }

    suspend fun logout() {
        centerClient.logout()
    }
}
