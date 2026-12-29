package fogsong.yoke.ui.components

import fogsong.yoke.core.UiText
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.widget.Toast
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.calculatePan
import androidx.compose.foundation.gestures.calculateZoom
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import fogsong.yoke.ui.theme.BloomShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Download
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.drawOutline
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChanged
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import fogsong.yoke.data.media.ImageLoader
import fogsong.yoke.logic.markdown.AlertKind
import fogsong.yoke.logic.markdown.FileRefMatcher
import fogsong.yoke.logic.markdown.MarkdownParser
import fogsong.yoke.logic.markdown.MdBlock
import fogsong.yoke.logic.markdown.MdInline
import fogsong.yoke.logic.markdown.MermaidFlowParser
import fogsong.yoke.logic.markdown.SyntaxHighlighter
import fogsong.yoke.logic.markdown.TableAlign
import fogsong.yoke.ui.theme.BloomEase
import fogsong.yoke.ui.theme.LocalBloomColors
import fogsong.yoke.ui.theme.LocalReadingSizeSp
import fogsong.yoke.ui.theme.LocalSemanticColors
import java.util.Locale
import kotlinx.coroutines.delay

internal val LocalMarkdownImageResolver = compositionLocalOf<((String) -> String?)?> { null }

internal fun isDirectImageUrl(url: String): Boolean {
    val trimmed = url.trim().lowercase(Locale.ROOT)
    return trimmed.startsWith("http://") ||
        trimmed.startsWith("https://") ||
        trimmed.startsWith("/uploads/") ||
        trimmed.startsWith("uploads/") ||
        trimmed.startsWith("/api/library/") ||
        trimmed.startsWith("api/library/") ||
        trimmed.startsWith("/api/file/raw") ||
        trimmed.startsWith("api/file/raw")
}

internal fun resolveImageDownloadName(alt: String, localFileRef: String?, effectiveUrl: String): String? {
    val refName = localFileRef
        ?.substringAfterLast('/')
        ?.substringBefore('?')
        ?.substringBefore('#')
        ?.takeIf { it.isNotBlank() }
    if (refName != null) {
        return if (alt.isNotBlank() && '.' in alt.substringAfterLast('/')) alt else refName
    }
    val urlName = effectiveUrl
        .substringBefore('?')
        .substringBefore('#')
        .substringAfterLast('/')
        .takeIf { '.' in it }
    if (alt.isNotBlank()) {
        val ext = urlName
            ?.substringAfterLast('.')
            ?.takeIf { it.length in 2..5 && it.all(Char::isLetterOrDigit) }
        return if ('.' in alt || ext == null) alt else "$alt.$ext"
    }
    return urlName
}

@Composable
internal fun MarkdownView(
    markdown: String,
    modifier: Modifier = Modifier,
    imageLoader: ImageLoader? = null,
    onOpenFile: ((String) -> Unit)? = null,
    onDownloadUrl: ((String, String?) -> Unit)? = null,
    onHoldCopy: ((String) -> Unit)? = null,
    onDoubleClick: (() -> Unit)? = null,
    selectable: Boolean = true,
    inToolCall: Boolean = false,
) {
    val blocks = remember(markdown) { MarkdownParser.parse(markdown) }
    val content: @Composable () -> Unit = {
        Column(
            modifier = modifier.fillMaxWidth(),
            verticalArrangement = Arrangement.spacedBy(if (inToolCall) 6.dp else 9.dp),
        ) {
            blocks.forEach { block ->
                MarkdownBlockView(
                    block = block,
                    imageLoader = imageLoader,
                    onOpenFile = onOpenFile,
                    onDownloadUrl = onDownloadUrl,
                    onHoldCopy = onHoldCopy,
                    onDoubleClick = onDoubleClick,
                    inToolCall = inToolCall,
                )
            }
        }
    }
    if (selectable) SelectionContainer { content() } else content()
}

@Composable
private fun MarkdownBlockView(
    block: MdBlock,
    imageLoader: ImageLoader?,
    onOpenFile: ((String) -> Unit)?,
    onDownloadUrl: ((String, String?) -> Unit)?,
    onHoldCopy: ((String) -> Unit)?,
    onDoubleClick: (() -> Unit)?,
    inToolCall: Boolean,
) {
    val context = LocalContext.current
    val bloom = LocalBloomColors.current
    when (block) {
        is MdBlock.Heading -> {
            val style = when (block.level) {
                1 -> MaterialTheme.typography.headlineSmall.copy(fontWeight = FontWeight.Bold, letterSpacing = (-0.3).sp)
                2 -> MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.SemiBold, letterSpacing = (-0.2).sp)
                3 -> MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold)
                4 -> MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold)
                else -> MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight.SemiBold)
            }
            Column(Modifier.padding(top = if (block.level <= 2) 6.dp else 2.dp)) {
                BloomInlineText(
                    text = buildInlineText(block.inlines, onOpenFile, context),
                    style = style,
                    color = bloom.ink,
                )
                if (block.level <= 2) {
                    HorizontalDivider(
                        modifier = Modifier.padding(top = 5.dp),
                        color = bloom.rule.copy(alpha = 0.7f),
                    )
                }
            }
        }
        is MdBlock.Paragraph -> {
            val standaloneImg = block.inlines.singleOrNull() as? MdInline.Image
            if (standaloneImg != null) {
                MarkdownImageCard(standaloneImg.alt, standaloneImg.url, imageLoader, onDownloadUrl, onOpenFile)
            } else {
                BloomInlineText(
                    text = buildInlineText(block.inlines, onOpenFile, context),
                    style = MaterialTheme.typography.bodyLarge.copy(lineHeight = (LocalReadingSizeSp.current * 1.62f).sp),
                    color = LocalContentColor.current,
                )
            }
        }
        is MdBlock.CodeBlock -> {
            if (!inToolCall && block.closed && MermaidFlowParser.detect(block.code, block.language) != null) {
                MermaidDiagramCard(block, onHoldCopy = onHoldCopy, onDoubleClick = onDoubleClick)
            } else {
                BloomCodeBlockCard(block, inToolCall = inToolCall, onHoldCopy = onHoldCopy, onDoubleClick = onDoubleClick)
            }
        }
        is MdBlock.MathBlock -> MathBlockCard(block.latex, onHoldCopy = onHoldCopy)
        is MdBlock.BlockQuote -> BlockQuoteCard(block, imageLoader, onOpenFile, onDownloadUrl, onHoldCopy, onDoubleClick, inToolCall)
        is MdBlock.ListBlock -> ListBlockView(block, imageLoader, onOpenFile, onDownloadUrl, onHoldCopy, onDoubleClick, inToolCall)
        is MdBlock.Table -> TableCard(block, onOpenFile)
        is MdBlock.Details -> DetailsBlockCard(block, imageLoader, onOpenFile, onDownloadUrl, onHoldCopy, inToolCall)
        is MdBlock.StandaloneImage -> MarkdownImageCard(block.alt, block.url, imageLoader, onDownloadUrl, onOpenFile)
        MdBlock.ThematicBreak -> HorizontalDivider(
            modifier = Modifier.padding(vertical = 4.dp),
            color = bloom.rule,
        )
    }
}

