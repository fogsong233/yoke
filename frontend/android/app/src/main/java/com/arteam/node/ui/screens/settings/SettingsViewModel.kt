package com.arteam.node.ui.screens.settings

import androidx.lifecycle.ViewModel
import com.arteam.node.data.model.CenterUiState
import com.arteam.node.logic.CenterClient
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

internal enum class SettingsPage(val title: String) {
    ROOT("设置"),
    APPEARANCE("外观与显示"),
    CENTER_GENERAL("Center 与工作区"),
    LOCAL_NODE("本机节点与 Codex"),
    DEVICES("设备管理与注册"),
    PERMISSIONS("屏幕共享与权限"),
    DOWNLOADS("下载管理"),
    ADVANCED("诊断与高级"),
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
