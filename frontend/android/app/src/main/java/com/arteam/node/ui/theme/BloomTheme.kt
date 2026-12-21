package com.arteam.node.ui.theme

import android.app.Activity
import android.os.Build
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.interaction.InteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.isSystemInDarkTheme
import com.arteam.node.ui.theme.BloomShape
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
import androidx.compose.runtime.getValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.arteam.node.ui.applySystemBarAppearance
import com.arteam.node.data.auth.AppearancePrefs
import com.arteam.node.data.auth.BloomTone
import com.arteam.node.data.auth.ThemeMode

// Exact Bloom motion curves from frontend/webview/src/themes/bloom/styles.css & drawer.css
internal val BloomUnrollEase = CubicBezierEasing(.22f, .72f, .18f, 1f)
internal val BloomEase = CubicBezierEasing(0.19f, 0.86f, 0.24f, 1.18f)
internal val BloomDrawerEase = CubicBezierEasing(0.23f, 0.58f, 0.24f, 1.065f)
internal val BloomSnappyEase = CubicBezierEasing(0.2f, 0.8f, 0.2f, 1f)

/**
 * Exact 16-token Bloom semantic palette from frontend/webview/src/themes/bloom/palettes.css.
 */
@Immutable
internal data class BloomColors(
    val bg: Color,
    val pane: Color,
    val soft: Color,
    val pale: Color,
    val rule: Color,
    val ink: Color,
    val dim: Color,
    val mute: Color,
    val accent: Color,
    val strong: Color,
    val on: Color,
    val sel: Color,
    val selink: Color,
    val spark: Color,
    val ok: Color,
    val error: Color,
    val warning: Color,
    val isDark: Boolean,
) {
    /** Emulates CSS `color-mix(in srgb, fg pct%, bg)`. */
    fun mix(fg: Color, bgColor: Color, fgFraction: Float): Color =
        lerp(bgColor, fg, fgFraction.coerceIn(0f, 1f))
}