@Composable
private fun BloomInlineText(
    text: AnnotatedString,
    style: androidx.compose.ui.text.TextStyle,
    color: Color,
    fontWeight: FontWeight? = null,
    textAlign: TextAlign? = null,
) {
    val bloom = LocalBloomColors.current
    val background = bloom.mix(bloom.accent, bloom.soft, 0.12f)
    val shape = remember { BloomShape(4.dp) }
    val prepared = formulaText(text)
    var measured by remember(prepared.text) { mutableStateOf<androidx.compose.ui.text.TextLayoutResult?>(null) }
    Text(prepared.text, style = style, color = color, fontWeight = fontWeight, textAlign = textAlign,
        onTextLayout = { measured = it },
        modifier = Modifier.formulaInk(prepared, color) { measured }.drawBehind {
            val layout = measured ?: return@drawBehind
            if (layout.lineCount == 0) return@drawBehind
            for (span in prepared.text.getStringAnnotations("bloom-code", 0, prepared.text.length)) {
                if (span.start >= span.end) continue
                for (line in layout.getLineForOffset(span.start)..layout.getLineForOffset(span.end - 1)) {
                    val start = maxOf(span.start, layout.getLineStart(line))
                    val end = minOf(span.end, layout.getLineEnd(line, visibleEnd = true))
                    if (end <= start) continue
                    val first = layout.getBoundingBox(start)
                    val last = layout.getBoundingBox(end - 1)
                    val left = minOf(first.left, last.left)
                    val w = maxOf(first.right, last.right) - left
                    val top = layout.getLineTop(line)
                    val bottom = layout.getLineBottom(line)
                    val h = minOf(bottom - top, style.fontSize.toPx() * 1.38f)
                    if (w <= 0f || h <= 0f) continue
                    translate(left, (top + bottom - h) / 2f) {
                        drawOutline(shape.createOutline(Size(w, h), layoutDirection, this), background)
                    }
                }
            }
        })
}

@Composable
private fun buildInlineText(
    inlines: List<MdInline>,
    onOpenFile: ((String) -> Unit)?,
    context: Context,
): AnnotatedString {
    val bloom = LocalBloomColors.current
    val readingSize = LocalReadingSizeSp.current
    return remember(inlines, bloom, readingSize, onOpenFile) {
        buildAnnotatedString {
            appendInlines(
                inlines = inlines,
                accent = bloom.accent,
                strong = bloom.strong,
                muted = bloom.dim,
                codeFontSp = (readingSize * 0.88f),
                onOpenFile = onOpenFile,
                onOpenUrl = { url -> openExternalUrl(context, url) },
            )
        }
    }
}

