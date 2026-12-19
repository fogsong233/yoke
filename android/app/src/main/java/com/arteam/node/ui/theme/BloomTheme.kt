package com.arteam.node.ui.theme

import android.app.Activity
import android.os.Build
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.dynamicDarkColorScheme
import androidx.compose.material3.dynamicLightColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.arteam.node.applySystemBarAppearance
import com.arteam.node.data.auth.AppearancePrefs
import com.arteam.node.data.auth.BloomTone
import com.arteam.node.data.auth.ThemeMode

@Immutable
internal data class SemanticColors(
    val success: Color,
    val successContainer: Color,
    val codeBackground: Color,
    val codeHeader: Color,
    val inlineCodeBackground: Color,
    val diffAddBg: Color,
    val diffAddText: Color,
    val diffRemoveBg: Color,
    val diffRemoveText: Color,
    val diffHunkBg: Color,
    val diffHunkText: Color,
    val noteAccent: Color,
    val noteBg: Color,
    val tipAccent: Color,
    val tipBg: Color,
    val importantAccent: Color,
    val importantBg: Color,
    val warningAccent: Color,
    val warningBg: Color,
    val cautionAccent: Color,
    val cautionBg: Color,
    val isDark: Boolean,
)

private val DarkSemantic = SemanticColors(
    success = Color(0xFF65CC9F),
    successContainer = Color(0xFF163B34),
    codeBackground = Color(0xFF14151D),
    codeHeader = Color(0xFF1E202B),
    inlineCodeBackground = Color(0xFF2B2D3A),
    diffAddBg = Color(0xFF132E24),
    diffAddText = Color(0xFF7CE6B5),
    diffRemoveBg = Color(0xFF3A1A1E),
    diffRemoveText = Color(0xFFFFA8AD),
    diffHunkBg = Color(0xFF1B2B44),
    diffHunkText = Color(0xFF9AC5FF),
    noteAccent = Color(0xFF8AB4F8),
    noteBg = Color(0xFF182438),
    tipAccent = Color(0xFF65CC9F),
    tipBg = Color(0xFF142A23),
    importantAccent = Color(0xFFC8B6FF),
    importantBg = Color(0xFF241E3A),
    warningAccent = Color(0xFFF5BD6F),
    warningBg = Color(0xFF2F2515),
    cautionAccent = Color(0xFFFF9A9E),
    cautionBg = Color(0xFF351B1E),
    isDark = true,
)

private val LightSemantic = SemanticColors(
    success = Color(0xFF006747),
    successContainer = Color(0xFFCFF3E3),
    codeBackground = Color(0xFFF3F4FA),
    codeHeader = Color(0xFFE7E9F4),
    inlineCodeBackground = Color(0xFFE6E8F3),
    diffAddBg = Color(0xFFE3F7EC),
    diffAddText = Color(0xFF0B5D38),
    diffRemoveBg = Color(0xFFFDE8E9),
    diffRemoveText = Color(0xFF9D2029),
    diffHunkBg = Color(0xFFE6EFFD),
    diffHunkText = Color(0xFF1D4F9B),
    noteAccent = Color(0xFF1A5FB4),
    noteBg = Color(0xFFEAF1FC),
    tipAccent = Color(0xFF006747),
    tipBg = Color(0xFFE6F5EE),
    importantAccent = Color(0xFF5D3FD3),
    importantBg = Color(0xFFF0ECFC),
    warningAccent = Color(0xFF8E5500),
    warningBg = Color(0xFFFDF2DF),
    cautionAccent = Color(0xFFB3261E),
    cautionBg = Color(0xFFFCE9E8),
    isDark = false,
)

internal val LocalSemanticColors = staticCompositionLocalOf { DarkSemantic }
internal val LocalReadingSizeSp = staticCompositionLocalOf { 15f }