internal fun bloomPalette(tone: BloomTone, dark: Boolean): BloomColors = when (tone) {
    BloomTone.IRIS -> if (dark) BloomColors(
        bg = Color(0xFF181826),
        pane = Color(0xFF242329),
        soft = Color(0xFF302F3A),
        pale = Color(0xFF383848),
        rule = Color(0xFF42414C),
        ink = Color(0xFFEFECFF),
        dim = Color(0xFFBCB9CB),
        mute = Color(0xFFA9A7B5),
        accent = Color(0xFFC8C7FF),
        strong = Color(0xFFDFDCFF),
        on = Color(0xFF1700A1),
        sel = Color(0xFF454581),
        selink = Color(0xFFEFECFF),
        spark = Color(0xFF7771EA),
        ok = Color(0xFF65CC9F),
        error = Color(0xFFFFA7A7),
        warning = Color(0xFFFFC890),
        isDark = true,
    ) else BloomColors(
        bg = Color(0xFFF0F1FC),
        pane = Color(0xFFFFFFFF),
        soft = Color(0xFFF5F5FD),
        pale = Color(0xFFE9EAFA),
        rule = Color(0xFFE2E3F0),
        ink = Color(0xFF1B1C30),
        dim = Color(0xFF54566D),
        mute = Color(0xFF686B81),
        accent = Color(0xFF5050D9),
        strong = Color(0xFF3939AC),
        on = Color(0xFFFFFFFF),
        sel = Color(0xFFDCE0FF),
        selink = Color(0xFF28267A),
        spark = Color(0xFFA9A4FF),
        ok = Color(0xFF006747),
        error = Color(0xFFB54047),
        warning = Color(0xFF915100),
        isDark = false,
    )

    BloomTone.JADE -> if (dark) BloomColors(
        bg = Color(0xFF0B1D18),
        pane = Color(0xFF1F2523),
        soft = Color(0xFF26332F),
        pale = Color(0xFF293D37),
        rule = Color(0xFF384540),
        ink = Color(0xFFDCF3EA),
        dim = Color(0xFFADC0B8),
        mute = Color(0xFF9EACA6),
        accent = Color(0xFF34E5C0),
        strong = Color(0xFF52F9D3),
        on = Color(0xFF00352B),
        sel = Color(0xFF005646),
        selink = Color(0xFFA6FFE5),
        spark = Color(0xFF4CC4A7),
        ok = Color(0xFF65CC9F),
        error = Color(0xFFFFA7A7),
        warning = Color(0xFFFFC890),
        isDark = true,
    ) else BloomColors(
        bg = Color(0xFFE1F5ED),
        pane = Color(0xFFF8FEFA),
        soft = Color(0xFFE9F7F0),
        pale = Color(0xFFD9F0E7),
        rule = Color(0xFFD2E0DA),
        ink = Color(0xFF162924),
        dim = Color(0xFF4F605A),
        mute = Color(0xFF5E6B66),
        accent = Color(0xFF00735F),
        strong = Color(0xFF005948),
        on = Color(0xFFFFFFFF),
        sel = Color(0xFF96EDD4),
        selink = Color(0xFF003A2F),
        spark = Color(0xFF4CC4A7),
        ok = Color(0xFF006747),
        error = Color(0xFFB54047),
        warning = Color(0xFF915100),
        isDark = false,
    )

    BloomTone.ROSE -> if (dark) BloomColors(
        bg = Color(0xFF25151C),
        pane = Color(0xFF2A2124),
        soft = Color(0xFF3B2C32),
        pale = Color(0xFF49333C),
        rule = Color(0xFF4E3E44),
        ink = Color(0xFFFFE8EF),
        dim = Color(0xFFCFB5BD),
        mute = Color(0xFFB9A3AA),
        accent = Color(0xFFFFB8D4),
        strong = Color(0xFFFFD4E3),
        on = Color(0xFF5F003A),
        sel = Color(0xFF753654),
        selink = Color(0xFFFFE8EF),
        spark = Color(0xFFF492BD),
        ok = Color(0xFF65CC9F),
        error = Color(0xFFFFA7A7),
        warning = Color(0xFFFFC890),
        isDark = true,
    ) else BloomColors(
        bg = Color(0xFFFFECF1),
        pane = Color(0xFFFFFBFF),
        soft = Color(0xFFFFF0F3),
        pale = Color(0xFFFFE4EC),
        rule = Color(0xFFEFD7DE),
        ink = Color(0xFF342028),
        dim = Color(0xFF6B565E),
        mute = Color(0xFF76636A),
        accent = Color(0xFFB62C78),
        strong = Color(0xFF96095F),
        on = Color(0xFFFFFFFF),
        sel = Color(0xFFFFD1E1),
        selink = Color(0xFF5F133D),
        spark = Color(0xFFF492BD),
        ok = Color(0xFF006747),
        error = Color(0xFFB54047),
        warning = Color(0xFF915100),
        isDark = false,
    )

    BloomTone.AMBER -> if (dark) BloomColors(
        bg = Color(0xFF26160A),
        pane = Color(0xFF2A221C),
        soft = Color(0xFF3C2D23),
        pale = Color(0xFF4A3525),
        rule = Color(0xFF4F3F34),
        ink = Color(0xFFFFEADD),
        dim = Color(0xFFD2B6A4),
        mute = Color(0xFFBBA496),
        accent = Color(0xFFFFBF8F),
        strong = Color(0xFFFFD8BE),
        on = Color(0xFF4B2400),
        sel = Color(0xFF743D09),
        selink = Color(0xFFFFEADD),
        spark = Color(0xFFF59B53),
        ok = Color(0xFF65CC9F),
        error = Color(0xFFFFA7A7),
        warning = Color(0xFFFFC890),
        isDark = true,
    ) else BloomColors(
        bg = Color(0xFFFFEDE3),
        pane = Color(0xFFFFFBFF),
        soft = Color(0xFFFFF1E9),
        pale = Color(0xFFFFE6D7),
        rule = Color(0xFFF1D8C9),
        ink = Color(0xFF342213),
        dim = Color(0xFF6D5849),
        mute = Color(0xFF776458),
        accent = Color(0xFF9D5100),
        strong = Color(0xFF7A3E00),
        on = Color(0xFFFFFFFF),
        sel = Color(0xFFFFD5B8),
        selink = Color(0xFF522700),
        spark = Color(0xFFF59B53),
        ok = Color(0xFF006747),
        error = Color(0xFFB54047),
        warning = Color(0xFF915100),
        isDark = false,
    )

    BloomTone.MONO -> if (dark) BloomColors(
        bg = Color.Black,
        pane = Color(0xFF101010),
        soft = Color(0xFF191919),
        pale = Color(0xFF292929),
        rule = Color(0xFF484848),
        ink = Color.White,
        dim = Color(0xFFC4C4C4),
        mute = Color(0xFFA0A0A0),
        accent = Color.White,
        strong = Color.White,
        on = Color.Black,
        sel = Color(0xFF333333),
        selink = Color.White,
        spark = Color(0xFFB8B8B8),
        ok = Color(0xFF65CC9F),
        error = Color(0xFFFFA7A7),
        warning = Color(0xFFFFC890),
        isDark = true,
    ) else BloomColors(
        bg = Color(0xFFF3F3F3),
        pane = Color.White,
        soft = Color(0xFFF7F7F7),
        pale = Color(0xFFE8E8E8),
        rule = Color(0xFFC8C8C8),
        ink = Color.Black,
        dim = Color(0xFF444444),
        mute = Color(0xFF595959),
        accent = Color.Black,
        strong = Color.Black,
        on = Color.White,
        sel = Color(0xFFDEDEDE),
        selink = Color.Black,
        spark = Color(0xFF696969),
        ok = Color(0xFF006747),
        error = Color(0xFFB54047),
        warning = Color(0xFF915100),
        isDark = false,
    )
}