private fun AnnotatedString.Builder.appendInlines(
    inlines: List<MdInline>,
    accent: Color,
    strong: Color,
    muted: Color,
    codeFontSp: Float,
    onOpenFile: ((String) -> Unit)?,
    onOpenUrl: (String) -> Unit,
    inLink: Boolean = false,
) {
    for (node in inlines) {
        when (node) {
            is MdInline.Text -> append(node.text)
            is MdInline.Strong -> withStyle(SpanStyle(fontWeight = FontWeight.Bold)) {
                appendInlines(node.children, accent, strong, muted, codeFontSp, onOpenFile, onOpenUrl, inLink)
            }
            is MdInline.Emphasis -> withStyle(SpanStyle(fontStyle = FontStyle.Italic)) {
                appendInlines(node.children, accent, strong, muted, codeFontSp, onOpenFile, onOpenUrl, inLink)
            }
            is MdInline.Strike -> withStyle(SpanStyle(textDecoration = TextDecoration.LineThrough, color = muted)) {
                appendInlines(node.children, accent, strong, muted, codeFontSp, onOpenFile, onOpenUrl, inLink)
            }
            is MdInline.Code -> {
                val clickableRef = node.fileRef.takeIf { !inLink && onOpenFile != null }
                val isFileRef = clickableRef != null
                val style = SpanStyle(
                    fontSize = codeFontSp.sp,
                    color = if (isFileRef) strong else Color.Unspecified,
                    textDecoration = when {
                        inLink -> null
                        isFileRef -> TextDecoration.Underline
                        else -> TextDecoration.None
                    },
                )
                pushStringAnnotation("bloom-code", "inline")
                if (clickableRef != null) {
                    val handler = onOpenFile!!
                    withLink(
                        LinkAnnotation.Clickable(
                            tag = "file:$clickableRef",
                            styles = TextLinkStyles(style = style),
                            linkInteractionListener = { handler(clickableRef) },
                        ),
                    ) { append(" ${node.code} ") }
                } else {
                    withStyle(style) { append(" ${node.code} ") }
                }
                pop()
            }
            is MdInline.Math -> formula(node.latex)
            is MdInline.Link -> {
                val style = SpanStyle(color = accent, textDecoration = TextDecoration.Underline)
                val fileRef = node.fileRef
                when {
                    fileRef != null && onOpenFile != null -> {
                        withLink(
                            LinkAnnotation.Clickable(
                                tag = "file:$fileRef",
                                styles = TextLinkStyles(style = style),
                                linkInteractionListener = { onOpenFile(fileRef) },
                            ),
                        ) {
                            appendInlines(node.children, accent, strong, muted, codeFontSp, onOpenFile, onOpenUrl, inLink = true)
                        }
                    }
                    node.url.startsWith("http://", ignoreCase = true) || node.url.startsWith("https://", ignoreCase = true) -> {
                        withLink(
                            LinkAnnotation.Clickable(
                                tag = "url:${node.url}",
                                styles = TextLinkStyles(style = style),
                                linkInteractionListener = { onOpenUrl(node.url) },
                            ),
                        ) {
                            appendInlines(node.children, accent, strong, muted, codeFontSp, onOpenFile, onOpenUrl, inLink = true)
                        }
                    }
                    else -> withStyle(style) {
                        appendInlines(node.children, accent, strong, muted, codeFontSp, onOpenFile, onOpenUrl, inLink = true)
                    }
                }
            }
            is MdInline.Image -> {
                val label = UiText.imageAlt(node.alt.ifBlank { node.url })
                val clickableRef = if (!inLink && onOpenFile != null) FileRefMatcher.linkFileRef(node.url) else null
                val style = SpanStyle(
                    color = if (clickableRef != null) accent else muted,
                    fontStyle = FontStyle.Italic,
                    textDecoration = if (clickableRef != null) TextDecoration.Underline else TextDecoration.None,
                )
                if (clickableRef != null) {
                    val handler = onOpenFile!!
                    withLink(
                        LinkAnnotation.Clickable(
                            tag = "file:$clickableRef",
                            styles = TextLinkStyles(style = style),
                            linkInteractionListener = { handler(clickableRef) },
                        ),
                    ) {
                        append(label)
                    }
                } else {
                    withStyle(style) { append(label) }
                }
            }
            MdInline.HardBreak -> append('\n')
        }
    }
}

