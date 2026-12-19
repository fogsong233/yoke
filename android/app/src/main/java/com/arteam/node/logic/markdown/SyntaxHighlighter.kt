package com.arteam.node.logic.markdown

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight

/**
 * Lightweight, zero-dependency syntax highlighter for code blocks inside Compose.
 * Supports Kotlin, Java, TS/JS/TSX/JSX, Python, Rust, Go, C/C++, JSON, YAML, TOML, SQL, Bash, HTML/XML, CSS, Diff.
 */
internal object SyntaxHighlighter {
    private data class Palette(
        val plain: Color,
        val keyword: Color,
        val string: Color,
        val number: Color,
        val comment: Color,
        val type: Color,
        val function: Color,
        val property: Color,
        val diffAdd: Color,
        val diffRemove: Color,
        val diffHunk: Color,
    )

    private val DarkPalette = Palette(
        plain = Color(0xFFE6EDF3),
        keyword = Color(0xFFFF7B72),
        string = Color(0xFFA5D6FF),
        number = Color(0xFF79C0FF),
        comment = Color(0xFF8B949E),
        type = Color(0xFFFFA657),
        function = Color(0xFFD2A8FF),
        property = Color(0xFF7EE787),
        diffAdd = Color(0xFF7EE787),
        diffRemove = Color(0xFFFFA198),
        diffHunk = Color(0xFF79C0FF),
    )

    private val LightPalette = Palette(
        plain = Color(0xFF1F2328),
        keyword = Color(0xFFCF222E),
        string = Color(0xFF0A3069),
        number = Color(0xFF0550AE),
        comment = Color(0xFF6E7781),
        type = Color(0xFF953800),
        function = Color(0xFF8250DF),
        property = Color(0xFF116329),
        diffAdd = Color(0xFF116329),
        diffRemove = Color(0xFFCF222E),
        diffHunk = Color(0xFF0550AE),
    )

    private val C_LIKE_KEYWORDS = setOf(
        "fun", "val", "var", "class", "interface", "object", "data", "sealed", "enum", "override",
        "private", "public", "protected", "internal", "open", "abstract", "suspend", "inline", "reified",
        "return", "if", "else", "when", "for", "while", "do", "break", "continue", "try", "catch", "finally",
        "throw", "import", "package", "as", "is", "in", "null", "true", "false", "this", "super", "companion",
        "const", "let", "function", "async", "await", "export", "default", "from", "type", "extends",
        "implements", "new", "void", "static", "final", "switch", "case", "typeof", "instanceof", "undefined",
        "def", "elif", "except", "pass", "lambda", "with", "yield", "None", "True", "False", "and", "or", "not",
        "fn", "mut", "pub", "struct", "impl", "trait", "match", "use", "mod", "where", "crate", "self", "Some",
        "func", "chan", "defer", "go", "range", "select", "map", "int", "string", "bool", "float", "double",
        "long", "auto", "constexpr", "template", "typename", "namespace", "include", "SELECT", "FROM", "WHERE",
        "INSERT", "INTO", "UPDATE", "DELETE", "CREATE", "TABLE", "INDEX", "JOIN", "ON", "AND", "OR", "NOT",
        "select", "from", "where", "insert", "into", "update", "delete", "create", "table", "index", "join",
        "echo", "export", "fi", "then", "elif", "esac", "done", "local", "exit", "set", "unset", "cd", "git",
    )

    private val HASH_COMMENT_LANGS = setOf(
        "py", "python", "sh", "bash", "zsh", "shell", "yaml", "yml", "toml", "ini", "cfg", "conf", "rb", "ruby", "cmake",
    )
    private val DIFF_LANGS = setOf("diff", "patch")
    private val JSON_LANGS = setOf("json", "jsonl", "jsonc")