private fun dynamicBloomPalette(scheme: ColorScheme, dark: Boolean): BloomColors = BloomColors(
    bg = scheme.surfaceContainerLow,
    pane = if (dark) scheme.surfaceContainer else scheme.surfaceContainerLowest,
    soft = scheme.surfaceContainerHigh,
    pale = scheme.surfaceContainerHighest,
    rule = scheme.outlineVariant,
    ink = scheme.onSurface,
    dim = scheme.onSurfaceVariant,
    mute = scheme.outline,
    accent = scheme.primary,
    strong = if (dark) scheme.primary else lerp(scheme.primary, Color.Black, 0.2f),
    on = scheme.onPrimary,
    sel = scheme.primaryContainer,
    selink = scheme.onPrimaryContainer,
    spark = scheme.tertiary,
    ok = if (dark) Color(0xFF65CC9F) else Color(0xFF006747),
    error = scheme.error,
    warning = if (dark) Color(0xFFFFC890) else Color(0xFF915100),
    isDark = dark,
)

internal val LocalBloomColors = staticCompositionLocalOf { bloomPalette(BloomTone.IRIS, dark = true) }

/**
 * Bloom spliced-card shape helper: first item gets rounded top, middle gets small inner radii,
 * last item gets rounded bottom, single item gets full outer radius.
 */
internal fun bloomSplicedShape(
    index: Int,
    count: Int,
    outer: Dp = 22.dp,
    inner: Dp = 5.dp,
): androidx.compose.foundation.shape.CornerBasedShape {
    if (count <= 1) return BloomShape(outer)
    return when {
        index <= 0 -> BloomShape(topStart = outer, topEnd = outer, bottomStart = inner, bottomEnd = inner)
        index >= count - 1 -> BloomShape(topStart = inner, topEnd = inner, bottomStart = outer, bottomEnd = outer)
        else -> BloomShape(inner)
    }
}

