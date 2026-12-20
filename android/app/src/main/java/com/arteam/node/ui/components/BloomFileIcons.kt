package com.arteam.node.ui.components

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.arteam.node.ui.theme.LocalBloomColors

internal data class FileIconStyle(
    val badge: String,
    val primary: Color,
    val secondary: Color = primary.copy(alpha = 0.22f),
    val textColor: Color = Color.White,
)

internal object BloomFileIconPalette {
    fun folderColor(name: String): Pair<Color, Color> {
        val base = name.trimEnd('/').substringAfterLast('/').lowercase()
        return when (base) {
            "src", "source", "lib" -> Color(0xFF4CAF50) to Color(0xFF81C784)
            "test", "tests", "__tests__", "spec" -> Color(0xFF26A69A) to Color(0xFF80CBC4)
            "android", "app" -> Color(0xFF3DDC84) to Color(0xFF86EFAC)
            "webview", "ui", "components", "screens", "themes", "views" -> Color(0xFF7C4DFF) to Color(0xFFB388FF)
            "service", "server", "api", "logic", "core" -> Color(0xFF42A5F5) to Color(0xFF90CAF9)
            "config", "settings", ".github", ".vscode", ".agents" -> Color(0xFF78909C) to Color(0xFFB0BEC5)
            "scripts", "tools", "bin" -> Color(0xFFFF7043) to Color(0xFFFFAB91)
            "docs", "notes" -> Color(0xFF29B6F6) to Color(0xFF81D4FA)
            "assets", "images", "public", "res", "fonts" -> Color(0xFFEC407A) to Color(0xFFF48FB1)
            "data", "model", "models", "state", "store" -> Color(0xFFAB47BC) to Color(0xFFCE93D8)
            else -> Color(0xFFE5A93B) to Color(0xFFF5C96B)
        }
    }

    fun fileStyle(name: String): FileIconStyle {
        val base = name.trimEnd('/').substringAfterLast('/').lowercase()
        val ext = base.substringAfterLast('.', "")
        return when {
            base == "dockerfile" || base.startsWith("docker-compose") -> FileIconStyle("DK", Color(0xFF2496ED))
            base == "package.json" || base == "package-lock.json" -> FileIconStyle("NPM", Color(0xFFCB3837))
            base == "tsconfig.json" || ext in setOf("ts", "mts", "cts") -> FileIconStyle("TS", Color(0xFF3178C6))
            ext == "tsx" -> FileIconStyle("TSX", Color(0xFF00ACC1))
            ext in setOf("js", "mjs", "cjs") -> FileIconStyle("JS", Color(0xFFE5B82E), textColor = Color(0xFF1F1B00))
            ext == "jsx" -> FileIconStyle("JSX", Color(0xFF0288D1))
            ext in setOf("kt", "kts") -> FileIconStyle("KT", Color(0xFF7F52FF))
            ext == "java" -> FileIconStyle("JV", Color(0xFFE76F00))
            ext == "py" -> FileIconStyle("PY", Color(0xFF3776AB))
            ext == "rs" -> FileIconStyle("RS", Color(0xFFD86B38))
            ext == "go" -> FileIconStyle("GO", Color(0xFF00ADD8))
            ext in setOf("c", "h") -> FileIconStyle("C", Color(0xFF5C6BC0))
            ext in setOf("cpp", "cc", "cxx", "hpp", "hh") -> FileIconStyle("C+", Color(0xFF3F51B5))
            ext == "cs" -> FileIconStyle("C#", Color(0xFF68217A))
            ext in setOf("json", "jsonl") -> FileIconStyle("{}", Color(0xFFF59E0B), textColor = Color(0xFF261700))
            ext in setOf("yaml", "yml", "toml", "ini", "cfg", "conf", "properties") -> FileIconStyle("CF", Color(0xFFEC4899))
            ext in setOf("md", "mdx") -> FileIconStyle("MD", Color(0xFF42A5F5))
            ext in setOf("html", "htm") -> FileIconStyle("<>", Color(0xFFE34F26))
            ext in setOf("xml", "svg") -> FileIconStyle("XM", Color(0xFFF97316))
            ext in setOf("css", "scss", "less") -> FileIconStyle("#", Color(0xFF264DE4))
            ext in setOf("sh", "bash", "zsh", "ps1", "bat", "cmd") -> FileIconStyle(">_", Color(0xFF43A047))
            ext == "sql" || ext == "db" || ext == "sqlite" -> FileIconStyle("DB", Color(0xFFE65100))
            ext == "gradle" -> FileIconStyle("GR", Color(0xFF028090))
            ext == "pdf" -> FileIconStyle("PDF", Color(0xFFD32F2F))
            ext in setOf("png", "jpg", "jpeg", "webp", "gif", "bmp", "ico") -> FileIconStyle("IMG", Color(0xFF10B981))
            ext in setOf("zip", "tar", "gz", "7z", "apk", "jar", "aar") -> FileIconStyle("PKG", Color(0xFFD97706))
            ext == "lock" || base == ".gitignore" || base == ".env" -> FileIconStyle("•", Color(0xFF64748B))
            else -> FileIconStyle("", Color(0xFF7C869E))
        }
    }
}

/**
 * Crisp multi-color VS Code style File & Folder icon (`24dp` default in Bloom `panels.css`).
 */
