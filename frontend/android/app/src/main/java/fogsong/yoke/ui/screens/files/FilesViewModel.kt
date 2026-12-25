package fogsong.yoke.ui.screens.files

import fogsong.yoke.core.UiText
import fogsong.yoke.data.model.SharedFile
import androidx.lifecycle.ViewModel
import fogsong.yoke.data.model.FileViewResult
import fogsong.yoke.data.model.GitChangedFile
import fogsong.yoke.logic.CenterClient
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
    private val initialCachedFile = client.peekCachedFile(workspaceId, normalizedInitial, isProject, shared)
    private val initialCachedPdf = if (normalizedInitial.endsWith(".pdf", ignoreCase = true)) {
        client.rawFileUrl(workspaceId, normalizedInitial, isProject, shared)?.let(client::peekCachedPdf)
    } else null
    private val initialCachedDiffList = client.peekCachedDiffList(workspaceId)
    private val mutableState = MutableStateFlow(
        FilesUiState(
            tab = initialTab,
            currentPath = normalizedInitial,
            fileResult = initialCachedFile,
            pdfBytes = initialCachedPdf,
            diffAgainst = initialCachedDiffList?.against.orEmpty(),
            diffFiles = initialCachedDiffList?.files.orEmpty(),
            diffTop = initialCachedDiffList?.top.orEmpty(),
            diffBranch = initialCachedDiffList?.branch,
            diffBase = initialCachedDiffList?.base,
            changesTruncated = initialCachedDiffList?.truncated == true,
        ),
    )
    val state: StateFlow<FilesUiState> = mutableState.asStateFlow()

    fun selectTab(tab: Int) {
        mutableState.update { it.copy(tab = tab) }
    }

    fun openPath(path: String) {
        if (shared != null) return
        val next = path.trim().ifEmpty { "." }
        val cachedFile = client.peekCachedFile(workspaceId, next, isProject, shared)
        val cachedPdf = if (next.endsWith(".pdf", ignoreCase = true)) {
            client.rawFileUrl(workspaceId, next, isProject, shared)?.let(client::peekCachedPdf)
        } else null
        mutableState.update {
            it.copy(
                currentPath = next,
                fileResult = cachedFile,
                pdfBytes = cachedPdf,
                pdfError = null,
            )
        }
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
        val cur = mutableState.value
        val cached = file?.let { client.peekCachedFileDiff(workspaceId, it, cur.diffAgainst) }
        mutableState.update {
            it.copy(
                selectedDiffFile = file,
                diffContent = cached?.text,
                diffTruncated = cached?.truncated == true,
                diffError = null,
            )
        }
    }

    fun refresh() {
        mutableState.update { it.copy(reloadTick = it.reloadTick + 1) }
    }

    suspend fun loadCurrentPath(forceRefresh: Boolean = false) {
        val cur = mutableState.value
        if (cur.isPdfPath) {
            val url = client.rawFileUrl(workspaceId, cur.currentPath, isProject, shared)
            val cached = if (!forceRefresh && url != null) client.peekCachedPdf(url) else null
            if (cached != null) {
                mutableState.update { it.copy(pdfBytes = cached, pdfError = null, loadingFile = false) }
                return
            }
            if (cur.pdfBytes == null) {
                mutableState.update { it.copy(loadingFile = true, pdfError = null) }
            }
            if (url != null) {
                client.fetchRawBytes(url, forceRefresh = forceRefresh)
                    .onSuccess { bytes -> mutableState.update { it.copy(pdfBytes = bytes, pdfError = null, loadingFile = false) } }
                    .onFailure { err -> mutableState.update { it.copy(pdfError = err.message ?: UiText.cannot_load_pdf, loadingFile = false) } }
            } else {
                mutableState.update { it.copy(pdfError = UiText.center_address_not_configured, loadingFile = false) }
            }
        } else {
            val cached = client.peekCachedFile(workspaceId, cur.currentPath, isProject, shared)
            if (cached != null && cur.fileResult == null) {
                mutableState.update { it.copy(fileResult = cached, loadingFile = false) }
            }
            if (!forceRefresh && cached != null && client.isCachedFileFresh(workspaceId, cur.currentPath, isProject, shared)) {
                mutableState.update { it.copy(fileResult = cached, loadingFile = false) }
                return
            }
            // Only show blocking spinner when nothing is cached yet (stale-while-revalidate!).
            if (cached == null && cur.fileResult == null) {
                mutableState.update { it.copy(loadingFile = true) }
            }
            val result = client.fetchFile(workspaceId, cur.currentPath, isProject, shared, forceRefresh = forceRefresh)
            mutableState.update {
                if (it.currentPath != cur.currentPath) it
                else if (result.error != null && it.fileResult != null && !forceRefresh) it.copy(loadingFile = false)
                else it.copy(fileResult = result, loadingFile = false)
            }
        }
    }

    suspend fun loadDiffList(forceRefresh: Boolean = false) {
        val cached = client.peekCachedDiffList(workspaceId)
        if (cached != null && mutableState.value.diffFiles.isEmpty()) {
            mutableState.update {
                it.copy(
                    diffAgainst = cached.against,
                    diffFiles = cached.files,
                    diffTop = cached.top,
                    diffBranch = cached.branch,
                    diffBase = cached.base,
                    changesTruncated = cached.truncated,
                )
            }
        }
        if (!forceRefresh && cached != null && client.isCachedDiffListFresh(workspaceId)) {
            mutableState.update { it.copy(loadingDiff = false, diffError = null) }
            return
        }
        if (cached == null && mutableState.value.diffFiles.isEmpty()) {
            mutableState.update { it.copy(loadingDiff = true, diffError = null) }
        }
        client.fetchDiffList(workspaceId, forceRefresh = forceRefresh).onSuccess { res ->
            mutableState.update {
                it.copy(
                    diffAgainst = res.against,
                    diffFiles = res.files,
                    diffTop = res.top,
                    diffBranch = res.branch,
                    diffBase = res.base,
                    changesTruncated = res.truncated,
                    diffError = null,
                )
            }
        }.onFailure { err ->
            mutableState.update {
                if (it.diffFiles.isNotEmpty() && !forceRefresh) it
                else it.copy(diffError = err.message ?: UiText.cannot_load_changes)
            }
        }
        mutableState.update { it.copy(loadingDiff = false) }
    }

    suspend fun loadSelectedDiff(forceRefresh: Boolean = false) {
        val cur = mutableState.value
        val file = cur.selectedDiffFile ?: return
        val cached = client.peekCachedFileDiff(workspaceId, file, cur.diffAgainst)
        if (cached != null && cur.diffContent == null) {
            mutableState.update { it.copy(diffContent = cached.text, diffTruncated = cached.truncated, diffError = null) }
        }
        if (!forceRefresh && cached != null && client.isCachedFileDiffFresh(workspaceId, file, cur.diffAgainst)) {
            mutableState.update { it.copy(loadingDiff = false, diffError = null) }
            return
        }
        if (cached == null && cur.diffContent == null) {
            mutableState.update { it.copy(loadingDiff = true, diffError = null) }
        }
        val diff = client.fetchFileDiff(workspaceId, file, cur.diffAgainst, forceRefresh = forceRefresh)
        mutableState.update {
            if (it.selectedDiffFile != file) it
            else it.copy(
                diffContent = diff.getOrNull()?.text ?: it.diffContent,
                diffTruncated = diff.getOrNull()?.truncated ?: it.diffTruncated,
                loadingDiff = false,
                diffError = diff.exceptionOrNull()?.let { err ->
                    if (it.diffContent != null && !forceRefresh) null else (err.message ?: UiText.cannot_load_diff)
                },
            )
        }
    }
}