/** Bloom tactile press spring (85ms press down to `pressedScale`, 320ms overshoot release). */
internal fun Modifier.bloomPressScale(
    interactionSource: InteractionSource,
    pressedScale: Float = 0.94f,
): Modifier = composed {
    val pressed by interactionSource.collectIsPressedAsState()
    val scale by animateFloatAsState(
        targetValue = if (pressed) pressedScale else 1f,
        animationSpec = if (pressed) tween(85) else tween(320, easing = BloomEase),
        label = "bloom_press_scale",
    )
    graphicsLayer {
        scaleX = scale
        scaleY = scale
    }
}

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

private fun semanticColorsFrom(bloom: BloomColors): SemanticColors = if (bloom.isDark) {
    SemanticColors(
        success = bloom.ok,
        successContainer = Color(0xFF163B34),
        codeBackground = bloom.soft,
        codeHeader = bloom.pale,
        inlineCodeBackground = bloom.soft,
        diffAddBg = Color(0xFF132E24),
        diffAddText = Color(0xFF7CE6B5),
        diffRemoveBg = Color(0xFF3A1A1E),
        diffRemoveText = Color(0xFFFFA8AD),
        diffHunkBg = Color(0xFF1B2B44),
        diffHunkText = Color(0xFF9AC5FF),
        noteAccent = Color(0xFF8AB4F8),
        noteBg = Color(0xFF182438),
        tipAccent = bloom.ok,
        tipBg = Color(0xFF142A23),
        importantAccent = bloom.accent,
        importantBg = bloom.mix(bloom.accent, bloom.pane, 0.14f),
        warningAccent = bloom.warning,
        warningBg = Color(0xFF2F2515),
        cautionAccent = bloom.error,
        cautionBg = Color(0xFF351B1E),
        isDark = true,
    )
} else {
    SemanticColors(
        success = bloom.ok,
        successContainer = Color(0xFFCFF3E3),
        codeBackground = bloom.soft,
        codeHeader = bloom.pale,
        inlineCodeBackground = bloom.soft,
        diffAddBg = Color(0xFFE3F7EC),
        diffAddText = Color(0xFF0B5D38),
        diffRemoveBg = Color(0xFFFDE8E9),
        diffRemoveText = Color(0xFF9D2029),
        diffHunkBg = Color(0xFFE6EFFD),
        diffHunkText = Color(0xFF1D4F9B),
        noteAccent = Color(0xFF1A5FB4),
        noteBg = Color(0xFFEAF1FC),
        tipAccent = bloom.ok,
        tipBg = Color(0xFFE6F5EE),
        importantAccent = bloom.accent,
        importantBg = bloom.mix(bloom.accent, bloom.pane, 0.10f),
        warningAccent = bloom.warning,
        warningBg = Color(0xFFFDF2DF),
        cautionAccent = bloom.error,
        cautionBg = Color(0xFFFCE9E8),
        isDark = false,
    )
}

internal val LocalSemanticColors = staticCompositionLocalOf { semanticColorsFrom(bloomPalette(BloomTone.IRIS, dark = true)) }
internal val LocalReadingSizeSp = staticCompositionLocalOf { 15f }