    private val TOKEN_REGEX = Regex(
        """(//[^\n]*|/\*[\s\S]*?\*/)|(""" +
            """"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|(""" +
            """\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b|0x[0-9a-fA-F]+)|(""" +
            """\b[A-Z][A-Za-z0-9_]*\b)|(""" +
            """\b[a-z_][A-Za-z0-9_]*(?=\s*\())|(""" +
            """\b[A-Za-z_][A-Za-z0-9_]*\b)|(""" +
            """@[A-Za-z_][A-Za-z0-9_]*)""",
    )

    private val HASH_COMMENT_REGEX = Regex("""#[^\n]*""")
    private val JSON_KEY_REGEX = Regex(""""(?:\\.|[^"\\\n])*"(?=\s*:)""")

    fun highlight(code: String, language: String, isDark: Boolean): AnnotatedString {
        val p = if (isDark) DarkPalette else LightPalette
        val lang = language.trim().lowercase()
        if (lang in DIFF_LANGS) return highlightDiff(code, p)

        return buildAnnotatedString {
            append(code)
            addStyle(SpanStyle(color = p.plain), 0, code.length)

            val hashComments = lang in HASH_COMMENT_LANGS
            if (hashComments) {
                for (m in HASH_COMMENT_REGEX.findAll(code)) {
                    addStyle(SpanStyle(color = p.comment, fontStyle = FontStyle.Italic), m.range.first, m.range.last + 1)
                }
            }

            if (lang in JSON_LANGS) {
                for (m in JSON_KEY_REGEX.findAll(code)) {
                    addStyle(SpanStyle(color = p.property), m.range.first, m.range.last + 1)
                }
            }

            for (m in TOKEN_REGEX.findAll(code)) {
                val start = m.range.first
                val end = m.range.last + 1
                when {
                    m.groups[1] != null -> addStyle(SpanStyle(color = p.comment, fontStyle = FontStyle.Italic), start, end)
                    m.groups[2] != null -> {
                        val isJsonKey = lang in JSON_LANGS && code.getOrNull(end) == ':'
                        if (!isJsonKey) addStyle(SpanStyle(color = p.string), start, end)
                    }
                    m.groups[3] != null -> addStyle(SpanStyle(color = p.number), start, end)
                    m.groups[4] != null -> {
                        val word = m.value
                        if (word in C_LIKE_KEYWORDS) addStyle(SpanStyle(color = p.keyword, fontWeight = FontWeight.Medium), start, end)
                        else addStyle(SpanStyle(color = p.type), start, end)
                    }
                    m.groups[5] != null -> {
                        val word = m.value
                        if (word in C_LIKE_KEYWORDS) addStyle(SpanStyle(color = p.keyword, fontWeight = FontWeight.Medium), start, end)
                        else addStyle(SpanStyle(color = p.function), start, end)
                    }
                    m.groups[6] != null -> {
                        if (m.value in C_LIKE_KEYWORDS) {
                            addStyle(SpanStyle(color = p.keyword, fontWeight = FontWeight.Medium), start, end)
                        }
                    }
                    m.groups[7] != null -> addStyle(SpanStyle(color = p.function), start, end)
                }
            }
        }
    }

    private fun highlightDiff(code: String, p: Palette): AnnotatedString = buildAnnotatedString {
        append(code)
        var offset = 0
        for (line in code.split('\n')) {
            val end = offset + line.length
            when {
                line.startsWith("+++") || line.startsWith("---") || line.startsWith("diff ") || line.startsWith("index ") ->
                    addStyle(SpanStyle(color = p.comment, fontWeight = FontWeight.SemiBold), offset, end)
                line.startsWith("@@") ->
                    addStyle(SpanStyle(color = p.diffHunk, fontWeight = FontWeight.SemiBold), offset, end)
                line.startsWith("+") ->
                    addStyle(SpanStyle(color = p.diffAdd), offset, end)
                line.startsWith("-") ->
                    addStyle(SpanStyle(color = p.diffRemove), offset, end)
                else ->
                    addStyle(SpanStyle(color = p.plain), offset, end)
            }
            offset = end + 1
        }
    }
}
