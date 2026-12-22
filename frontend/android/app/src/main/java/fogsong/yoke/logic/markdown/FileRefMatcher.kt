package fogsong.yoke.logic.markdown

internal object FileRefMatcher {
    private val FILE_EXT = Regex(
        """\.(tsx?|jsx?|mjs|cjs|json|jsonl|md|mdx|txt|log|cpp|cppm|cc|cxx|c|h|hpp|hh|hxx|ixx|cu|cuh|py|rs|go|java|kt|swift|rb|lua|sh|bash|zsh|fish|toml|ya?ml|ini|cfg|conf|css|scss|html?|xml|svg|sql|diff|patch|cmake|lock|csv|tex|bib|proto|zig|nix|png|jpe?g|gif|webp|pdf)$""",
        RegexOption.IGNORE_CASE,
    )
    private val FILE_NAME = Regex(
        """^(Makefile|GNUmakefile|Dockerfile|Containerfile|Justfile|LICENSE|README|CHANGELOG|\.gitignore|\.gitattributes|\.gitmodules|\.editorconfig|\.prettierrc|\.prettierignore|\.npmrc|\.nvmrc|\.clang-format|\.clang-tidy|\.clangd|\.env(\.\w+)?)$""",
    )
    private val DRIVE = Regex("""^[A-Za-z]:/""")
    private val NOT_A_PATH = Regex("""[\\*+?^$|(){}<>"'`,;]|^[A-Za-z]:/""")
    private val DOMAIN = Regex("""^[\w-]+(\.[\w-]+)*\.(com|org|net|io|dev|app|ai|co|cn|me|so)$""", RegexOption.IGNORE_CASE)
    private val SLASH_COMMAND = Regex("""^/[^/.]+$""")
    private val ANCHOR_LINE = Regex("""^(.+?)(?::(\d+)(?:-(\d+))?(?::\d+)?|#L?(\d+)(?:-L?(\d+))?)?$""")
    private val SECTION_SUFFIX = Regex("""#(?!L?\d+(?:-L?\d+)?$)[\w.-]*$""")
    private val SCHEME = Regex("""^[a-z][a-z0-9+-]*:(?!\d)""", RegexOption.IGNORE_CASE)

    fun inlineFileRef(raw: String): String? {
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) return null
        if (trimmed.startsWith("file://", ignoreCase = true) || trimmed.startsWith("sandbox:/", ignoreCase = true)) {
            return linkFileRef(trimmed)
        }
        val normalized = trimmed.replace('\\', '/')
        if (normalized.startsWith("//") || normalized.contains("://") || normalized.any { it.isWhitespace() }) return null
        if (DRIVE.containsMatchIn(normalized)) return withoutSection(normalized)
        if (NOT_A_PATH.containsMatchIn(normalized)) return null
        val path = ANCHOR_LINE.find(withoutSection(normalized))?.groupValues?.get(1) ?: return null
        if (SLASH_COMMAND.matches(path)) return null
        val anchored = path.startsWith("/") || path.startsWith("~/") || path.startsWith("./") || path.startsWith("../")
        val segments = path.split('/')
        val last = segments.lastOrNull().orEmpty()
        if (!anchored && segments.size > 1 && DOMAIN.matches(segments[0])) return null
        if (segments.size == 1 && last.startsWith(".") && !FILE_NAME.matches(last)) return null
        if (!anchored && !path.endsWith("/") && !FILE_EXT.containsMatchIn(last) && !FILE_NAME.matches(last)) return null
        return withoutSection(normalized)
    }

    fun linkFileRef(href: String): String? {
        var s = href.trim().replace(Regex("""\?[^#]*"""), "")
            .replace(Regex("""#(?!L?\d+(?:-L?\d+)?$).*$"""), "")
        s = runCatching { java.net.URLDecoder.decode(s, "UTF-8") }.getOrDefault(s)
        s = s.trim().replace('\\', '/')
        if (s.startsWith("file://", ignoreCase = true)) {
            s = s.substring(7).replace(Regex("""^localhost/""", RegexOption.IGNORE_CASE), "/")
            if (!s.startsWith("/") && !DRIVE.containsMatchIn(s)) return null
        } else {
            s = s.replace(Regex("""^(?:sandbox|file):(?=/)""", RegexOption.IGNORE_CASE), "")
        }
        s = s.replace(Regex("""^/(?=[a-z]:/)""", RegexOption.IGNORE_CASE), "")
        if (s.isEmpty() || s.startsWith("#") || s.startsWith("//") || s.any { it == '\u0000' || it == '\r' || it == '\n' }) return null
        if (!DRIVE.containsMatchIn(s) && SCHEME.containsMatchIn(s)) return null
        return s
    }

    private fun withoutSection(path: String): String =
        if (FILE_EXT.containsMatchIn(path)) path else SECTION_SUFFIX.replace(path, "")
}