private fun bloomColorScheme(bloom: BloomColors): ColorScheme = if (bloom.isDark) {
    darkColorScheme(
        primary = bloom.accent,
        onPrimary = bloom.on,
        primaryContainer = bloom.sel,
        onPrimaryContainer = bloom.selink,
        secondary = bloom.dim,
        onSecondary = bloom.bg,
        secondaryContainer = bloom.pale,
        onSecondaryContainer = bloom.ink,
        tertiary = bloom.ok,
        onTertiary = Color(0xFF003824),
        background = bloom.bg,
        onBackground = bloom.ink,
        surface = bloom.bg,
        onSurface = bloom.ink,
        surfaceVariant = bloom.soft,
        onSurfaceVariant = bloom.dim,
        surfaceContainerLowest = bloom.bg,
        surfaceContainerLow = bloom.pane,
        surfaceContainer = bloom.pane,
        surfaceContainerHigh = bloom.soft,
        surfaceContainerHighest = bloom.pale,
        outline = bloom.mute,
        outlineVariant = bloom.rule,
        error = bloom.error,
        onError = Color(0xFF5B1014),
        errorContainer = bloom.mix(bloom.error, bloom.pane, 0.18f),
        onErrorContainer = bloom.error,
    )
} else {
    lightColorScheme(
        primary = bloom.accent,
        onPrimary = bloom.on,
        primaryContainer = bloom.sel,
        onPrimaryContainer = bloom.selink,
        secondary = bloom.dim,
        onSecondary = bloom.pane,
        secondaryContainer = bloom.pale,
        onSecondaryContainer = bloom.ink,
        tertiary = bloom.ok,
        onTertiary = Color.White,
        background = bloom.bg,
        onBackground = bloom.ink,
        surface = bloom.bg,
        onSurface = bloom.ink,
        surfaceVariant = bloom.soft,
        onSurfaceVariant = bloom.dim,
        surfaceContainerLowest = bloom.pane,
        surfaceContainerLow = bloom.pane,
        surfaceContainer = bloom.soft,
        surfaceContainerHigh = bloom.pale,
        surfaceContainerHighest = bloom.rule,
        outline = bloom.mute,
        outlineVariant = bloom.rule,
        error = bloom.error,
        onError = Color.White,
        errorContainer = bloom.mix(bloom.error, bloom.pane, 0.12f),
        onErrorContainer = bloom.error,
    )
}

internal val ExpressiveShapes = Shapes(
    extraSmall = BloomShape(8.dp),
    small = BloomShape(14.dp),
    medium = BloomShape(20.dp),
    large = BloomShape(24.dp),
    extraLarge = BloomShape(28.dp),
)

@OptIn(androidx.compose.ui.text.ExperimentalTextApi::class)
private val webFamily by lazy {
    FontFamily(listOf(400, 500, 600, 700, 800).map { weight ->
        androidx.compose.ui.text.font.Font(com.arteam.node.R.font.google_sans_flex,
            weight = FontWeight(weight),
            variationSettings = androidx.compose.ui.text.font.FontVariation.Settings(
                androidx.compose.ui.text.font.FontVariation.weight(when (weight) {
                    400 -> 470
                    500 -> 540
                    else -> weight
                })))
    })
}

