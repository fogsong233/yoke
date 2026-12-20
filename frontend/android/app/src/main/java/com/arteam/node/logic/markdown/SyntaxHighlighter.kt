package com.arteam.node.logic.markdown

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight

/**
 * Single-pass, zero-dependency syntax highlighter matching Web Bloom's exact palettes:
 * - Light mode: `frontend/webview/src/themes/bloom/styles.css` (`data-night="0"` `.hljs-*` rules)
 * - Dark mode: `highlight.js/styles/github-dark.css`
 * Comments and strings are matched in a single priority pass so inner tokens never clobber them.
 */
internal object SyntaxHighlighter {
    internal data class Palette(
        val plain: Color,
        val keyword: Color,
        val title: Color,
        val string: Color,
        val number: Color,
        val comment: Color,
        val type: Color,
        val tag: Color,
        val attr: Color,
        val diffAdd: Color,
        val diffRemove: Color,
        val diffHunk: Color,
    )

    // `highlight.js/styles/github-dark.css`
    internal val DarkPalette = Palette(
        plain = Color(0xFFC9D1D9),
        keyword = Color(0xFFFF7B72),
        title = Color(0xFFD2A8FF),
        string = Color(0xFFA5D6FF),
        number = Color(0xFF79C0FF),
        comment = Color(0xFF8B949E),
        type = Color(0xFFFFA657),
        tag = Color(0xFF7EE787),
        attr = Color(0xFF79C0FF),
        diffAdd = Color(0xFF7EE787),
        diffRemove = Color(0xFFFFA198),
        diffHunk = Color(0xFF79C0FF),
    )

    // Exact `frontend/webview/src/themes/bloom/styles.css` (`&[data-night="0"] .hljs-*`)
    internal val LightPalette = Palette(
        plain = Color(0xFF1A1B2E),
        keyword = Color(0xFF873B92),
        title = Color(0xFF194DA8),
        string = Color(0xFF00695B),
        number = Color(0xFF9E3F17),
        comment = Color(0xFF626679),
        type = Color(0xFF873B92),
        tag = Color(0xFF873B92),
        attr = Color(0xFF9E3F17),
        diffAdd = Color(0xFF00695B),
        diffRemove = Color(0xFFB42318),
        diffHunk = Color(0xFF194DA8),
    )

    private val HASH_COMMENT_LANGS = setOf(
        "py", "python", "sh", "bash", "zsh", "shell", "yaml", "yml", "toml", "ini", "cfg", "conf",
        "rb", "ruby", "cmake", "makefile", "mk", "dockerfile", "perl", "r", "ps1", "powershell",
    )
    private val SQL_LANGS = setOf("sql", "sqlite", "postgres", "postgresql", "mysql")
    private val LUA_LANGS = setOf("lua")
    private val DIFF_LANGS = setOf("diff", "patch")
    private val JSON_LANGS = setOf("json", "jsonl", "jsonc")
    private val MARKUP_LANGS = setOf("html", "htm", "xml", "svg", "xhtml", "vue", "svelte")
    private val CSS_LANGS = setOf("css", "scss", "sass", "less")
    private val CONFIG_LANGS = setOf("yaml", "yml", "toml", "ini", "cfg", "conf")
    private val SHELL_LANGS = setOf("sh", "bash", "zsh", "shell")