// Exact Bloom Material 3 Expressive palettes derived from webview/src/themes/bloom/palettes.css
private fun bloomColorScheme(tone: BloomTone, dark: Boolean): ColorScheme = when (tone) {
    BloomTone.IRIS -> if (dark) darkColorScheme(
        primary = Color(0xFFC8C7FF),
        onPrimary = Color(0xFF1700A1),
        primaryContainer = Color(0xFF454581),
        onPrimaryContainer = Color(0xFFEFECFF),
        secondary = Color(0xFFBEBBD8),
        onSecondary = Color(0xFF282740),
        secondaryContainer = Color(0xFF383848),
        onSecondaryContainer = Color(0xFFDFDCFF),
        tertiary = Color(0xFF65CC9F),
        onTertiary = Color(0xFF003824),
        background = Color(0xFF181826),
        onBackground = Color(0xFFEFECFF),
        surface = Color(0xFF181826),
        onSurface = Color(0xFFEFECFF),
        surfaceVariant = Color(0xFF302F3A),
        onSurfaceVariant = Color(0xFFBCB9CB),
        surfaceContainerLowest = Color(0xFF12121D),
        surfaceContainerLow = Color(0xFF1E1E2C),
        surfaceContainer = Color(0xFF242329),
        surfaceContainerHigh = Color(0xFF302F3A),
        surfaceContainerHighest = Color(0xFF383848),
        outline = Color(0xFFA9A7B5),
        outlineVariant = Color(0xFF42414C),
        error = Color(0xFFFFA7A7),
        onError = Color(0xFF5B1014),
        errorContainer = Color(0xFF5C2428),
        onErrorContainer = Color(0xFFFFDAD8),
    ) else lightColorScheme(
        primary = Color(0xFF5050D9),
        onPrimary = Color(0xFFFFFFFF),
        primaryContainer = Color(0xFFDCE0FF),
        onPrimaryContainer = Color(0xFF28267A),
        secondary = Color(0xFF54566D),
        onSecondary = Color(0xFFFFFFFF),
        secondaryContainer = Color(0xFFE9EAFA),
        onSecondaryContainer = Color(0xFF1B1C30),
        tertiary = Color(0xFF006747),
        onTertiary = Color(0xFFFFFFFF),
        background = Color(0xFFF0F1FC),
        onBackground = Color(0xFF1B1C30),
        surface = Color(0xFFF0F1FC),
        onSurface = Color(0xFF1B1C30),
        surfaceVariant = Color(0xFFE9EAFA),
        onSurfaceVariant = Color(0xFF54566D),
        surfaceContainerLowest = Color(0xFFFFFFFF),
        surfaceContainerLow = Color(0xFFF5F5FD),
        surfaceContainer = Color(0xFFECEEF9),
        surfaceContainerHigh = Color(0xFFE5E7F5),
        surfaceContainerHighest = Color(0xFFDDE0F0),
        outline = Color(0xFF686B81),
        outlineVariant = Color(0xFFE2E3F0),
        error = Color(0xFFB54047),
        onError = Color(0xFFFFFFFF),
        errorContainer = Color(0xFFFFDAD9),
        onErrorContainer = Color(0xFF410006),
    )

    BloomTone.JADE -> if (dark) darkColorScheme(
        primary = Color(0xFF34E5C0),
        onPrimary = Color(0xFF00352B),
        primaryContainer = Color(0xFF005646),
        onPrimaryContainer = Color(0xFFA6FFE5),
        secondary = Color(0xFFADC0B8),
        onSecondary = Color(0xFF19352C),
        secondaryContainer = Color(0xFF293D37),
        onSecondaryContainer = Color(0xFFDCF3EA),
        tertiary = Color(0xFF65CC9F),
        onTertiary = Color(0xFF003824),
        background = Color(0xFF0B1D18),
        onBackground = Color(0xFFDCF3EA),
        surface = Color(0xFF0B1D18),
        onSurface = Color(0xFFDCF3EA),
        surfaceVariant = Color(0xFF26332F),
        onSurfaceVariant = Color(0xFFADC0B8),
        surfaceContainerLowest = Color(0xFF071410),
        surfaceContainerLow = Color(0xFF14221E),
        surfaceContainer = Color(0xFF1F2523),
        surfaceContainerHigh = Color(0xFF26332F),
        surfaceContainerHighest = Color(0xFF293D37),
        outline = Color(0xFF9EACA6),
        outlineVariant = Color(0xFF384540),
        error = Color(0xFFFFA7A7),
        onError = Color(0xFF5B1014),
        errorContainer = Color(0xFF5C2428),
        onErrorContainer = Color(0xFFFFDAD8),
    ) else lightColorScheme(
        primary = Color(0xFF00735F),
        onPrimary = Color(0xFFFFFFFF),
        primaryContainer = Color(0xFF96EDD4),
        onPrimaryContainer = Color(0xFF003A2F),
        secondary = Color(0xFF4F605A),
        onSecondary = Color(0xFFFFFFFF),
        secondaryContainer = Color(0xFFD9F0E7),
        onSecondaryContainer = Color(0xFF162924),
        tertiary = Color(0xFF006747),
        onTertiary = Color(0xFFFFFFFF),
        background = Color(0xFFE1F5ED),
        onBackground = Color(0xFF162924),
        surface = Color(0xFFE1F5ED),
        onSurface = Color(0xFF162924),
        surfaceVariant = Color(0xFFD9F0E7),
        onSurfaceVariant = Color(0xFF4F605A),
        surfaceContainerLowest = Color(0xFFF8FEFA),
        surfaceContainerLow = Color(0xFFE9F7F0),
        surfaceContainer = Color(0xFFDFF2E9),
        surfaceContainerHigh = Color(0xFFD5ECE2),
        surfaceContainerHighest = Color(0xFFCBE5DA),
        outline = Color(0xFF5E6B66),
        outlineVariant = Color(0xFFD2E0DA),
        error = Color(0xFFB54047),
        onError = Color(0xFFFFFFFF),
        errorContainer = Color(0xFFFFDAD9),
        onErrorContainer = Color(0xFF410006),
    )

    BloomTone.ROSE -> if (dark) darkColorScheme(
        primary = Color(0xFFFFB8D4),
        onPrimary = Color(0xFF5F003A),
        primaryContainer = Color(0xFF753654),
        onPrimaryContainer = Color(0xFFFFE8EF),
        secondary = Color(0xFFCFB5BD),
        onSecondary = Color(0xFF3A242C),
        secondaryContainer = Color(0xFF49333C),
        onSecondaryContainer = Color(0xFFFFD4E3),
        tertiary = Color(0xFF65CC9F),
        onTertiary = Color(0xFF003824),
        background = Color(0xFF25151C),
        onBackground = Color(0xFFFFE8EF),
        surface = Color(0xFF25151C),
        onSurface = Color(0xFFFFE8EF),
        surfaceVariant = Color(0xFF3B2C32),
        onSurfaceVariant = Color(0xFFCFB5BD),
        surfaceContainerLowest = Color(0xFF1B0F14),
        surfaceContainerLow = Color(0xFF2A1B22),
        surfaceContainer = Color(0xFF2A2124),
        surfaceContainerHigh = Color(0xFF3B2C32),
        surfaceContainerHighest = Color(0xFF49333C),
        outline = Color(0xFFB9A3AA),
        outlineVariant = Color(0xFF4E3E44),
        error = Color(0xFFFFA7A7),
        onError = Color(0xFF5B1014),
        errorContainer = Color(0xFF5C2428),
        onErrorContainer = Color(0xFFFFDAD8),
    ) else lightColorScheme(
        primary = Color(0xFFB62C78),
        onPrimary = Color(0xFFFFFFFF),
        primaryContainer = Color(0xFFFFD1E1),
        onPrimaryContainer = Color(0xFF5F133D),
        secondary = Color(0xFF6B565E),
        onSecondary = Color(0xFFFFFFFF),
        secondaryContainer = Color(0xFFFFE4EC),
        onSecondaryContainer = Color(0xFF342028),
        tertiary = Color(0xFF006747),
        onTertiary = Color(0xFFFFFFFF),
        background = Color(0xFFFFECF1),
        onBackground = Color(0xFF342028),
        surface = Color(0xFFFFECF1),
        onSurface = Color(0xFF342028),
        surfaceVariant = Color(0xFFFFE4EC),
        onSurfaceVariant = Color(0xFF6B565E),
        surfaceContainerLowest = Color(0xFFFFFBFF),
        surfaceContainerLow = Color(0xFFFFF0F3),
        surfaceContainer = Color(0xFFFAE6EC),
        surfaceContainerHigh = Color(0xFFF4DCE4),
        surfaceContainerHighest = Color(0xFFEDD2DC),
        outline = Color(0xFF76636A),
        outlineVariant = Color(0xFFEFD7DE),
        error = Color(0xFFB54047),
        onError = Color(0xFFFFFFFF),
        errorContainer = Color(0xFFFFDAD9),
        onErrorContainer = Color(0xFF410006),
    )

    BloomTone.AMBER -> if (dark) darkColorScheme(
        primary = Color(0xFFFFBF8F),
        onPrimary = Color(0xFF4B2400),
        primaryContainer = Color(0xFF743D09),
        onPrimaryContainer = Color(0xFFFFEADD),
        secondary = Color(0xFFD2B6A4),
        onSecondary = Color(0xFF3A2618),
        secondaryContainer = Color(0xFF4A3525),
        onSecondaryContainer = Color(0xFFFFD8BE),
        tertiary = Color(0xFF65CC9F),
        onTertiary = Color(0xFF003824),
        background = Color(0xFF26160A),
        onBackground = Color(0xFFFFEADD),
        surface = Color(0xFF26160A),
        onSurface = Color(0xFFFFEADD),
        surfaceVariant = Color(0xFF3C2D23),
        onSurfaceVariant = Color(0xFFD2B6A4),
        surfaceContainerLowest = Color(0xFF1C1007),
        surfaceContainerLow = Color(0xFF291C13),
        surfaceContainer = Color(0xFF2A221C),
        surfaceContainerHigh = Color(0xFF3C2D23),
        surfaceContainerHighest = Color(0xFF4A3525),
        outline = Color(0xFFBBA496),
        outlineVariant = Color(0xFF4F3F34),
        error = Color(0xFFFFA7A7),
        onError = Color(0xFF5B1014),
        errorContainer = Color(0xFF5C2428),
        onErrorContainer = Color(0xFFFFDAD8),
    ) else lightColorScheme(
        primary = Color(0xFF9D5100),
        onPrimary = Color(0xFFFFFFFF),
        primaryContainer = Color(0xFFFFD5B8),
        onPrimaryContainer = Color(0xFF522700),
        secondary = Color(0xFF6D5849),
        onSecondary = Color(0xFFFFFFFF),
        secondaryContainer = Color(0xFFFFE6D7),
        onSecondaryContainer = Color(0xFF342213),
        tertiary = Color(0xFF006747),
        onTertiary = Color(0xFFFFFFFF),
        background = Color(0xFFFFEDE3),
        onBackground = Color(0xFF342213),
        surface = Color(0xFFFFEDE3),
        onSurface = Color(0xFF342213),
        surfaceVariant = Color(0xFFFFE6D7),
        onSurfaceVariant = Color(0xFF6D5849),
        surfaceContainerLowest = Color(0xFFFFFBFF),
        surfaceContainerLow = Color(0xFFFFF1E9),
        surfaceContainer = Color(0xFFFAE8DD),
        surfaceContainerHigh = Color(0xFFF3DDD0),
        surfaceContainerHighest = Color(0xFFECD2C3),
        outline = Color(0xFF776458),
        outlineVariant = Color(0xFFF1D8C9),
        error = Color(0xFFB54047),
        onError = Color(0xFFFFFFFF),
        errorContainer = Color(0xFFFFDAD9),
        onErrorContainer = Color(0xFF410006),
    )
}