/**
 * Code blocks in Android Markdown.
 * - `20dp` radius (`14dp` inside tool calls), `--soft` background, zero border
 * - Exact Bloom light (`#873b92/#194da8/#00695b/#9e3f17/#626679` + `--ink`) & `github-dark` palettes
 * - Floating top-right `--pane` `Copy`/`Copied` pill (`16dp` radius) + long-press hold-copy with 0.98f bounce
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun BloomCodeBlockCard(
    block: MdBlock.CodeBlock,
    inToolCall: Boolean = false,
    onHoldCopy: ((String) -> Unit)? = null,
    onDoubleClick: (() -> Unit)? = null,
) {
    val context = LocalContext.current
    val bloom = LocalBloomColors.current
    val haptic = LocalHapticFeedback.current
    val readingSize = LocalReadingSizeSp.current
    var copied by remember { mutableStateOf(false) }
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale by animateFloatAsState(
        targetValue = if (pressed) 0.985f else 1f,
        animationSpec = if (pressed) tween(90) else tween(320, easing = BloomEase),
        label = "codeHoldScale",
    )
    val highlighted = remember(block.code, block.language, bloom.isDark, bloom.ink) {
        SyntaxHighlighter.highlight(
            code = block.code,
            language = block.language,
            isDark = bloom.isDark,
            plainColor = if (bloom.isDark) null else bloom.ink,
        )
    }

    LaunchedEffect(copied) {
        if (copied) {
            delay(1500)
            copied = false
        }
    }

    val radius = if (inToolCall) 14.dp else 20.dp
    val shape = BloomShape(radius)
    val copyAction: () -> Unit = {
        copyToClipboard(context, UiText.code, block.code)
        copied = true
        onHoldCopy?.invoke(UiText.copied_label)
    }

    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .graphicsLayer { scaleX = scale; scaleY = scale }
            .clip(shape)
            .combinedClickable(
                interactionSource = interaction,
                indication = null,
                onClick = {},
                onDoubleClick = onDoubleClick,
                onLongClick = {
                    haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                    copyAction()
                },
            ),
        shape = shape,
        color = bloom.soft,
    ) {
        Box(modifier = Modifier.fillMaxWidth()) {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(
                        start = 14.dp,
                        end = if (inToolCall) 14.dp else 66.dp,
                        top = if (block.language.isNotBlank() && !inToolCall) 26.dp else 11.dp,
                        bottom = 12.dp,
                    ),
            ) {
                Text(
                    text = highlighted,
                    fontFamily = FontFamily.Monospace,
                    fontSize = (readingSize * 0.85f).sp,
                    lineHeight = (readingSize * 1.42f).sp,
                    softWrap = true,
                )
            }

            if (block.language.isNotBlank() && !inToolCall) {
                Row(
                    modifier = Modifier
                        .align(Alignment.TopStart)
                        .padding(start = 14.dp, top = 7.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Text(
                        text = block.language.lowercase(),
                        fontFamily = FontFamily.Monospace,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Medium,
                        color = bloom.mute,
                        maxLines = 1,
                    )
                    if (!block.closed) {
                        CircularProgressIndicator(
                            modifier = Modifier.size(10.dp),
                            strokeWidth = 1.5.dp,
                            color = bloom.accent,
                        )
                    }
                }
            }

            Surface(
                onClick = copyAction,
                shape = BloomShape(16.dp),
                color = if (copied) bloom.sel else bloom.pane,
                modifier = Modifier
                    .align(Alignment.TopEnd)
                    .padding(4.dp)
                    .height(34.dp),
            ) {
                Box(
                    modifier = Modifier.padding(horizontal = 11.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = if (copied) UiText.copied_label else UiText.copy,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = if (copied) bloom.selink else bloom.strong,
                    )
                }
            }
        }
    }
}

@Composable
private fun MathBlockCard(latex: String, onHoldCopy: ((String) -> Unit)?) {
    val context = LocalContext.current
    val bloom = LocalBloomColors.current
    val expression = remember(latex) { buildAnnotatedString { formula(latex, display = true) } }
    val size = LocalReadingSizeSp.current.sp
    Row(Modifier.fillMaxWidth().padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        androidx.compose.foundation.layout.BoxWithConstraints(Modifier.weight(1f), contentAlignment = Alignment.Center) {
            val width = with(androidx.compose.ui.platform.LocalDensity.current) { maxWidth.toPx() / size.toPx() }
            val prepared = formulaText(expression, width * 0.97f)
            var measured by remember(prepared.text) { mutableStateOf<androidx.compose.ui.text.TextLayoutResult?>(null) }
            Text(prepared.text, color = bloom.ink, fontSize = size,
                style = androidx.compose.ui.text.TextStyle.Default, onTextLayout = { measured = it },
                modifier = Modifier.formulaInk(prepared, bloom.ink) { measured })
        }
        androidx.compose.foundation.text.selection.DisableSelection {
            Surface(
                onClick = {
                    copyToClipboard(context, "LaTeX", latex)
                    onHoldCopy?.invoke(UiText.copied_latex) ?: Toast.makeText(context, UiText.copied_latex, Toast.LENGTH_SHORT).show()
                },
                shape = BloomShape(14.dp),
                color = bloom.pane,
            ) {
                Text(
                    text = UiText.copy,
                    fontSize = 11.5.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = bloom.strong,
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
                )
            }
        }
    }
}

@Composable
private fun BlockQuoteCard(
    block: MdBlock.BlockQuote,
    imageLoader: ImageLoader?,
    onOpenFile: ((String) -> Unit)?,
    onDownloadUrl: ((String, String?) -> Unit)?,
    onHoldCopy: ((String) -> Unit)?,
    onDoubleClick: (() -> Unit)?,
    inToolCall: Boolean,
) {
    val bloom = LocalBloomColors.current
    val semantic = LocalSemanticColors.current
    val (accent, bg, iconName) = when (block.alert) {
        AlertKind.NOTE -> Triple(bloom.accent, bloom.mix(bloom.accent, bloom.pane, 0.09f), "info")
        AlertKind.TIP -> Triple(bloom.ok, bloom.mix(bloom.ok, bloom.pane, 0.09f), "mark")
        AlertKind.IMPORTANT -> Triple(semantic.importantAccent, bloom.mix(semantic.importantAccent, bloom.pane, 0.09f), "info")
        AlertKind.WARNING -> Triple(semantic.warningAccent, bloom.mix(semantic.warningAccent, bloom.pane, 0.10f), "warning")
        AlertKind.CAUTION -> Triple(bloom.error, bloom.mix(bloom.error, bloom.pane, 0.11f), "error")
        null -> Triple(bloom.strong.copy(alpha = 0.65f), bloom.soft, null)
    }

    Surface(
        modifier = Modifier.fillMaxWidth(),
        shape = BloomShape(18.dp),
        color = bg,
    ) {
        Row(modifier = Modifier.height(IntrinsicSize.Min).padding(start = 10.dp, top = 10.dp, bottom = 10.dp, end = 12.dp)) {
            Box(
                modifier = Modifier
                    .width(3.5.dp)
                    .fillMaxHeight()
                    .clip(CircleShape)
                    .background(accent),
            )
            Spacer(Modifier.width(10.dp))
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                if (block.alert != null && iconName != null) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        BloomArtIcon(iconName, size = 16.dp, tint = accent)
                        Text(
                            text = block.alert.label,
                            style = MaterialTheme.typography.labelLarge,
                            fontWeight = FontWeight.SemiBold,
                            color = accent,
                        )
                    }
                }
                block.blocks.forEach { inner ->
                    MarkdownBlockView(inner, imageLoader, onOpenFile, onDownloadUrl, onHoldCopy, onDoubleClick, inToolCall)
                }
            }
        }
    }
}

/**
 * Circular Markdown task checkbox.
 * Unchecked = 2dp `--mute` ring; Checked = solid `--accent` circle with `--on` checkmark.
 */
@Composable
private fun BloomCircleCheckbox(checked: Boolean, modifier: Modifier = Modifier) {
    val bloom = LocalBloomColors.current
    Canvas(modifier = modifier.size(18.dp)) {
        val r = size.minDimension / 2f
        val center = Offset(size.width / 2f, size.height / 2f)
        if (checked) {
            drawCircle(color = bloom.accent, radius = r, center = center)
            val check = Path().apply {
                moveTo(size.width * 0.25f, size.height * 0.51f)
                lineTo(size.width * 0.43f, size.height * 0.69f)
                lineTo(size.width * 0.76f, size.height * 0.33f)
            }
            drawPath(
                path = check,
                color = bloom.on,
                style = Stroke(width = 2.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round),
            )
        } else {
            drawCircle(
                color = bloom.mute,
                radius = r - 1.dp.toPx(),
                center = center,
                style = Stroke(width = 1.9.dp.toPx()),
            )
        }
    }
}