    private val KEYWORDS = setOf(
        // Kotlin / Java
        "fun", "val", "var", "class", "interface", "object", "data", "sealed", "enum", "override",
        "private", "public", "protected", "internal", "open", "abstract", "suspend", "inline", "reified",
        "return", "if", "else", "when", "for", "while", "do", "break", "continue", "try", "catch", "finally",
        "throw", "throws", "import", "package", "as", "is", "in", "out", "by", "init", "companion",
        "extends", "implements", "new", "void", "static", "final", "volatile", "synchronized", "super", "this",
        "switch", "case", "default", "instanceof", "record", "permits",
        // TypeScript / JavaScript
        "const", "let", "function", "async", "await", "export", "from", "type", "typeof", "keyof",
        "readonly", "declare", "namespace", "module", "infer", "satisfies", "delete", "yield", "of",
        // Python
        "def", "elif", "except", "pass", "lambda", "with", "raise", "assert", "del", "global", "nonlocal",
        "and", "or", "not", "async", "await", "match", "case",
        // Rust / Go / C / C++ / C#
        "fn", "mut", "pub", "struct", "impl", "trait", "use", "mod", "where", "crate", "unsafe", "ref", "move",
        "func", "chan", "defer", "go", "range", "select", "map", "fallthrough",
        "auto", "constexpr", "consteval", "template", "typename", "include", "define", "ifdef", "ifndef",
        "endif", "pragma", "sizeof", "alignof", "noexcept", "virtual", "explicit", "friend", "using", "operator",
        "extern", "typedef", "union", "signed", "unsigned", "short", "long", "double", "float", "char", "int",
        "bool", "string", "byte", "rune", "uint", "int32", "int64", "uint32", "uint64", "usize", "isize",
        // SQL
        "SELECT", "FROM", "WHERE", "INSERT", "INTO", "VALUES", "UPDATE", "SET", "DELETE", "CREATE", "DROP",
        "ALTER", "TABLE", "INDEX", "VIEW", "JOIN", "LEFT", "RIGHT", "INNER", "OUTER", "ON", "GROUP", "BY",
        "ORDER", "ASC", "DESC", "LIMIT", "OFFSET", "HAVING", "DISTINCT", "UNION", "ALL", "AS", "AND", "OR",
        "NOT", "NULL", "IS", "IN", "LIKE", "EXISTS", "CASE", "WHEN", "THEN", "ELSE", "END", "PRIMARY", "KEY",
        "select", "from", "where", "insert", "into", "values", "update", "set", "delete", "create", "drop",
        "alter", "table", "index", "view", "join", "left", "right", "inner", "outer", "on", "group", "order",
        "limit", "offset", "having", "distinct", "primary", "key",
        // Shell / Lua
        "fi", "then", "esac", "done", "local", "export", "unset", "readonly", "function", "elif", "until",
        "elseif", "repeat", "end",
    )

    private val LITERALS = setOf(
        "null", "true", "false", "undefined", "NaN", "Infinity", "None", "True", "False", "nil", "nullptr",
    )

    private val BUILTINS = setOf(
        "println", "print", "require", "check", "error", "listOf", "mutableListOf", "mapOf", "setOf", "remember",
        "console", "Promise", "Array", "Object", "Map", "Set", "Error", "JSON", "Math", "Date", "RegExp",
        "len", "range", "dict", "list", "set", "tuple", "str", "int", "float", "bool", "enumerate", "zip",
        "echo", "cd", "git", "npm", "npx", "node", "python3", "grep", "sed", "awk", "curl", "mkdir", "rm",
        "cp", "mv", "cat", "ls", "find", "chmod", "exit", "eval", "exec",
    )

    private val C_LIKE_REGEX = Regex(
        """(//[^\n]*|/\*[\s\S]*?\*/)|""" +
            """(\"{3}[\s\S]*?\"{3}|'{3}[\s\S]*?'{3}|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|""" +
            """(@[A-Za-z_][A-Za-z0-9_]*)|""" +
            """(\b0x[0-9a-fA-F_]+\b|\b0b[01_]+\b|\b\d[\d_]*(?:\.[\d_]+)?(?:[eE][+-]?\d+)?[fFdDlLuU]?\b)|""" +
            """(\b[A-Z][A-Za-z0-9_]*\b)|""" +
            """(\b[a-z_][A-Za-z0-9_]*(?=\s*\())|""" +
            """(\b[A-Za-z_][A-Za-z0-9_]*\b)""",
    )

    private val HASH_LANG_REGEX = Regex(
        """(#[^\n]*)|""" +
            """(\"{3}[\s\S]*?\"{3}|'{3}[\s\S]*?'{3}|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|""" +
            """(\$\{[A-Za-z0-9_.:/?#%-]+\}|\$[A-Za-z_][A-Za-z0-9_]*|\$[0-9@*#?$!])|""" +
            """((?<=[\s(])--?[A-Za-z0-9][A-Za-z0-9_-]*)|""" +
            """(@[A-Za-z_][A-Za-z0-9_]*)|""" +
            """(\b0x[0-9a-fA-F_]+\b|\b\d[\d_]*(?:\.[\d_]+)?(?:[eE][+-]?\d+)?\b)|""" +
            """(\b[A-Z][A-Za-z0-9_]*\b)|""" +
            """(\b[a-z_][A-Za-z0-9_]*(?=\s*\())|""" +
            """(\b[A-Za-z_][A-Za-z0-9_]*\b)""",
    )

