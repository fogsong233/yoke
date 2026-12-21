package com.arteam.node.ui

import com.arteam.node.core.CenterAddress

import android.os.Handler
import android.os.Looper
import com.arteam.node.app.MainRoute
import com.arteam.node.data.auth.AppearanceStore
import com.arteam.node.data.auth.CenterCookieJar
import com.arteam.node.data.auth.SessionCipher
import com.arteam.node.data.download.DownloadStore
import com.arteam.node.data.model.CenterUiState
import com.arteam.node.data.model.WorkspaceInfo
import com.arteam.node.logic.CenterClient
import com.arteam.node.ui.screens.chat.ChatViewModel
import com.arteam.node.ui.screens.files.FilesViewModel
import com.arteam.node.ui.screens.main.MainViewModel
import com.arteam.node.ui.screens.settings.SettingsPage
import com.arteam.node.ui.screens.settings.SettingsViewModel
import java.io.File
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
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
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], manifest = Config.NONE)
class ViewModelTest {
    private class FakeCipher : SessionCipher {
        override fun encrypt(plain: String): String = "enc:$plain"
        override fun decrypt(encoded: String): String? =
            if (encoded.startsWith("enc:")) encoded.removePrefix("enc:") else null
    }

    @Test
    fun mainViewModelManagesWorkspaceSelectionRoutesAndDrafts() {
        val ctx = RuntimeEnvironment.getApplication()
        val appearance = AppearanceStore.create(ctx)
        var raw: String? = null
        val client = CenterClient(CenterCookieJar({ raw }, { raw = it }, FakeCipher()), Handler(Looper.getMainLooper()))
        val tempDir = File(ctx.cacheDir, "vm-dl-${System.nanoTime()}").apply { mkdirs() }
        val downloads = DownloadStore(ctx, { OkHttpClient() }, { null }, downloadDir = tempDir, exportToPublicDownloads = false)
        try {
            val vm = MainViewModel(appearance, client, downloads)
            val state = CenterUiState(
                initialized = true,
                workspaces = listOf(
                    WorkspaceInfo(id = "archived", name = "Old", project = "p1", hostId = "h1", archivedAt = 10L, lastMessageAt = 999L),
                    WorkspaceInfo(id = "w1", name = "Alpha", project = "p1", hostId = "h1", lastMessageAt = 100L),
                    WorkspaceInfo(id = "w2", name = "Beta", project = "p1", hostId = "h1", lastMessageAt = 500L),
                ),
            )
            vm.onCenterInitialized(state)
            assertEquals("w2", vm.uiState.value.activeWorkspaceId)

            vm.navigate(MainRoute.Files("w2", "src"))
            assertEquals(MainRoute.Files("w2", "src"), vm.uiState.value.route)
            assertTrue(vm.popRoute())
            assertEquals(MainRoute.Chat, vm.uiState.value.route)
            assertFalse(vm.popRoute())

            vm.saveDraft("w2", "hello draft")
            assertEquals("hello draft", vm.draftFor("w2"))

            vm.selectWorkspace("w1")
            assertEquals("w1", vm.uiState.value.activeWorkspaceId)
            assertEquals("w1", appearance.activeWorkspaceId)
        } finally {
            client.close()
            downloads.close()
            tempDir.deleteRecursively()
        }
    }

    @Test
    fun filesViewModelLoadsFilesDiffsAndNavigatesUp() = runBlocking {
        val server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.path.orEmpty()
                return when {
                    path.startsWith("/api/file?") -> MockResponse().setResponseCode(200).setBody(
                        """{"kind":"text","path":"src/Main.kt","content":"fun main() {}","size":13,"totalLines":1}""",
                    )
                    path.startsWith("/api/diff?") -> MockResponse().setResponseCode(200).setBody(
                        """{"against":"abc1234","truncated":false,"files":[{"path":"src/Main.kt","status":"modified","added":2,"removed":1}]}""",
                    )
                    path.startsWith("/api/diff/file?") -> MockResponse().setResponseCode(200).setBody(
                        """{"diff":"@@ -1 +1 @@"}""",
                    )
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }
        server.start()
        var raw: String? = null
        val client = CenterClient(CenterCookieJar({ raw }, { raw = it }, FakeCipher()), Handler(Looper.getMainLooper()))
        try {
            client.configure(CenterAddress.parse(server.url("/").toString().trimEnd('/')))
            shadowOf(Looper.getMainLooper()).idle()

            val vm = FilesViewModel("w1", "src/Main.kt:42", client)
            assertEquals("src/Main.kt", vm.state.value.currentPath)

            vm.loadCurrentPath()
            assertEquals("fun main() {}", vm.state.value.fileResult?.content)

            vm.selectTab(1)
            vm.loadDiffList()
            assertEquals("abc1234", vm.state.value.diffAgainst)
            assertEquals(1, vm.state.value.diffFiles.size)

            vm.selectDiffFile(vm.state.value.diffFiles.first())
            vm.loadSelectedDiff()
            assertEquals("@@ -1 +1 @@", vm.state.value.diffContent)

            assertTrue(vm.navigateUp())
            assertEquals(null, vm.state.value.selectedDiffFile)
            vm.selectTab(0)
            assertTrue(vm.navigateUp())
            assertEquals("src", vm.state.value.currentPath)
            assertTrue(vm.navigateUp())
            assertEquals(".", vm.state.value.currentPath)
            assertFalse(vm.navigateUp())
        } finally {
            client.close()
            shadowOf(Looper.getMainLooper()).idle()
            server.shutdown()
        }
    }

    @Test
    fun settingsAndChatViewModelsHandleNavigationAndOverlayState() {
        var raw: String? = null
        val client = CenterClient(CenterCookieJar({ raw }, { raw = it }, FakeCipher()), Handler(Looper.getMainLooper()))
        try {
            val settingsVm = SettingsViewModel(client)
            assertEquals(SettingsPage.ROOT, settingsVm.currentPage.value)
            settingsVm.navigateByName("devices")
            assertEquals(SettingsPage.DEVICES, settingsVm.currentPage.value)
            assertTrue(settingsVm.popBack())
            assertEquals(SettingsPage.ROOT, settingsVm.currentPage.value)
            assertFalse(settingsVm.popBack())

            val chatVm = ChatViewModel()
            chatVm.setShowAgentsSheet(true)
            chatVm.setShowSentOverlay(true)
            assertTrue(chatVm.uiState.value.showAgentsSheet)
            assertTrue(chatVm.uiState.value.showSentOverlay)
            chatVm.resetForWorkspaceChange()
            assertFalse(chatVm.uiState.value.showAgentsSheet)
            assertFalse(chatVm.uiState.value.showSentOverlay)
        } finally {
            client.close()
        }
    }
}
