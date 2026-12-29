package fogsong.yoke.logic

import fogsong.yoke.core.UiText
import fogsong.yoke.data.model.CenterUiState
import fogsong.yoke.data.model.ProjectInfo
import fogsong.yoke.data.model.WorkspaceInfo
import fogsong.yoke.logic.markdown.FileRefMatcher
import fogsong.yoke.logic.markdown.ParsedFileRef

internal sealed interface ResolvedFileTarget {
    data class Open(
        val rootId: String,
        val rootName: String,
        val path: String,
        val isProject: Boolean = false,
        val line: Int? = null,
        val endLine: Int? = null,
    ) : ResolvedFileTarget

    data class Unavailable(val reason: String) : ResolvedFileTarget
}

/**
 * Pure Kotlin resolver mapping Markdown/code file references to a concrete workspace or project root
 * across devices, worktrees, task workspaces, and handoff source sessions.
 */
internal object FileTargetResolver {
    private val DRIVE_PREFIX = Regex("""^[A-Za-z]:/""")
    private val UNC_PREFIX = Regex("""^//[^/]+""")

    fun resolve(
        rawRef: String,
        sourceWorkspaceId: String?,
        state: CenterUiState,
    ): ResolvedFileTarget = resolve(FileRefMatcher.parseTarget(rawRef), sourceWorkspaceId, state)

    fun resolve(
        ref: ParsedFileRef,
        sourceWorkspaceId: String?,
        state: CenterUiState,
    ): ResolvedFileTarget {
        val path = normalizePath(ref.path)
        if (path.isEmpty()) return ResolvedFileTarget.Unavailable(UiText.unable_to_open_link)

        val source = state.workspaceById(sourceWorkspaceId)
        val isHomeAnchored = path == "~" || path.startsWith("~/")
        if (isAbsolutePath(path) || isHomeAnchored) {
            return resolveAbsolute(path, ref.line, ref.endLine, source, state, isHomeAnchored)
        }
        return resolveRelative(path, ref.line, ref.endLine, source, state)
    }

    /**
     * Resolves a link clicked inside a previewed Markdown file relative to [currentPath]'s directory.
     */
    fun resolveRelativeLink(
        currentPath: String,
        rawRef: String,
        isProject: Boolean = false,
        shared: Boolean = false,
    ): ParsedFileRef {
        val parsed = FileRefMatcher.parseTarget(rawRef)
        val linkPath = normalizePath(parsed.path)
        if (linkPath.isEmpty()) return parsed
        if (isAbsolutePath(linkPath) || linkPath == "~" || linkPath.startsWith("~/")) {
            return parsed.copy(path = linkPath)
        }
        if (isProject && (linkPath == "notes" || linkPath.startsWith("notes/"))) {
            return parsed.copy(path = linkPath)
        }
        val parent = parentDir(currentPath)
        val resolved = joinNormalized(parent, linkPath, clampAboveRoot = shared)
        return parsed.copy(path = resolved)
    }

    internal fun isAbsolutePath(path: String): Boolean {
        val norm = normalizePath(path)
        return isWindowsPath(norm) || norm.startsWith("/")
    }

    internal fun isWindowsPath(path: String): Boolean =
        DRIVE_PREFIX.containsMatchIn(path) || UNC_PREFIX.containsMatchIn(path)

    internal fun normalizePath(raw: String): String {
        var s = raw.trim().replace('\\', '/')
        if (DRIVE_PREFIX.containsMatchIn(s)) {
            s = s[0].uppercaseChar() + s.substring(1)
        }
        s = if (UNC_PREFIX.containsMatchIn(s)) {
            "//" + s.substring(2).replace(Regex("""/+"""), "/")
        } else {
            s.replace(Regex("""/+"""), "/")
        }
        return if (s.length > 1 && s.endsWith("/") && !s.matches(Regex("""^[A-Za-z]:/$"""))) {
            s.trimEnd('/')
        } else s
    }

    internal fun isPathInside(fullPath: String, rootPath: String): Boolean {
        val normFull = normalizePath(fullPath)
        val normRoot = normalizePath(rootPath)
        if (normRoot.isEmpty()) return false
        val winRoot = isWindowsPath(normRoot)
        if (winRoot != isWindowsPath(normFull)) return false
        val f = if (winRoot) normFull.lowercase() else normFull
        val r = if (winRoot) normRoot.lowercase() else normRoot
        val prefix = if (r.endsWith("/")) r else "$r/"
        return f == r || f.startsWith(prefix)
    }