// Expressive Material 3 shape scale with generous modern corners
internal val ExpressiveShapes = Shapes(
    extraSmall = RoundedCornerShape(8.dp),
    small = RoundedCornerShape(12.dp),
    medium = RoundedCornerShape(16.dp),
    large = RoundedCornerShape(24.dp),
    extraLarge = RoundedCornerShape(28.dp),
)

private fun expressiveTypography(readingSizeSp: Float): Typography {
    val scale = (readingSizeSp / 15f).coerceIn(0.85f, 1.25f)
    return Typography(
        displaySmall = TextStyle(fontFamily = FontFamily.SansSerif, fontWeight = FontWeight.Normal, fontSize = (36 * scale).sp, lineHeight = (44 * scale).sp),
        headlineLarge = TextStyle(fontFamily = FontFamily.SansSerif, fontWeight = FontWeight.Medium, fontSize = (30 * scale).sp, lineHeight = (38 * scale).sp),
        headlineMedium = TextStyle(fontFamily = FontFamily.SansSerif, fontWeight = FontWeight.Medium, fontSize = (24 * scale).sp, lineHeight = (32 * scale).sp),
        headlineSmall = TextStyle(fontFamily = FontFamily.SansSerif, fontWeight = FontWeight.SemiBold, fontSize = (21 * scale).sp, lineHeight = (28 * scale).sp),
        titleLarge = TextStyle(fontFamily = FontFamily.SansSerif, fontWeight = FontWeight.Medium, fontSize = (20 * scale).sp, lineHeight = (26 * scale).sp),
        titleMedium = TextStyle(fontFamily = FontFamily.SansSerif, fontWeight = FontWeight.SemiBold, fontSize = (16 * scale).sp, lineHeight = (22 * scale).sp),
        titleSmall = TextStyle(fontFamily = FontFamily.SansSerif, fontWeight = FontWeight.Medium, fontSize = (14 * scale).sp, lineHeight = (20 * scale).sp),
        bodyLarge = TextStyle(fontFamily = FontFamily.SansSerif, fontWeight = FontWeight.Normal, fontSize = readingSizeSp.sp, lineHeight = (readingSizeSp * 1.48f).sp),
        bodyMedium = TextStyle(fontFamily = FontFamily.SansSerif, fontWeight = FontWeight.Normal, fontSize = (readingSizeSp * 0.92f).sp, lineHeight = (readingSizeSp * 1.38f).sp),
        bodySmall = TextStyle(fontFamily = FontFamily.SansSerif, fontWeight = FontWeight.Normal, fontSize = (readingSizeSp * 0.82f).sp, lineHeight = (readingSizeSp * 1.25f).sp),
        labelLarge = TextStyle(fontFamily = FontFamily.SansSerif, fontWeight = FontWeight.Medium, fontSize = 14.sp, lineHeight = 20.sp),
        labelMedium = TextStyle(fontFamily = FontFamily.SansSerif, fontWeight = FontWeight.Medium, fontSize = 12.sp, lineHeight = 16.sp),
        labelSmall = TextStyle(fontFamily = FontFamily.SansSerif, fontWeight = FontWeight.Medium, fontSize = 11.sp, lineHeight = 14.sp),
    )
}