    private val SQL_LUA_REGEX = Regex(
        """(--[^\n]*|/\*[\s\S]*?\*/)|""" +
            """("(?:\\.|[^"\\\n])*"|'(?:''|\\.|[^'\\\n])*')|""" +
            """(\b\d+(?:\.\d+)?\b)|""" +
            """(\b[A-Za-z_][A-Za-z0-9_]*(?=\s*\())|""" +
            """(\b[A-Za-z_][A-Za-z0-9_]*\b)""",
    )

    private val JSON_REGEX = Regex(
        """(//[^\n]*|/\*[\s\S]*?\*/)|""" +
            """("(?:\\.|[^"\\\n])*")(\s*:)?|""" +
            """(\b-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)|""" +
            """(\b(?:true|false|null)\b)""",
    )

    private val CONFIG_KEY_LINE = Regex("""^(\s*(?:-\s+)?)([A-Za-z0-9_."'-]+)(\s*[:=])""")
    private val CONFIG_SECTION = Regex("""^\s*\[[^\]]+\]\s*$""")

    private val MARKUP_REGEX = Regex(
        """(<!--[\s\S]*?-->)|""" +
            """(</?[A-Za-z][A-Za-z0-9:._-]*)|""" +
            """(\s+[A-Za-z_:][A-Za-z0-9:._-]*(?=\s*=))|""" +
            """("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|""" +
            """(/?>)""",
    )

    private val CSS_REGEX = Regex(
        """(/\*[\s\S]*?\*/|//[^\n]*)|""" +
            """("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')|""" +
            """(@[a-zA-Z-]+)|""" +
            """(--[a-zA-Z0-9_-]+)|""" +
            """(#[0-9a-fA-F]{3,8}\b)|""" +
            """([a-zA-Z-]+(?=\s*:))|""" +
            """(\b\d+(?:\.\d+)?(?:px|em|rem|%|vh|vw|dvh|ms|s|deg|fr)?\b)""",
    )

    fun highlight(
        code: String,
        language: String,
        isDark: Boolean,
        plainColor: Color? = null,
    ): AnnotatedString {
        val base = if (isDark) DarkPalette else LightPalette
        val p = if (plainColor != null) base.copy(plain = plainColor) else base
        val lang = language.trim().lowercase()
        if (code.isEmpty()) return AnnotatedString("")
        return when {
            lang in DIFF_LANGS -> highlightDiff(code, p)
            lang in JSON_LANGS -> highlightJson(code, p)
            lang in MARKUP_LANGS -> highlightMarkup(code, p)
            lang in CSS_LANGS -> highlightCss(code, p)
            lang in CONFIG_LANGS -> highlightConfig(code, p)
            lang in SQL_LANGS || lang in LUA_LANGS -> highlightSqlLua(code, p)
            lang in HASH_COMMENT_LANGS -> highlightHashLang(code, p, isShell = lang in SHELL_LANGS)
            lang == "text" || lang == "txt" || lang == "plaintext" || lang.isEmpty() ->
                buildAnnotatedString {
                    append(code)
                    addStyle(SpanStyle(color = p.plain), 0, code.length)
                }
            else -> highlightCLike(code, p)
        }
    }

    private fun highlightCLike(code: String, p: Palette): AnnotatedString = buildAnnotatedString {
        append(code)
        addStyle(SpanStyle(color = p.plain), 0, code.length)
        for (m in C_LIKE_REGEX.findAll(code)) {
            val s = m.range.first
            val e = m.range.last + 1
            when {
                m.groups[1] != null -> addStyle(SpanStyle(color = p.comment, fontStyle = FontStyle.Italic), s, e)
                m.groups[2] != null -> addStyle(SpanStyle(color = p.string), s, e)
                m.groups[3] != null -> addStyle(SpanStyle(color = p.title), s, e)
                m.groups[4] != null -> addStyle(SpanStyle(color = p.number), s, e)
                m.groups[5] != null -> {
                    val w = m.value
                    when (w) {
                        in KEYWORDS -> addStyle(SpanStyle(color = p.keyword, fontWeight = FontWeight.Medium), s, e)
                        in LITERALS -> addStyle(SpanStyle(color = p.number), s, e)
                        in BUILTINS -> addStyle(SpanStyle(color = p.title), s, e)
                        else -> addStyle(SpanStyle(color = p.type), s, e)
                    }
                }
                m.groups[6] != null -> {
                    val w = m.value
                    if (w in KEYWORDS) addStyle(SpanStyle(color = p.keyword, fontWeight = FontWeight.Medium), s, e)
                    else addStyle(SpanStyle(color = p.title), s, e)
                }
                m.groups[7] != null -> {
                    val w = m.value
                    when (w) {
                        in KEYWORDS -> addStyle(SpanStyle(color = p.keyword, fontWeight = FontWeight.Medium), s, e)
                        in LITERALS -> addStyle(SpanStyle(color = p.number), s, e)
                        in BUILTINS -> addStyle(SpanStyle(color = p.title), s, e)
                    }
                }
            }
        }
    }

