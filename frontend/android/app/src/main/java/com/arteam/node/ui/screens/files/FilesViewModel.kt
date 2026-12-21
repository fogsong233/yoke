package com.arteam.node.ui.screens.files

import com.arteam.node.core.UiText
import com.arteam.node.data.model.SharedFile
import androidx.lifecycle.ViewModel
import com.arteam.node.data.model.FileViewResult
import com.arteam.node.data.model.GitChangedFile
import com.arteam.node.logic.CenterClient
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update

internal fun devicePath(value: String): String {
    val path = value.trim().replace('\\', '/')
    if (path.matches(Regex("[A-Za-z]:/*"))) return path.take(2) + "/"
    return path.trimEnd('/').ifEmpty { if (path.startsWith('/')) "/" else "~" }
}

internal fun fileParent(path: String): String? {
    if (path == "." || path == "/" || path == "~" || path.matches(Regex("[A-Za-z]:/"))) return null
    val parent = path.substringBeforeLast('/', ".")
    return if (parent.isEmpty()) "/" else devicePath(parent)
}

internal fun childPath(parent: String, name: String) =
    if (parent == ".") name else parent.trimEnd('/') + "/" + name

internal fun pathTrail(path: String): List<String> =
    generateSequence(path) { fileParent(it) }.takeWhile { it != "." }.toList().asReversed()

internal data class FilesUiState(
    val tab: Int = 0,
    val currentPath: String = ".",
    val fileResult: FileViewResult? = null,
    val loadingFile: Boolean = false,
    val pdfBytes: ByteArray? = null,
    val pdfError: String? = null,
    val diffFiles: List<GitChangedFile> = emptyList(),
    val diffAgainst: String = "",
    val diffTop: String = "",
    val diffBranch: String? = null,
    val diffBase: String? = null,
    val selectedDiffFile: GitChangedFile? = null,
    val changesTruncated: Boolean = false,
    val diffTruncated: Boolean = false,
    val diffError: String? = null,
    val diffContent: String? = null,
    val loadingDiff: Boolean = false,
    val reloadTick: Int = 0,
) {
    val truncationNotice: String? get() = when {
        tab == 1 && selectedDiffFile != null && diffTruncated -> UiText.only_the_first_part_of_the_diff
        tab == 1 && selectedDiffFile == null && changesTruncated -> UiText.only_the_first_files_are_listed
        tab == 0 && !isPdfPath && fileResult?.truncated == true ->
            if (fileResult.isDirectory) UiText.only_the_first_entries_are_listed else UiText.only_the_first_part_of_the_file
        else -> null
    }
    val isPdfPath: Boolean get() = currentPath.endsWith(".pdf", ignoreCase = true)
}

/**
 * Holds file browser, PDF preview, and git diff state for FilesScreen.
 */
internal class FilesViewModel(
    private val workspaceId: String,
    initialPath: String?,
    private val client: CenterClient,
    initialTab: Int = 0,
    private val isProject: Boolean = false,
    private val shared: SharedFile? = null,
) : ViewModel() {
    private val normalizedInitial = shared?.file?.path ?: initialPath?.replace(Regex("""(?::\d+(?:-\d+)?(?::\d+)?|#L?\d+(?:-L?\d+)?)$"""), "")?.trim().orEmpty().ifEmpty { "." }
    private val mutableState = MutableStateFlow(FilesUiState(tab = initialTab, currentPath = normalizedInitial))
    val state: StateFlow<FilesUiState> = mutableState.asStateFlow()

    fun selectTab(tab: Int) {
        mutableState.update { it.copy(tab = tab) }
    }

    fun openPath(path: String) {
        if (shared != null) return
        val next = path.trim().ifEmpty { "." }
        mutableState.update { it.copy(currentPath = next, fileResult = null, pdfBytes = null, pdfError = null) }
    }

    fun navigateUp(): Boolean {
        if (shared != null) return false
        val cur = mutableState.value
        return when {
            cur.tab == 1 && cur.selectedDiffFile != null -> {
                mutableState.update { it.copy(selectedDiffFile = null, diffContent = null) }
                true
            }
            cur.tab == 0 -> {
                openPath(fileParent(cur.currentPath) ?: return false)
                true
            }
            else -> false
        }
    }

    fun selectDiffFile(file: GitChangedFile?) {
        mutableState.update { it.copy(selectedDiffFile = file, diffContent = null, diffTruncated = false, diffError = null) }
    }

    fun refresh() {
        mutableState.update { it.copy(reloadTick = it.reloadTick + 1) }
    }

    suspend fun loadCurrentPath() {
        val cur = mutableState.value
        if (cur.isPdfPath) {
            mutableState.update { it.copy(loadingFile = true, pdfError = null) }
            val url = client.rawFileUrl(workspaceId, cur.currentPath, isProject, shared)
            if (url != null) {
                client.fetchRawBytes(url)
                    .onSuccess { bytes -> mutableState.update { it.copy(pdfBytes = bytes, loadingFile = false) } }
                    .onFailure { err -> mutableState.update { it.copy(pdfError = err.message ?: UiText.cannot_load_pdf, loadingFile = false) } }
            } else {
                mutableState.update { it.copy(pdfError = UiText.center_address_not_configured, loadingFile = false) }
            }
        } else {
            mutableState.update { it.copy(loadingFile = true) }
            val result = client.fetchFile(workspaceId, cur.currentPath, isProject, shared)
            mutableState.update { it.copy(fileResult = result, loadingFile = false) }
        }
    }

    suspend fun loadDiffList() {
        mutableState.update { it.copy(loadingDiff = true, diffError = null) }
        client.fetchDiffList(workspaceId).onSuccess { res ->
            mutableState.update { it.copy(diffAgainst = res.against, diffFiles = res.files,
                diffTop = res.top, diffBranch = res.branch, diffBase = res.base, changesTruncated = res.truncated) }
        }.onFailure { err ->
            mutableState.update { it.copy(diffError = err.message ?: UiText.cannot_load_changes) }
        }
        mutableState.update { it.copy(loadingDiff = false) }
    }

    suspend fun loadSelectedDiff() {
        val cur = mutableState.value
        val file = cur.selectedDiffFile ?: return
        mutableState.update { it.copy(loadingDiff = true, diffError = null) }
        val diff = client.fetchFileDiff(workspaceId, file, cur.diffAgainst)
        mutableState.update {
            if (it.selectedDiffFile != file) it
            else it.copy(diffContent = diff.getOrNull()?.text, diffTruncated = diff.getOrNull()?.truncated == true, loadingDiff = false,
                diffError = diff.exceptionOrNull()?.let { err -> err.message ?: UiText.cannot_load_diff })
        }
    }
}