@Composable
internal fun BloomExpressiveTheme(
    prefs: AppearancePrefs = AppearancePrefs(),
    syncSystemBars: Boolean = true,
    content: @Composable () -> Unit,
) {
    val systemDark = isSystemInDarkTheme()
    val darkTheme = when (prefs.themeMode) {
        ThemeMode.SYSTEM -> systemDark
        ThemeMode.LIGHT -> false
        ThemeMode.DARK -> true
    }
    val context = LocalContext.current
    val targetScheme = when {
        prefs.dynamicColor && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S -> {
            if (darkTheme) dynamicDarkColorScheme(context) else dynamicLightColorScheme(context)
        }
        else -> bloomColorScheme(prefs.tone, darkTheme)
    }
    val colorScheme = animateColorScheme(targetScheme)
    val semantic = if (darkTheme) DarkSemantic else LightSemantic

    val view = LocalView.current
    if (syncSystemBars && !view.isInEditMode) {
        SideEffect {
            (view.context as? Activity)?.let { activity ->
                applySystemBarAppearance(activity, isLight = !darkTheme)
            }
        }
    }

    CompositionLocalProvider(
        LocalSemanticColors provides semantic,
        LocalReadingSizeSp provides prefs.readingSizeSp,
    ) {
        MaterialTheme(
            colorScheme = colorScheme,
            shapes = ExpressiveShapes,
            typography = expressiveTypography(prefs.readingSizeSp),
            content = content,
        )
    }
}