    private fun highlightHashLang(code: String, p: Palette, isShell: Boolean): AnnotatedString = buildAnnotatedString {
        append(code)
        addStyle(SpanStyle(color = p.plain), 0, code.length)
        for (m in HASH_LANG_REGEX.findAll(code)) {
            val s = m.range.first
            val e = m.range.last + 1
            when {
                m.groups[1] != null -> addStyle(SpanStyle(color = p.comment, fontStyle = FontStyle.Italic), s, e)
                m.groups[2] != null -> addStyle(SpanStyle(color = p.string), s, e)
                m.groups[3] != null -> addStyle(SpanStyle(color = p.attr), s, e)
                m.groups[4] != null && isShell -> addStyle(SpanStyle(color = p.attr), s, e)
                m.groups[5] != null -> addStyle(SpanStyle(color = p.title), s, e)
                m.groups[6] != null -> addStyle(SpanStyle(color = p.number), s, e)
                m.groups[7] != null -> {
                    val w = m.value
                    when (w) {
                        in KEYWORDS -> addStyle(SpanStyle(color = p.keyword, fontWeight = FontWeight.Medium), s, e)
                        in LITERALS -> addStyle(SpanStyle(color = p.number), s, e)
                        else -> if (!isShell) addStyle(SpanStyle(color = p.type), s, e)
                    }
                }
                m.groups[8] != null -> {
                    val w = m.value
                    if (w in KEYWORDS) addStyle(SpanStyle(color = p.keyword, fontWeight = FontWeight.Medium), s, e)
                    else addStyle(SpanStyle(color = p.title), s, e)
                }
                m.groups[9] != null -> {
                    val w = m.value
                    when (w) {
                        in KEYWORDS -> addStyle(SpanStyle(color = p.keyword, fontWeight = FontWeight.Medium), s, e)
                        in LITERALS -> addStyle(SpanStyle(color = p.number), s, e)
                        in BUILTINS -> addStyle(SpanStyle(color = p.title), s, e)
                    }
                }
            }
        }
    }

    private fun highlightSqlLua(code: String, p: Palette): AnnotatedString = buildAnnotatedString {
        append(code)
        addStyle(SpanStyle(color = p.plain), 0, code.length)
        for (m in SQL_LUA_REGEX.findAll(code)) {
            val s = m.range.first
            val e = m.range.last + 1
            when {
                m.groups[1] != null -> addStyle(SpanStyle(color = p.comment, fontStyle = FontStyle.Italic), s, e)
                m.groups[2] != null -> addStyle(SpanStyle(color = p.string), s, e)
                m.groups[3] != null -> addStyle(SpanStyle(color = p.number), s, e)
                m.groups[4] != null -> {
                    if (m.value in KEYWORDS) addStyle(SpanStyle(color = p.keyword, fontWeight = FontWeight.Medium), s, e)
                    else addStyle(SpanStyle(color = p.title), s, e)
                }
                m.groups[5] != null -> {
                    when (m.value) {
                        in KEYWORDS -> addStyle(SpanStyle(color = p.keyword, fontWeight = FontWeight.Medium), s, e)
                        in LITERALS -> addStyle(SpanStyle(color = p.number), s, e)
                    }
                }
            }
        }
    }