private fun expressiveTypography(readingSizeSp: Float, family: FontFamily): Typography {
    val scale = (readingSizeSp / 15f).coerceIn(0.85f, 1.25f)
    return Typography(
        displaySmall = TextStyle(fontFamily = family, fontWeight = FontWeight.Normal, fontSize = (36 * scale).sp, lineHeight = (44 * scale).sp),
        headlineLarge = TextStyle(fontFamily = family, fontWeight = FontWeight.Medium, fontSize = (30 * scale).sp, lineHeight = (38 * scale).sp),
        headlineMedium = TextStyle(fontFamily = family, fontWeight = FontWeight.Medium, fontSize = (24 * scale).sp, lineHeight = (32 * scale).sp),
        headlineSmall = TextStyle(fontFamily = family, fontWeight = FontWeight.SemiBold, fontSize = (21 * scale).sp, lineHeight = (28 * scale).sp),
        titleLarge = TextStyle(fontFamily = family, fontWeight = FontWeight.SemiBold, fontSize = (20 * scale).sp, lineHeight = (26 * scale).sp, letterSpacing = (-0.02).sp),
        titleMedium = TextStyle(fontFamily = family, fontWeight = FontWeight.SemiBold, fontSize = (16 * scale).sp, lineHeight = (22 * scale).sp),
        titleSmall = TextStyle(fontFamily = family, fontWeight = FontWeight.SemiBold, fontSize = (14 * scale).sp, lineHeight = (20 * scale).sp),
        bodyLarge = TextStyle(fontFamily = family, fontWeight = FontWeight.Normal, fontSize = readingSizeSp.sp, lineHeight = (readingSizeSp * 1.56f).sp),
        bodyMedium = TextStyle(fontFamily = family, fontWeight = FontWeight.Normal, fontSize = (readingSizeSp * 0.92f).sp, lineHeight = (readingSizeSp * 1.42f).sp),
        bodySmall = TextStyle(fontFamily = family, fontWeight = FontWeight.Normal, fontSize = (readingSizeSp * 0.82f).sp, lineHeight = (readingSizeSp * 1.28f).sp),
        labelLarge = TextStyle(fontFamily = family, fontWeight = FontWeight.Medium, fontSize = 14.sp, lineHeight = 20.sp),
        labelMedium = TextStyle(fontFamily = family, fontWeight = FontWeight.Medium, fontSize = 12.sp, lineHeight = 16.sp),
        labelSmall = TextStyle(fontFamily = family, fontWeight = FontWeight.Medium, fontSize = 11.sp, lineHeight = 14.sp),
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
    val targetBloom: BloomColors
    val targetScheme: ColorScheme
    if (prefs.dynamicColor && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        val dyn = if (darkTheme) dynamicDarkColorScheme(context) else dynamicLightColorScheme(context)
        targetBloom = dynamicBloomPalette(dyn, darkTheme)
        targetScheme = dyn
    } else {
        targetBloom = bloomPalette(prefs.tone, darkTheme)
        targetScheme = bloomColorScheme(targetBloom)
    }

    val animatedBloom = animateBloomColors(targetBloom)
    val animatedScheme = animateColorScheme(targetScheme)
    val semantic = semanticColorsFrom(animatedBloom)

    val view = LocalView.current
    if (syncSystemBars && !view.isInEditMode) {
        SideEffect {
            (view.context as? Activity)?.let { activity ->
                applySystemBarAppearance(activity, isLight = !darkTheme)
            }
        }
    }

    CompositionLocalProvider(
        androidx.compose.material3.LocalContentColor provides animatedBloom.ink,
        LocalBloomColors provides animatedBloom,
        LocalSemanticColors provides semantic,
        LocalReadingSizeSp provides prefs.readingSizeSp,
    ) {
        MaterialTheme(
            colorScheme = animatedScheme,
            shapes = ExpressiveShapes,
            typography = expressiveTypography(prefs.readingSizeSp, if (prefs.webFont) webFamily else FontFamily.SansSerif),
            content = content,
        )
    }
}

@Composable
private fun animateBloomColors(target: BloomColors): BloomColors {
    val spec = tween<Color>(durationMillis = 300)
    return BloomColors(
        bg = animateColorAsState(target.bg, spec, label = "b_bg").value,
        pane = animateColorAsState(target.pane, spec, label = "b_pane").value,
        soft = animateColorAsState(target.soft, spec, label = "b_soft").value,
        pale = animateColorAsState(target.pale, spec, label = "b_pale").value,
        rule = animateColorAsState(target.rule, spec, label = "b_rule").value,
        ink = animateColorAsState(target.ink, spec, label = "b_ink").value,
        dim = animateColorAsState(target.dim, spec, label = "b_dim").value,
        mute = animateColorAsState(target.mute, spec, label = "b_mute").value,
        accent = animateColorAsState(target.accent, spec, label = "b_accent").value,
        strong = animateColorAsState(target.strong, spec, label = "b_strong").value,
        on = animateColorAsState(target.on, spec, label = "b_on").value,
        sel = animateColorAsState(target.sel, spec, label = "b_sel").value,
        selink = animateColorAsState(target.selink, spec, label = "b_selink").value,
        spark = animateColorAsState(target.spark, spec, label = "b_spark").value,
        ok = animateColorAsState(target.ok, spec, label = "b_ok").value,
        error = animateColorAsState(target.error, spec, label = "b_error").value,
        warning = animateColorAsState(target.warning, spec, label = "b_warning").value,
        isDark = target.isDark,
    )
}

@Composable
private fun animateColorScheme(target: ColorScheme): ColorScheme {
    val spec = tween<Color>(durationMillis = 300)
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