    private fun resolveAbsolute(
        path: String,
        line: Int?,
        endLine: Int?,
        source: WorkspaceInfo?,
        state: CenterUiState,
        isHomeAnchored: Boolean,
    ): ResolvedFileTarget {
        val sourceProjectId = source?.projectLink?.projectId
        val sourceHostId = source?.hostId
        val nonTaskWithCwd = state.workspaces.filter { !it.task && it.cwd.isNotBlank() }

        // 1 & 2. Search ALL non-task workspaces containing path across all hosts.
        // Prefer connected > non-archived > same project > same host > deepest cwd > source tie-breaker,
        // so worktrees nested under a repo root win over the parent workspace.
        if (!isHomeAnchored) {
            val wsMatch = nonTaskWithCwd
                .filter { isPathInside(path, it.cwd) }
                .maxWithOrNull(workspaceRankComparator(sourceProjectId, sourceHostId, source?.id, state))
            if (wsMatch != null) {
                return ResolvedFileTarget.Open(wsMatch.id, wsMatch.name, path, isProject = false, line = line, endLine = endLine)
            }

            // 3. Search ALL projects with non-empty root containing path.
            val projMatch = state.projects
                .filter { it.root.isNotBlank() && isPathInside(path, it.root) }
                .maxWithOrNull(projectRankComparator(sourceProjectId, sourceHostId, state))
            if (projMatch != null) {
                return ResolvedFileTarget.Open(projMatch.id, projMatch.name, path, isProject = true, line = line, endLine = endLine)
            }
        }

        // 4. No root prefix matches (e.g. /tmp/report.md, C:/Users/..., ~/notes.md): match OS style.
        val targetIsWindows = isWindowsPath(path)
        fun matchesOs(cwd: String): Boolean = isHomeAnchored || (isWindowsPath(cwd) == targetIsWindows)

        if (source != null && !source.task && source.cwd.isNotBlank() && matchesOs(source.cwd) &&
            isHostConnected(source.hostId, state)
        ) {
            return ResolvedFileTarget.Open(source.id, source.name, path, isProject = false, line = line, endLine = endLine)
        }

        val connectedFallback = nonTaskWithCwd
            .filter { isHostConnected(it.hostId, state) && matchesOs(it.cwd) }
            .maxWithOrNull(workspaceRankComparator(sourceProjectId, sourceHostId, source?.id, state))
        if (connectedFallback != null) {
            return ResolvedFileTarget.Open(connectedFallback.id, connectedFallback.name, path, isProject = false, line = line, endLine = endLine)
        }

        if (source != null && !source.task && source.cwd.isNotBlank() && matchesOs(source.cwd)) {
            return ResolvedFileTarget.Open(source.id, source.name, path, isProject = false, line = line, endLine = endLine)
        }

        return ResolvedFileTarget.Unavailable(UiText.file_target_no_workspace)
    }

    private fun resolveRelative(
        path: String,
        line: Int?,
        endLine: Int?,
        source: WorkspaceInfo?,
        state: CenterUiState,
    ): ResolvedFileTarget {
        if (source != null && !source.task && source.cwd.isNotBlank()) {
            return ResolvedFileTarget.Open(source.id, source.name, path, isProject = false, line = line, endLine = endLine)
        }
        val project = source?.projectLink?.projectId?.let(state::projectById)
        if (project != null && (project.root.isNotBlank() || path == "notes" || path.startsWith("notes/"))) {
            return ResolvedFileTarget.Open(project.id, project.name, path, isProject = true, line = line, endLine = endLine)
        }
        return ResolvedFileTarget.Unavailable(UiText.file_target_no_workspace)
    }

    private fun isHostConnected(hostId: String?, state: CenterUiState): Boolean =
        state.connected && (state.hostById(hostId)?.connected != false)

    private fun workspaceRankComparator(
        sourceProjectId: String?,
        sourceHostId: String?,
        sourceWorkspaceId: String?,
        state: CenterUiState,
    ): Comparator<WorkspaceInfo> = compareBy<WorkspaceInfo>(
        { isHostConnected(it.hostId, state) },
        { !it.isArchived },
        { sourceProjectId != null && it.projectLink?.projectId == sourceProjectId },
        { sourceHostId != null && it.hostId == sourceHostId },
        { normalizePath(it.cwd).length },
        { sourceWorkspaceId != null && it.id == sourceWorkspaceId },
    )

    private fun projectRankComparator(
        sourceProjectId: String?,
        sourceHostId: String?,
        state: CenterUiState,
    ): Comparator<ProjectInfo> = compareBy<ProjectInfo>(
        { isHostConnected(it.hostId, state) },
        { !it.isArchived },
        { sourceProjectId != null && it.id == sourceProjectId },
        { sourceHostId != null && it.hostId == sourceHostId },
        { normalizePath(it.root).length },
    )

    private fun parentDir(currentPath: String): String {
        val norm = normalizePath(currentPath)
        if (norm.isEmpty() || norm == "." || norm == "/" || norm == "~") return norm.ifEmpty { "." }
        if (norm.matches(Regex("""^[A-Za-z]:/$"""))) return norm
        val cut = norm.lastIndexOf('/')
        return when {
            cut < 0 -> "."
            cut == 0 -> "/"
            DRIVE_PREFIX.containsMatchIn(norm) && cut == 2 -> norm.substring(0, 3)
            else -> norm.substring(0, cut)
        }
    }

    private fun joinNormalized(baseDir: String, relative: String, clampAboveRoot: Boolean): String {
        val normBase = normalizePath(baseDir)
        val rootPrefix = when {
            DRIVE_PREFIX.containsMatchIn(normBase) -> normBase.substring(0, 3)
            normBase.startsWith("/") -> "/"
            normBase == "~" || normBase.startsWith("~/") -> "~/"
            else -> ""
        }
        val baseBody = when {
            rootPrefix.isNotEmpty() -> normBase.removePrefix(rootPrefix).removePrefix(rootPrefix.trimEnd('/'))
            normBase == "." -> ""
            else -> normBase
        }
        val parts = ArrayList<String>()
        if (baseBody.isNotEmpty()) {
            baseBody.split('/').filterTo(parts) { it.isNotEmpty() && it != "." }
        }
        for (seg in relative.split('/')) {
            when {
                seg.isEmpty() || seg == "." -> Unit
                seg == ".." -> {
                    if (parts.isNotEmpty() && parts.last() != "..") parts.removeAt(parts.lastIndex)
                    else if (rootPrefix.isEmpty() && !clampAboveRoot) parts.add("..")
                }
                else -> parts.add(seg)
            }
        }
        val joined = parts.joinToString("/")
        return when {
            rootPrefix.isNotEmpty() -> (rootPrefix + joined).let {
                if (it != rootPrefix && it.endsWith("/")) it.trimEnd('/') else it
            }
            joined.isEmpty() -> "."
            else -> joined
        }
    }
}