    private fun highlightJson(code: String, p: Palette): AnnotatedString = buildAnnotatedString {
        append(code)
        addStyle(SpanStyle(color = p.plain), 0, code.length)
        for (m in JSON_REGEX.findAll(code)) {
            val s = m.range.first
            val e = m.range.last + 1
            when {
                m.groups[1] != null -> addStyle(SpanStyle(color = p.comment, fontStyle = FontStyle.Italic), s, e)
                m.groups[2] != null -> {
                    val strRange = m.groups[2]!!.range
                    if (m.groups[3] != null) {
                        addStyle(SpanStyle(color = p.attr), strRange.first, strRange.last + 1)
                    } else {
                        addStyle(SpanStyle(color = p.string), strRange.first, strRange.last + 1)
                    }
                }
                m.groups[4] != null -> addStyle(SpanStyle(color = p.number), s, e)
                m.groups[5] != null -> addStyle(SpanStyle(color = p.keyword, fontWeight = FontWeight.Medium), s, e)
            }
        }
    }

    private fun highlightConfig(code: String, p: Palette): AnnotatedString = buildAnnotatedString {
        append(code)
        addStyle(SpanStyle(color = p.plain), 0, code.length)
        var offset = 0
        for (line in code.split('\n')) {
            val trimmed = line.trimStart()
            when {
                trimmed.startsWith("#") || trimmed.startsWith(";") -> {
                    addStyle(SpanStyle(color = p.comment, fontStyle = FontStyle.Italic), offset, offset + line.length)
                }
                CONFIG_SECTION.matches(line) -> {
                    addStyle(SpanStyle(color = p.title, fontWeight = FontWeight.SemiBold), offset, offset + line.length)
                }
                else -> {
                    val km = CONFIG_KEY_LINE.find(line)
                    val valueStart = if (km != null) {
                        val keyRange = km.groups[2]!!.range
                        addStyle(SpanStyle(color = p.attr), offset + keyRange.first, offset + keyRange.last + 1)
                        km.range.last + 1
                    } else {
                        0
                    }
                    if (valueStart < line.length) {
                        val rest = line.substring(valueStart)
                        for (m in HASH_LANG_REGEX.findAll(rest)) {
                            val s = offset + valueStart + m.range.first
                            val e = offset + valueStart + m.range.last + 1
                            when {
                                m.groups[1] != null -> addStyle(SpanStyle(color = p.comment, fontStyle = FontStyle.Italic), s, e)
                                m.groups[2] != null -> addStyle(SpanStyle(color = p.string), s, e)
                                m.groups[6] != null -> addStyle(SpanStyle(color = p.number), s, e)
                                m.groups[7] != null || m.groups[9] != null -> {
                                    if (m.value in LITERALS) addStyle(SpanStyle(color = p.keyword), s, e)
                                }
                            }
                        }
                    }
                }
            }
            offset += line.length + 1
        }
    }

    private fun highlightMarkup(code: String, p: Palette): AnnotatedString = buildAnnotatedString {
        append(code)
        addStyle(SpanStyle(color = p.plain), 0, code.length)
        for (m in MARKUP_REGEX.findAll(code)) {
            val s = m.range.first
            val e = m.range.last + 1
            when {
                m.groups[1] != null -> addStyle(SpanStyle(color = p.comment, fontStyle = FontStyle.Italic), s, e)
                m.groups[2] != null -> addStyle(SpanStyle(color = p.tag, fontWeight = FontWeight.Medium), s, e)
                m.groups[3] != null -> addStyle(SpanStyle(color = p.attr), s, e)
                m.groups[4] != null -> addStyle(SpanStyle(color = p.string), s, e)
                m.groups[5] != null -> addStyle(SpanStyle(color = p.tag), s, e)
            }
        }
    }

    private fun highlightCss(code: String, p: Palette): AnnotatedString = buildAnnotatedString {
        append(code)
        addStyle(SpanStyle(color = p.plain), 0, code.length)
        for (m in CSS_REGEX.findAll(code)) {
            val s = m.range.first
            val e = m.range.last + 1
            when {
                m.groups[1] != null -> addStyle(SpanStyle(color = p.comment, fontStyle = FontStyle.Italic), s, e)
                m.groups[2] != null -> addStyle(SpanStyle(color = p.string), s, e)
                m.groups[3] != null -> addStyle(SpanStyle(color = p.keyword, fontWeight = FontWeight.Medium), s, e)
                m.groups[4] != null -> addStyle(SpanStyle(color = p.title), s, e)
                m.groups[5] != null -> addStyle(SpanStyle(color = p.number), s, e)
                m.groups[6] != null -> addStyle(SpanStyle(color = p.attr), s, e)
                m.groups[7] != null -> addStyle(SpanStyle(color = p.number), s, e)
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