@Composable
private fun ListBlockView(
    block: MdBlock.ListBlock,
    imageLoader: ImageLoader?,
    onOpenFile: ((String) -> Unit)?,
    onDownloadUrl: ((String, String?) -> Unit)?,
    onHoldCopy: ((String) -> Unit)?,
    onDoubleClick: (() -> Unit)?,
    inToolCall: Boolean,
) {
    val bloom = LocalBloomColors.current
    Column(verticalArrangement = Arrangement.spacedBy(5.dp)) {
        block.items.forEachIndexed { idx, item ->
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.Top,
            ) {
                when {
                    item.checked != null -> {
                        BloomCircleCheckbox(
                            checked = item.checked,
                            modifier = Modifier.padding(end = 9.dp, top = 3.dp),
                        )
                    }
                    block.ordered -> {
                        Text(
                            text = "${item.number ?: (block.startNumber + idx)}.",
                            style = MaterialTheme.typography.bodyLarge,
                            fontWeight = FontWeight.Medium,
                            color = bloom.dim,
                            modifier = Modifier.widthIn(min = 24.dp).padding(end = 6.dp),
                        )
                    }
                    else -> {
                        Text(
                            text = "•",
                            style = MaterialTheme.typography.bodyLarge,
                            color = bloom.accent,
                            fontWeight = FontWeight.Bold,
                            modifier = Modifier.widthIn(min = 16.dp).padding(end = 6.dp),
                        )
                    }
                }
                Column(
                    modifier = Modifier.weight(1f),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    item.children.forEach { child ->
                        MarkdownBlockView(child, imageLoader, onOpenFile, onDownloadUrl, onHoldCopy, onDoubleClick, inToolCall)
                    }
                }
            }
        }
    }
}

@Composable
private fun DetailsBlockCard(
    block: MdBlock.Details,
    imageLoader: ImageLoader?,
    onOpenFile: ((String) -> Unit)?,
    onDownloadUrl: ((String, String?) -> Unit)?,
    onHoldCopy: ((String) -> Unit)?,
    inToolCall: Boolean,
) {
    val bloom = LocalBloomColors.current
    var open by rememberSaveable(block.summary, block.defaultOpen) { mutableStateOf(block.defaultOpen) }
    val fold = rememberMessageFold { open = false }
    val rot by animateFloatAsState(
        targetValue = if (open) 180f else 0f,
        animationSpec = tween(240, easing = BloomEase),
        label = "detailsChevron",
    )
    Surface(
        shape = BloomShape(18.dp),
        color = bloom.soft,
        modifier = Modifier.fillMaxWidth().then(fold.modifier(open)),
    ) {
        Column {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable { open = !open }
                    .padding(horizontal = 14.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    text = block.summary.ifBlank { UiText.details },
                    style = MaterialTheme.typography.labelLarge,
                    fontWeight = FontWeight.SemiBold,
                    color = bloom.strong,
                    modifier = Modifier.weight(1f),
                )
                BloomArtIcon("expand_more", size = 16.dp, tint = bloom.dim, modifier = Modifier.rotate(rot))
            }
            AnimatedVisibility(
                visible = open,
                enter = expandVertically(tween(240, easing = BloomEase)) + fadeIn(tween(180)),
                exit = shrinkVertically(tween(160), shrinkTowards = Alignment.Top) + fadeOut(tween(120)),
            ) {
                Column(
                    modifier = Modifier.padding(start = 14.dp, end = 14.dp, bottom = 12.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    block.blocks.forEach { inner ->
                        MarkdownBlockView(inner, imageLoader, onOpenFile, onDownloadUrl, onHoldCopy, fold.collapse, inToolCall)
                    }
                }
            }
        }
    }
}

@Composable
private fun TableCard(block: MdBlock.Table, onOpenFile: ((String) -> Unit)?) {
    val context = LocalContext.current
    val bloom = LocalBloomColors.current
    val stripeBg = remember(bloom) { bloom.mix(bloom.soft, bloom.pane, 0.45f) }
    val colCount = block.headers.size
    if (colCount == 0) return

    val shape = BloomShape(18.dp)
    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .border(1.dp, bloom.rule.copy(alpha = 0.7f), shape),
        shape = shape,
        color = bloom.pane,
    ) {
        if (colCount > 3 && block.rows.isNotEmpty()) {
            Column(Modifier.fillMaxWidth()) {
                block.rows.forEachIndexed { index, row ->
                    Column(Modifier.fillMaxWidth().background(if (index % 2 == 0) stripeBg else bloom.pane)
                        .padding(horizontal = 12.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        block.headers.forEachIndexed { column, header ->
                            BloomInlineText(buildInlineText(header, onOpenFile, context),
                                MaterialTheme.typography.labelMedium, bloom.dim, FontWeight.SemiBold)
                            BloomInlineText(buildInlineText(row.getOrNull(column).orEmpty(), onOpenFile, context),
                                MaterialTheme.typography.bodyMedium, bloom.ink)
                        }
                    }
                }
            }
        } else {
            Column(Modifier.fillMaxWidth()) {
                Row(modifier = Modifier.background(bloom.soft)) {
                    for (c in 0 until colCount) {
                        val align = when (block.alignments.getOrNull(c) ?: TableAlign.START) {
                            TableAlign.START -> TextAlign.Start
                            TableAlign.CENTER -> TextAlign.Center
                            TableAlign.END -> TextAlign.End
                        }
                        Box(
                            modifier = Modifier
                                .weight(1f)
                                .padding(horizontal = 12.dp, vertical = 9.dp),
                        ) {
                            BloomInlineText(
                                text = buildInlineText(block.headers[c], onOpenFile, context),
                                style = MaterialTheme.typography.labelLarge,
                                fontWeight = FontWeight.SemiBold,
                                color = bloom.ink,
                                textAlign = align,
                            )
                        }
                    }
                }
                HorizontalDivider(color = bloom.rule.copy(alpha = 0.8f))
                block.rows.forEachIndexed { rowIndex, row ->
                    Row(modifier = Modifier.background(if (rowIndex % 2 == 1) stripeBg else Color.Transparent)) {
                        for (c in 0 until colCount) {
                            val align = when (block.alignments.getOrNull(c) ?: TableAlign.START) {
                                TableAlign.START -> TextAlign.Start
                                TableAlign.CENTER -> TextAlign.Center
                                TableAlign.END -> TextAlign.End
                            }
                            Box(
                                modifier = Modifier
                                    .weight(1f)
                                    .padding(horizontal = 12.dp, vertical = 8.dp),
                            ) {
                                BloomInlineText(
                                    text = buildInlineText(row.getOrElse(c) { emptyList() }, onOpenFile, context),
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = bloom.ink,
                                    textAlign = align,
                                )
                            }
                        }
                    }
                    if (rowIndex < block.rows.lastIndex) {
                        HorizontalDivider(color = bloom.rule.copy(alpha = 0.45f))
                    }
                }
            }
        }
    }
}

