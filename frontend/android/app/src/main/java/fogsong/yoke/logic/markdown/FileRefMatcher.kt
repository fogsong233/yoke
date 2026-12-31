package fogsong.yoke.logic.markdown

internal data class ParsedFileRef(
    val path: String,
    val line: Int? = null,
    val endLine: Int? = null,
)

internal object FileRefMatcher {
    private val FILE_EXT = Regex(
        """\.(tsx?|jsx?|mjs|cjs|json|jsonl|md|mdx|txt|log|cpp|cppm|cc|cxx|c|h|hpp|hh|hxx|ixx|cu|cuh|py|rs|go|java|kt|swift|rb|lua|sh|bash|zsh|fish|toml|ya?ml|ini|cfg|conf|css|scss|html?|xml|svg|sql|diff|patch|cmake|lock|csv|tex|bib|proto|zig|nix|png|jpe?g|gif|webp|pdf)$""",
        RegexOption.IGNORE_CASE,
    )
    private val FILE_NAME = Regex(
        """^(Makefile|GNUmakefile|Dockerfile|Containerfile|Justfile|LICENSE|README|CHANGELOG|\.gitignore|\.gitattributes|\.gitmodules|\.editorconfig|\.prettierrc|\.prettierignore|\.npmrc|\.nvmrc|\.clang-format|\.clang-tidy|\.clangd|\.env(\.\w+)?)$""",
    )
    private val DRIVE = Regex("""^[A-Za-z]:/""")
    private val NOT_A_PATH = Regex("""[\\*+?^$|(){}<>"'`,;]""")
    private val DOMAIN = Regex("""^[\w-]+(\.[\w-]+)*\.(com|org|net|io|dev|app|ai|co|cn|me|so)$""", RegexOption.IGNORE_CASE)
    private val SLASH_COMMAND = Regex("""^/[^/.]+$""")
    private val ANCHOR_LINE = Regex("""^(.+?)(?::(\d+)(?:-(\d+))?(?::\d+)?|#L?(\d+)(?:-L?(\d+))?)?$""")
    private val SECTION_SUFFIX = Regex("""#(?!L?\d+(?:-L?\d+)?$)[\w.-]*$""")
    private val SCHEME = Regex("""^[a-z][a-z0-9+-]*:(?!\d)""", RegexOption.IGNORE_CASE)

    fun parseTarget(raw: String): ParsedFileRef {
        val s = raw.trim()
        val match = ANCHOR_LINE.find(s) ?: return ParsedFileRef(s)
        val path = match.groupValues[1]
        val line = (match.groupValues[2].ifEmpty { match.groupValues[4] }).toIntOrNull()?.takeIf { it > 0 }
        val rawEnd = (match.groupValues[3].ifEmpty { match.groupValues[5] }).toIntOrNull()?.takeIf { it > 0 }
        val endLine = rawEnd?.takeIf { line != null && it > line }
        return ParsedFileRef(path, line, endLine)
    }

    fun inlineFileRef(raw: String): String? {
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) return null
        if (trimmed.startsWith("file://", ignoreCase = true) || trimmed.startsWith("sandbox:/", ignoreCase = true)) {
            return linkFileRef(trimmed)
        }
        val normalized = trimmed.replace('\\', '/')
        if (normalized.startsWith("//") || normalized.contains("://")) return null
        val windows = DRIVE.containsMatchIn(normalized)
        if (!windows && (normalized.any { it.isWhitespace() } || NOT_A_PATH.containsMatchIn(normalized))) return null
        val target = withoutSection(normalized)
        val ref = parseTarget(target)
        val path = ref.path
        if (!canOpenFile(path)) return null
        if (SLASH_COMMAND.matches(path)) return null
        val anchored = path.startsWith("/") || path.startsWith("~/") || path.startsWith("./") || path.startsWith("../")
        val segments = path.split('/')
        val last = segments.lastOrNull().orEmpty()
        if (!anchored && segments.size > 1 && DOMAIN.matches(segments[0])) return null
        if (segments.size == 1 && last.startsWith(".") && !FILE_NAME.matches(last)) return null
        val located = ref.line != null && (anchored || windows || segments.size > 1)
        if (!FILE_EXT.containsMatchIn(last) && !FILE_NAME.matches(last) && !located) return null
        return target
    }

    fun linkFileRef(href: String): String? {
        var s = href.trim().replace(Regex("""\?[^#]*"""), "")
            .replace(Regex("""#(?!L?\d+(?:-L?\d+)?$).*$"""), "")
        s = percentDecode(s)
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
        return s.takeIf { canOpenFile(parseTarget(it).path) }
    }

    fun canOpenFile(rawPath: String): Boolean {
        val path = rawPath.trim().replace('\\', '/')
        val leaf = path.substringAfterLast('/')
        return leaf.isNotEmpty() && leaf != "." && leaf != ".." && leaf != "~" &&
            path.none { it == '\u0000' || it == '\r' || it == '\n' }
    }

    // Decode %XX UTF-8 sequences like JS decodeURIComponent while preserving literal '+'.
    internal fun percentDecode(input: String): String {
        if ('%' !in input) return input
        val out = StringBuilder(input.length)
        val bytes = java.io.ByteArrayOutputStream()
        val decoder = Charsets.UTF_8.newDecoder()
            .onMalformedInput(java.nio.charset.CodingErrorAction.REPORT)
            .onUnmappableCharacter(java.nio.charset.CodingErrorAction.REPORT)
        var i = 0
        while (i < input.length) {
            if (input[i] == '%' && i + 2 < input.length) {
                val hi = hexDigit(input[i + 1])
                val lo = hexDigit(input[i + 2])
                if (hi >= 0 && lo >= 0) {
                    val runStart = i
                    bytes.reset()
                    while (i + 2 < input.length && input[i] == '%') {
                        val h = hexDigit(input[i + 1])
                        val l = hexDigit(input[i + 2])
                        if (h < 0 || l < 0) break
                        bytes.write((h shl 4) or l)
                        i += 3
                    }
                    val decoded = runCatching {
                        decoder.reset()
                        decoder.decode(java.nio.ByteBuffer.wrap(bytes.toByteArray())).toString()
                    }.getOrNull()
                    if (decoded != null) out.append(decoded)
                    else out.append(input, runStart, i)
                    continue
                }
            }
            out.append(input[i])
            i++
        }
        return out.toString()
    }

    private fun hexDigit(c: Char): Int = when (c) {
        in '0'..'9' -> c - '0'
        in 'a'..'f' -> c - 'a' + 10
        in 'A'..'F' -> c - 'A' + 10
        else -> -1
    }

    private fun withoutSection(path: String): String =
        if (FILE_EXT.containsMatchIn(path)) path else SECTION_SUFFIX.replace(path, "")
}