@Composable
internal fun BloomFileIcon(
    name: String,
    isDir: Boolean,
    isOpen: Boolean = false,
    modifier: Modifier = Modifier,
    size: Dp = 24.dp,
) {
    val bloom = LocalBloomColors.current
    if (isDir) {
        val (back, front) = remember(name) { BloomFileIconPalette.folderColor(name) }
        Canvas(modifier = modifier.size(size)) {
            val s = this.size.minDimension / 24f
            // Back tab
            val tab = Path().apply {
                moveTo(2f * s, 6.5f * s)
                cubicTo(2f * s, 4.6f * s, 3.4f * s, 3.5f * s, 5.2f * s, 3.5f * s)
                lineTo(9.0f * s, 3.5f * s)
                lineTo(11.2f * s, 6.0f * s)
                lineTo(19.0f * s, 6.0f * s)
                cubicTo(20.7f * s, 6.0f * s, 22f * s, 7.2f * s, 22f * s, 8.9f * s)
                lineTo(22f * s, 18.2f * s)
                cubicTo(22f * s, 19.8f * s, 20.7f * s, 21f * s, 19.0f * s, 21f * s)
                lineTo(5.0f * s, 21f * s)
                cubicTo(3.3f * s, 21f * s, 2f * s, 19.8f * s, 2f * s, 18.2f * s)
                close()
            }
            drawPath(tab, color = back)
            // Front flap (tilts slightly open when expanded)
            if (isOpen) {
                val openFlap = Path().apply {
                    moveTo(3.2f * s, 10.2f * s)
                    lineTo(22.4f * s, 10.2f * s)
                    lineTo(20.6f * s, 19.6f * s)
                    cubicTo(20.4f * s, 20.5f * s, 19.6f * s, 21f * s, 18.6f * s, 21f * s)
                    lineTo(4.2f * s, 21f * s)
                    cubicTo(2.9f * s, 21f * s, 2.0f * s, 20.0f * s, 2.2f * s, 18.8f * s)
                    close()
                }
                drawPath(openFlap, color = front)
            } else {
                drawRoundRect(
                    color = front,
                    topLeft = Offset(2f * s, 8.2f * s),
                    size = Size(20f * s, 12.8f * s),
                    cornerRadius = CornerRadius(3.2f * s, 3.2f * s),
                )
            }
        }
        return
    }

    val style = remember(name) { BloomFileIconPalette.fileStyle(name) }
    val paperBg = if (bloom.isDark) Color(0xFF353746) else Color(0xFFEBEDF7)
    val foldColor = if (bloom.isDark) Color(0xFF4B4E62) else Color(0xFFD5D8EB)

    Box(modifier = modifier.size(size), contentAlignment = Alignment.Center) {
        Canvas(modifier = Modifier.size(size)) {
            val s = this.size.minDimension / 24f
            // Crisp document page with dog-ear fold
            val page = Path().apply {
                moveTo(6.5f * s, 2.5f * s)
                lineTo(14.5f * s, 2.5f * s)
                lineTo(19.8f * s, 7.8f * s)
                lineTo(19.8f * s, 19.5f * s)
                cubicTo(19.8f * s, 20.8f * s, 18.8f * s, 21.8f * s, 17.5f * s, 21.8f * s)
                lineTo(6.5f * s, 21.8f * s)
                cubicTo(5.2f * s, 21.8f * s, 4.2f * s, 20.8f * s, 4.2f * s, 19.5f * s)
                lineTo(4.2f * s, 4.8f * s)
                cubicTo(4.2f * s, 3.5f * s, 5.2f * s, 2.5f * s, 6.5f * s, 2.5f * s)
                close()
            }
            drawPath(page, color = paperBg)
            val ear = Path().apply {
                moveTo(14.5f * s, 2.5f * s)
                lineTo(19.8f * s, 7.8f * s)
                lineTo(15.5f * s, 7.8f * s)
                cubicTo(14.9f * s, 7.8f * s, 14.5f * s, 7.4f * s, 14.5f * s, 6.8f * s)
                close()
            }
            drawPath(ear, color = foldColor)
            // Colored language badge pill across lower half
            if (style.badge.isNotEmpty()) {
                drawRoundRect(
                    color = style.primary,
                    topLeft = Offset(2.2f * s, 11.2f * s),
                    size = Size(19.6f * s, 9.2f * s),
                    cornerRadius = CornerRadius(3.0f * s, 3.0f * s),
                )
            } else {
                // Plain text lines
                drawRoundRect(style.primary.copy(alpha = 0.5f), Offset(7.2f * s, 11.2f * s), Size(9.4f * s, 1.8f * s), CornerRadius(1f * s))
                drawRoundRect(style.primary.copy(alpha = 0.38f), Offset(7.2f * s, 14.8f * s), Size(7.2f * s, 1.8f * s), CornerRadius(1f * s))
            }
        }
        if (style.badge.isNotEmpty()) {
            Text(
                text = style.badge,
                fontSize = if (style.badge.length >= 3) 6.5.sp else 7.5.sp,
                fontFamily = FontFamily.Monospace,
                fontWeight = FontWeight.ExtraBold,
                color = style.textColor,
                maxLines = 1,
                modifier = Modifier.align(Alignment.BottomCenter),
                lineHeight = 11.sp,
            )
        }
    }
}