@Composable
internal fun MarkdownImageCard(
    alt: String,
    url: String,
    imageLoader: ImageLoader?,
    onDownloadUrl: ((String, String?) -> Unit)?,
    onOpenFile: ((String) -> Unit)? = null,
) {
    val bloom = LocalBloomColors.current
    val resolver = LocalMarkdownImageResolver.current
    val direct = isDirectImageUrl(url)
    val localFileRef = if (!direct) FileRefMatcher.linkFileRef(url) else null
    val effectiveUrl = remember(url, direct, localFileRef, resolver) {
        if (direct) url else localFileRef?.let { resolver?.invoke(it) }
    }
    val downloadName = remember(alt, localFileRef, effectiveUrl) {
        effectiveUrl?.let { resolveImageDownloadName(alt, localFileRef, it) }
    }
    val shape = BloomShape(18.dp)

    if (effectiveUrl == null) {
        val canOpen = localFileRef != null && onOpenFile != null
        Surface(
            shape = shape,
            color = bloom.soft,
            modifier = Modifier
                .fillMaxWidth()
                .clip(shape)
                .clickable(enabled = canOpen) {
                    if (localFileRef != null && onOpenFile != null) onOpenFile(localFileRef)
                },
        ) {
            Row(
                modifier = Modifier.padding(12.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                BloomArtIcon("attach", size = 18.dp, tint = bloom.dim)
                Text(
                    text = alt.ifBlank { localFileRef ?: url },
                    style = MaterialTheme.typography.bodySmall,
                    color = bloom.dim,
                    modifier = Modifier.weight(1f),
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                if (canOpen) {
                    Text(
                        text = UiText.label_open,
                        color = bloom.accent,
                        style = MaterialTheme.typography.labelMedium,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
            }
        }
        return
    }

    var bitmap by remember(effectiveUrl) { mutableStateOf<Bitmap?>(null) }
    var loading by remember(effectiveUrl) { mutableStateOf(imageLoader != null) }
    var zoomed by remember(effectiveUrl) { mutableStateOf(false) }
    var attempt by remember(effectiveUrl) { mutableStateOf(0) }

    if (imageLoader != null) {
        LaunchedEffect(effectiveUrl, imageLoader, attempt) {
            loading = true
            bitmap = imageLoader.load(effectiveUrl, maxDimPx = 1600)
            loading = false
        }
    }

    Surface(
        shape = shape,
        color = bloom.soft,
        modifier = Modifier
            .fillMaxWidth()
            .clip(shape)
            .clickable(enabled = !loading && imageLoader != null) {
                if (bitmap != null) zoomed = true else attempt++
            },
    ) {
        when {
            bitmap != null -> {
                Box {
                    Image(
                        bitmap = bitmap!!.asImageBitmap(),
                        contentDescription = alt.ifBlank { UiText.image },
                        contentScale = ContentScale.Fit,
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(max = 360.dp),
                    )
                    if (onDownloadUrl != null && imageLoader != null) {
                        Surface(
                            onClick = { onDownloadUrl(imageLoader.resolveUrl(effectiveUrl), downloadName) },
                            shape = CircleShape,
                            color = bloom.pane.copy(alpha = 0.88f),
                            modifier = Modifier
                                .align(Alignment.BottomEnd)
                                .padding(8.dp)
                                .size(36.dp),
                        ) {
                            Box(contentAlignment = Alignment.Center) {
                                Icon(Icons.Rounded.Download, contentDescription = UiText.save_to_downloads, tint = bloom.ink, modifier = Modifier.size(18.dp))
                            }
                        }
                    }
                }
            }
            loading -> {
                Box(Modifier.fillMaxWidth().height(120.dp), contentAlignment = Alignment.Center) {
                    CircularProgressIndicator(strokeWidth = 2.dp, color = bloom.accent, modifier = Modifier.size(24.dp))
                }
            }
            else -> {
                val canOpen = localFileRef != null && onOpenFile != null
                Row(
                    modifier = Modifier.padding(12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    BloomArtIcon("attach", size = 18.dp, tint = bloom.dim)
                    Text(
                        text = alt.ifBlank { localFileRef ?: url },
                        style = MaterialTheme.typography.bodySmall,
                        color = bloom.dim,
                        modifier = Modifier.weight(1f),
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (canOpen) {
                        Text(
                            text = UiText.label_open,
                            color = bloom.strong,
                            style = MaterialTheme.typography.labelMedium,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier
                                .clip(BloomShape(8.dp))
                                .clickable { onOpenFile?.invoke(localFileRef!!) }
                                .padding(horizontal = 6.dp, vertical = 4.dp),
                        )
                    }
                    if (imageLoader != null) {
                        Text(
                            text = UiText.retry,
                            color = bloom.accent,
                            style = MaterialTheme.typography.labelMedium,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier
                                .clip(BloomShape(8.dp))
                                .clickable { attempt++ }
                                .padding(horizontal = 6.dp, vertical = 4.dp),
                        )
                    }
                    if (onDownloadUrl != null && imageLoader != null) {
                        IconButton(onClick = { onDownloadUrl(imageLoader.resolveUrl(effectiveUrl), downloadName) }) {
                            Icon(Icons.Rounded.Download, contentDescription = UiText.download_image, tint = bloom.strong)
                        }
                    }
                }
            }
        }
    }

    if (zoomed && bitmap != null) {
        ImageLightboxDialog(
            bitmap = bitmap!!,
            title = alt.ifBlank { UiText.image_preview },
            onDownload = if (onDownloadUrl != null && imageLoader != null) {
                { onDownloadUrl(imageLoader.resolveUrl(effectiveUrl), downloadName) }
            } else null,
            imageLoader = imageLoader,
            sourceUrl = effectiveUrl,
            onDismiss = { zoomed = false },
        )
    }
}

private fun clampImageOffset(offset: Offset, scale: Float, containerSize: IntSize): Offset {
    if (scale <= 1.01f || containerSize.width <= 0 || containerSize.height <= 0) return Offset.Zero
    val maxX = (containerSize.width * (scale - 1f)) / 2f
    val maxY = (containerSize.height * (scale - 1f)) / 2f
    return Offset(offset.x.coerceIn(-maxX, maxX), offset.y.coerceIn(-maxY, maxY))
}

@Composable
private fun Modifier.imageZoomGestures(
    scale: Float,
    offset: Offset,
    containerSize: IntSize,
    yieldSingleFingerWhenUnzoomed: Boolean,
    onTransform: (scale: Float, offset: Offset) -> Unit,
): Modifier {
    val latestScale by rememberUpdatedState(scale)
    val latestOffset by rememberUpdatedState(offset)
    val latestSize by rememberUpdatedState(containerSize)
    val latestOnTransform by rememberUpdatedState(onTransform)
    return this
        .pointerInput(yieldSingleFingerWhenUnzoomed) {
            detectTapGestures(
                onDoubleTap = {
                    if (latestScale > 1.01f) latestOnTransform(1f, Offset.Zero)
                    else latestOnTransform(2.5f, Offset.Zero)
                },
            )
        }
        .pointerInput(yieldSingleFingerWhenUnzoomed) {
            awaitEachGesture {
                awaitFirstDown(requireUnconsumed = false)
                while (true) {
                    val event = awaitPointerEvent()
                    val pressedCount = event.changes.count { it.pressed }
                    if (pressedCount == 0) break
                    val curScale = latestScale
                    val curOffset = latestOffset
                    if (pressedCount >= 2) {
                        val zoomChange = event.calculateZoom()
                        val panChange = event.calculatePan()
                        if (zoomChange != 1f || panChange != Offset.Zero) {
                            val nextScale = (curScale * zoomChange).coerceIn(1f, 8f)
                            val nextOffset = if (nextScale > 1.01f) {
                                clampImageOffset(curOffset + panChange, nextScale, latestSize)
                            } else {
                                Offset.Zero
                            }
                            latestOnTransform(nextScale, nextOffset)
                            event.changes.forEach { if (it.positionChanged()) it.consume() }
                        }
                    } else if (curScale > 1.01f || !yieldSingleFingerWhenUnzoomed) {
                        val panChange = event.calculatePan()
                        if (curScale > 1.01f && panChange != Offset.Zero) {
                            val nextOffset = clampImageOffset(curOffset + panChange, curScale, latestSize)
                            latestOnTransform(curScale, nextOffset)
                            event.changes.forEach { if (it.positionChanged()) it.consume() }
                        }
                    }
                }
            }
        }
}

@Composable
internal fun StageImageViewer(
    alt: String,
    url: String,
    imageLoader: ImageLoader,
    onDownloadUrl: ((String, String?) -> Unit)?,
    modifier: Modifier = Modifier,
) {
    val bloom = LocalBloomColors.current
    var bitmap by remember(url) { mutableStateOf<Bitmap?>(null) }
    var loading by remember(url) { mutableStateOf(true) }
    var attempt by remember(url) { mutableStateOf(0) }
    var zoomed by remember(url) { mutableStateOf(false) }
    var scale by remember(url) { mutableFloatStateOf(1f) }
    var offset by remember(url) { mutableStateOf(Offset.Zero) }
    var containerSize by remember { mutableStateOf(IntSize.Zero) }
    val downloadName = remember(alt, url) { resolveImageDownloadName(alt, null, url) }

    LaunchedEffect(url, imageLoader, attempt) {
        loading = true
        bitmap = imageLoader.load(url, maxDimPx = 4096)
        loading = false
    }

    Box(
        modifier = modifier
            .fillMaxSize()
            .background(bloom.bg)
            .onSizeChanged { containerSize = it },
        contentAlignment = Alignment.Center,
    ) {
        when {
            bitmap != null -> {
                Image(
                    bitmap = bitmap!!.asImageBitmap(),
                    contentDescription = alt.ifBlank { UiText.image },
                    contentScale = ContentScale.Fit,
                    modifier = Modifier
                        .fillMaxSize()
                        .graphicsLayer(
                            scaleX = scale,
                            scaleY = scale,
                            translationX = offset.x,
                            translationY = offset.y,
                        )
                        .imageZoomGestures(
                            scale = scale,
                            offset = offset,
                            containerSize = containerSize,
                            yieldSingleFingerWhenUnzoomed = true,
                            onTransform = { nextScale, nextOffset ->
                                scale = nextScale
                                offset = nextOffset
                            },
                        ),
                )
                Row(
                    modifier = Modifier
                        .align(Alignment.BottomEnd)
                        .padding(12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    if (scale > 1.01f) {
                        Surface(
                            onClick = {
                                scale = 1f
                                offset = Offset.Zero
                            },
                            shape = CircleShape,
                            color = bloom.pane.copy(alpha = 0.90f),
                            shadowElevation = 2.dp,
                            modifier = Modifier.semantics { contentDescription = UiText.reset_zoom },
                        ) {
                            Text(
                                text = String.format(Locale.ROOT, "%.1f×", scale),
                                fontSize = 12.sp,
                                fontWeight = FontWeight.SemiBold,
                                color = bloom.ink,
                                modifier = Modifier.padding(horizontal = 10.dp, vertical = 7.dp),
                            )
                        }
                    }
                    Surface(
                        onClick = { zoomed = true },
                        shape = CircleShape,
                        color = bloom.pane.copy(alpha = 0.90f),
                        shadowElevation = 2.dp,
                        modifier = Modifier
                            .size(38.dp)
                            .semantics { contentDescription = UiText.fullscreen_preview },
                    ) {
                        Box(contentAlignment = Alignment.Center) {
                            BloomArtIcon("open_in_full", size = 18.dp, tint = bloom.ink)
                        }
                    }
                    if (onDownloadUrl != null) {
                        Surface(
                            onClick = { onDownloadUrl(imageLoader.resolveUrl(url), downloadName) },
                            shape = CircleShape,
                            color = bloom.pane.copy(alpha = 0.90f),
                            shadowElevation = 2.dp,
                            modifier = Modifier.size(38.dp),
                        ) {
                            Box(contentAlignment = Alignment.Center) {
                                Icon(
                                    Icons.Rounded.Download,
                                    contentDescription = UiText.save_to_downloads,
                                    tint = bloom.ink,
                                    modifier = Modifier.size(18.dp),
                                )
                            }
                        }
                    }
                }
            }
            loading -> CircularProgressIndicator(strokeWidth = 2.5.dp, color = bloom.accent)
            else -> Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(12.dp),
                modifier = Modifier.padding(24.dp),
            ) {
                BloomArtIcon("attach", size = 28.dp, tint = bloom.dim)
                Text(
                    text = alt.ifBlank { url },
                    style = MaterialTheme.typography.bodyMedium,
                    color = bloom.dim,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    Surface(
                        onClick = { attempt++ },
                        shape = BloomShape(18.dp),
                        color = bloom.accent,
                    ) {
                        Text(
                            text = UiText.retry,
                            color = bloom.on,
                            style = MaterialTheme.typography.labelLarge,
                            modifier = Modifier.padding(horizontal = 18.dp, vertical = 9.dp),
                        )
                    }
                    if (onDownloadUrl != null) {
                        Surface(
                            onClick = { onDownloadUrl(imageLoader.resolveUrl(url), downloadName) },
                            shape = BloomShape(18.dp),
                            color = bloom.soft,
                        ) {
                            Text(
                                text = UiText.download,
                                color = bloom.strong,
                                style = MaterialTheme.typography.labelLarge,
                                modifier = Modifier.padding(horizontal = 18.dp, vertical = 9.dp),
                            )
                        }
                    }
                }
            }
        }
    }

    if (zoomed && bitmap != null) {
        ImageLightboxDialog(
            bitmap = bitmap!!,
            title = alt.ifBlank { UiText.image_preview },
            onDownload = onDownloadUrl?.let { dl -> { dl(imageLoader.resolveUrl(url), downloadName) } },
            imageLoader = imageLoader,
            sourceUrl = url,
            onDismiss = { zoomed = false },
        )
    }
}

@Composable
internal fun ImageLightboxDialog(
    bitmap: Bitmap,
    title: String,
    onDownload: (() -> Unit)?,
    imageLoader: ImageLoader? = null,
    sourceUrl: String? = null,
    onDismiss: () -> Unit,
) {
    var displayBitmap by remember(bitmap, sourceUrl) { mutableStateOf(bitmap) }
    var scale by remember(sourceUrl) { mutableFloatStateOf(1f) }
    var offset by remember(sourceUrl) { mutableStateOf(Offset.Zero) }
    var containerSize by remember { mutableStateOf(IntSize.Zero) }

    if (imageLoader != null && !sourceUrl.isNullOrBlank()) {
        LaunchedEffect(sourceUrl, imageLoader) {
            val hd = imageLoader.load(sourceUrl, maxDimPx = 4096)
            if (hd != null) displayBitmap = hd
        }
    }

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false),
    ) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(Color.Black.copy(alpha = 0.94f))
                .onSizeChanged { containerSize = it },
        ) {
            Image(
                bitmap = displayBitmap.asImageBitmap(),
                contentDescription = title,
                contentScale = ContentScale.Fit,
                modifier = Modifier
                    .fillMaxSize()
                    .graphicsLayer(
                        scaleX = scale,
                        scaleY = scale,
                        translationX = offset.x,
                        translationY = offset.y,
                    )
                    .imageZoomGestures(
                        scale = scale,
                        offset = offset,
                        containerSize = containerSize,
                        yieldSingleFingerWhenUnzoomed = false,
                        onTransform = { nextScale, nextOffset ->
                            scale = nextScale
                            offset = nextOffset
                        },
                    ),
            )
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .align(Alignment.TopCenter)
                    .padding(horizontal = 12.dp, vertical = 20.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                IconButton(onClick = onDismiss) {
                    BloomArtIcon("close", size = 22.dp, tint = Color.White)
                }
                Text(
                    text = title,
                    color = Color.White,
                    style = MaterialTheme.typography.titleMedium,
                    modifier = Modifier.weight(1f),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (onDownload != null) {
                    IconButton(onClick = onDownload) {
                        Icon(Icons.Rounded.Download, contentDescription = UiText.download, tint = Color.White)
                    }
                }
            }
        }
    }
}

internal fun copyToClipboard(context: Context, label: String, text: String) {
    val cm = context.getSystemService(ClipboardManager::class.java)
    cm?.setPrimaryClip(ClipData.newPlainText(label, text))
}

internal fun openExternalUrl(context: Context, url: String) {
    val uri = runCatching { Uri.parse(url) }.getOrNull() ?: return
    if (uri.scheme !in setOf("http", "https")) return
    runCatching {
        context.startActivity(Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE))
    }.onFailure {
        Toast.makeText(context, UiText.unable_to_open_link, Toast.LENGTH_SHORT).show()
    }
}