@Composable
private fun animateColorScheme(target: ColorScheme): ColorScheme {
    val spec = tween<Color>(durationMillis = 320)
    return target.copy(
        primary = animateColorAsState(target.primary, spec, label = "primary").value,
        onPrimary = animateColorAsState(target.onPrimary, spec, label = "onPrimary").value,
        primaryContainer = animateColorAsState(target.primaryContainer, spec, label = "primaryContainer").value,
        onPrimaryContainer = animateColorAsState(target.onPrimaryContainer, spec, label = "onPrimaryContainer").value,
        secondary = animateColorAsState(target.secondary, spec, label = "secondary").value,
        secondaryContainer = animateColorAsState(target.secondaryContainer, spec, label = "secondaryContainer").value,
        onSecondaryContainer = animateColorAsState(target.onSecondaryContainer, spec, label = "onSecondaryContainer").value,
        background = animateColorAsState(target.background, spec, label = "background").value,
        onBackground = animateColorAsState(target.onBackground, spec, label = "onBackground").value,
        surface = animateColorAsState(target.surface, spec, label = "surface").value,
        onSurface = animateColorAsState(target.onSurface, spec, label = "onSurface").value,
        surfaceVariant = animateColorAsState(target.surfaceVariant, spec, label = "surfaceVariant").value,
        onSurfaceVariant = animateColorAsState(target.onSurfaceVariant, spec, label = "onSurfaceVariant").value,
        surfaceContainerLowest = animateColorAsState(target.surfaceContainerLowest, spec, label = "surfaceContainerLowest").value,
        surfaceContainerLow = animateColorAsState(target.surfaceContainerLow, spec, label = "surfaceContainerLow").value,
        surfaceContainer = animateColorAsState(target.surfaceContainer, spec, label = "surfaceContainer").value,
        surfaceContainerHigh = animateColorAsState(target.surfaceContainerHigh, spec, label = "surfaceContainerHigh").value,
        surfaceContainerHighest = animateColorAsState(target.surfaceContainerHighest, spec, label = "surfaceContainerHighest").value,
    )
}
