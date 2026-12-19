package com.arteam.node.ui.components

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.widget.Toast
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.rememberTransformableState
import androidx.compose.foundation.gestures.transformable
import androidx.compose.foundation.horizontalScroll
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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.ContentCopy
import androidx.compose.material.icons.rounded.Download
import androidx.compose.material.icons.rounded.ErrorOutline
import androidx.compose.material.icons.rounded.Functions
import androidx.compose.material.icons.rounded.Info
import androidx.compose.material.icons.rounded.Lightbulb
import androidx.compose.material.icons.rounded.PriorityHigh
import androidx.compose.material.icons.rounded.WarningAmber
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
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
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.arteam.node.data.media.ImageLoader
import com.arteam.node.ui.theme.LocalBloomColors
import com.arteam.node.ui.theme.LocalReadingSizeSp
import com.arteam.node.ui.theme.LocalSemanticColors
import kotlinx.coroutines.delay
import com.arteam.node.logic.markdown.AlertKind
import com.arteam.node.logic.markdown.MarkdownParser
import com.arteam.node.logic.markdown.MdBlock
import com.arteam.node.logic.markdown.MdInline
import com.arteam.node.logic.markdown.SyntaxHighlighter
import com.arteam.node.logic.markdown.TableAlign

@Composable
internal fun MarkdownView(
    markdown: String,
    modifier: Modifier = Modifier,
    imageLoader: ImageLoader? = null,
    onOpenFile: ((String) -> Unit)? = null,
    onDownloadUrl: ((String, String?) -> Unit)? = null,
    selectable: Boolean = true,
) {
    val blocks = remember(markdown) { MarkdownParser.parse(markdown) }
    val content: @Composable () -> Unit = {
        Column(
            modifier = modifier.fillMaxWidth(),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            blocks.forEach { block ->
                MarkdownBlockView(
                    block = block,
                    imageLoader = imageLoader,
                    onOpenFile = onOpenFile,
                    onDownloadUrl = onDownloadUrl,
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
) {
    val context = LocalContext.current
    when (block) {
        is MdBlock.Heading -> {
            val style = when (block.level) {
                1 -> MaterialTheme.typography.headlineSmall.copy(fontWeight = FontWeight.Bold)
                2 -> MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.SemiBold)
                3 -> MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold)
                4 -> MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold)
                else -> MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight.SemiBold)
            }
            Column(Modifier.padding(top = if (block.level <= 2) 6.dp else 2.dp)) {
                Text(
                    text = buildInlineText(block.inlines, onOpenFile, context),
                    style = style,
                    color = MaterialTheme.colorScheme.onSurface,
                )
                if (block.level <= 2) {
                    HorizontalDivider(
                        modifier = Modifier.padding(top = 4.dp),
                        color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.6f),
                    )
                }
            }
        }
        is MdBlock.Paragraph -> {
            val standaloneImg = block.inlines.singleOrNull() as? MdInline.Image
            if (standaloneImg != null) {
                MarkdownImageCard(standaloneImg.alt, standaloneImg.url, imageLoader, onDownloadUrl)
            } else {
                Text(
                    text = buildInlineText(block.inlines, onOpenFile, context),
                    style = MaterialTheme.typography.bodyLarge,
                    color = LocalContentColor.current,
                )
            }
        }
        is MdBlock.CodeBlock -> CodeBlockCard(block)
        is MdBlock.MathBlock -> MathBlockCard(block.latex)
        is MdBlock.BlockQuote -> BlockQuoteCard(block, imageLoader, onOpenFile, onDownloadUrl)
        is MdBlock.ListBlock -> ListBlockView(block, imageLoader, onOpenFile, onDownloadUrl)
        is MdBlock.Table -> TableCard(block, onOpenFile)
        is MdBlock.StandaloneImage -> MarkdownImageCard(block.alt, block.url, imageLoader, onDownloadUrl)
        MdBlock.ThematicBreak -> HorizontalDivider(
            modifier = Modifier.padding(vertical = 4.dp),
            color = MaterialTheme.colorScheme.outlineVariant,
        )
    }
}

@Composable
private fun buildInlineText(
    inlines: List<MdInline>,
    onOpenFile: ((String) -> Unit)?,
    context: Context,
): AnnotatedString {
    val primary = MaterialTheme.colorScheme.primary
    val onSurfaceVariant = MaterialTheme.colorScheme.onSurfaceVariant
    val semantic = LocalSemanticColors.current
    val readingSize = LocalReadingSizeSp.current
    return remember(inlines, primary, onSurfaceVariant, semantic, readingSize, onOpenFile) {
        buildAnnotatedString {
            appendInlines(
                inlines = inlines,
                primary = primary,
                inlineCodeBg = semantic.inlineCodeBackground,
                inlineCodeFg = primary,
                mathFg = semantic.importantAccent,
                muted = onSurfaceVariant,
                codeFontSp = (readingSize * 0.88f),
                onOpenFile = onOpenFile,
                onOpenUrl = { url -> openExternalUrl(context, url) },
            )
        }
    }
}

private fun AnnotatedString.Builder.appendInlines(
    inlines: List<MdInline>,
    primary: Color,
    inlineCodeBg: Color,
    inlineCodeFg: Color,
    mathFg: Color,
    muted: Color,
    codeFontSp: Float,
    onOpenFile: ((String) -> Unit)?,
    onOpenUrl: (String) -> Unit,
) {
    for (node in inlines) {
        when (node) {
            is MdInline.Text -> append(node.text)
            is MdInline.Strong -> withStyle(SpanStyle(fontWeight = FontWeight.Bold)) {
                appendInlines(node.children, primary, inlineCodeBg, inlineCodeFg, mathFg, muted, codeFontSp, onOpenFile, onOpenUrl)
            }
            is MdInline.Emphasis -> withStyle(SpanStyle(fontStyle = FontStyle.Italic)) {
                appendInlines(node.children, primary, inlineCodeBg, inlineCodeFg, mathFg, muted, codeFontSp, onOpenFile, onOpenUrl)
            }
            is MdInline.Strike -> withStyle(SpanStyle(textDecoration = TextDecoration.LineThrough, color = muted)) {
                appendInlines(node.children, primary, inlineCodeBg, inlineCodeFg, mathFg, muted, codeFontSp, onOpenFile, onOpenUrl)
            }
            is MdInline.Code -> {
                val style = SpanStyle(
                    fontFamily = FontFamily.Monospace,
                    fontSize = codeFontSp.sp,
                    background = inlineCodeBg,
                    color = if (node.fileRef != null && onOpenFile != null) inlineCodeFg else Color.Unspecified,
                    textDecoration = if (node.fileRef != null && onOpenFile != null) TextDecoration.Underline else TextDecoration.None,
                )
                val ref = node.fileRef
                if (ref != null && onOpenFile != null) {
                    withLink(
                        LinkAnnotation.Clickable(
                            tag = "file:$ref",
                            styles = TextLinkStyles(style = style),
                            linkInteractionListener = { onOpenFile(ref) },
                        ),
                    ) { append(" ${node.code} ") }
                } else {
                    withStyle(style) { append(" ${node.code} ") }
                }
            }
            is MdInline.Math -> withStyle(
                SpanStyle(
                    fontFamily = FontFamily.Serif,
                    fontStyle = FontStyle.Italic,
                    color = mathFg,
                    background = inlineCodeBg.copy(alpha = 0.6f),
                ),
            ) { append(" ${node.latex} ") }
            is MdInline.Link -> {
                val style = SpanStyle(color = primary, textDecoration = TextDecoration.Underline)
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
                            appendInlines(node.children, primary, inlineCodeBg, inlineCodeFg, mathFg, muted, codeFontSp, onOpenFile, onOpenUrl)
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
                            appendInlines(node.children, primary, inlineCodeBg, inlineCodeFg, mathFg, muted, codeFontSp, onOpenFile, onOpenUrl)
                        }
                    }
                    else -> withStyle(style) {
                        appendInlines(node.children, primary, inlineCodeBg, inlineCodeFg, mathFg, muted, codeFontSp, onOpenFile, onOpenUrl)
                    }
                }
            }
            is MdInline.Image -> {
                withStyle(SpanStyle(color = muted, fontStyle = FontStyle.Italic)) {
                    append("[图片: ${node.alt.ifBlank { node.url }}]")
                }
            }
            MdInline.HardBreak -> append('\n')
        }
    }
}

@Composable
private fun CodeBlockCard(block: MdBlock.CodeBlock) {
    val context = LocalContext.current
    val bloom = LocalBloomColors.current
    val semantic = LocalSemanticColors.current
    val readingSize = LocalReadingSizeSp.current
    var copied by remember { mutableStateOf(false) }
    val highlighted = remember(block.code, block.language, semantic.isDark) {
        SyntaxHighlighter.highlight(block.code, block.language, semantic.isDark)
    }

    LaunchedEffect(copied) {
        if (copied) {
            delay(1500)
            copied = false
        }
    }

    Surface(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(20.dp),
        color = bloom.soft,
    ) {
        Column {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(start = 14.dp, end = 8.dp, top = 7.dp, bottom = 2.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = block.language.ifBlank { "text" }.lowercase(),
                    style = MaterialTheme.typography.labelSmall,
                    fontFamily = FontFamily.Monospace,
                    color = bloom.mute,
                    modifier = Modifier.weight(1f),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (!block.closed) {
                    CircularProgressIndicator(
                        modifier = Modifier.size(12.dp).padding(end = 6.dp),
                        strokeWidth = 1.6.dp,
                        color = bloom.accent,
                    )
                }
                Surface(
                    onClick = {
                        copyToClipboard(context, "代码", block.code)
                        copied = true
                    },
                    shape = RoundedCornerShape(14.dp),
                    color = if (copied) bloom.sel else bloom.pane,
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        Icon(
                            if (copied) Icons.Rounded.Check else Icons.Rounded.ContentCopy,
                            contentDescription = if (copied) "已复制" else "复制代码",
                            tint = if (copied) bloom.selink else bloom.dim,
                            modifier = Modifier.size(14.dp),
                        )
                        Text(
                            if (copied) "已复制" else "复制",
                            style = MaterialTheme.typography.labelSmall,
                            color = if (copied) bloom.selink else bloom.dim,
                        )
                    }
                }
            }
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState())
                    .padding(start = 14.dp, end = 14.dp, top = 4.dp, bottom = 12.dp),
            ) {
                Text(
                    text = highlighted,
                    fontFamily = FontFamily.Monospace,
                    fontSize = (readingSize * 0.84f).sp,
                    lineHeight = (readingSize * 1.32f).sp,
                    softWrap = false,
                )
            }
        }
    }
}

@Composable
private fun MathBlockCard(latex: String) {
    val context = LocalContext.current
    val semantic = LocalSemanticColors.current
    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .border(1.dp, semantic.importantAccent.copy(alpha = 0.3f), MaterialTheme.shapes.small),
        shape = MaterialTheme.shapes.small,
        color = semantic.importantBg.copy(alpha = 0.55f),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(
                Icons.Rounded.Functions,
                contentDescription = "公式",
                tint = semantic.importantAccent,
                modifier = Modifier.size(18.dp),
            )
            Spacer(Modifier.width(8.dp))
            Box(
                modifier = Modifier
                    .weight(1f)
                    .horizontalScroll(rememberScrollState()),
            ) {
                Text(
                    text = latex,
                    fontFamily = FontFamily.Serif,
                    fontStyle = FontStyle.Italic,
                    color = MaterialTheme.colorScheme.onSurface,
                    softWrap = false,
                )
            }
            IconButton(
                onClick = {
                    copyToClipboard(context, "LaTeX 公式", latex)
                    Toast.makeText(context, "已复制 LaTeX", Toast.LENGTH_SHORT).show()
                },
                modifier = Modifier.size(32.dp),
            ) {
                Icon(Icons.Rounded.ContentCopy, contentDescription = "复制公式", modifier = Modifier.size(15.dp))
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
) {
    val semantic = LocalSemanticColors.current
    val (accent, bg, icon) = when (block.alert) {
        AlertKind.NOTE -> Triple(semantic.noteAccent, semantic.noteBg, Icons.Rounded.Info)
        AlertKind.TIP -> Triple(semantic.tipAccent, semantic.tipBg, Icons.Rounded.Lightbulb)
        AlertKind.IMPORTANT -> Triple(semantic.importantAccent, semantic.importantBg, Icons.Rounded.PriorityHigh)
        AlertKind.WARNING -> Triple(semantic.warningAccent, semantic.warningBg, Icons.Rounded.WarningAmber)
        AlertKind.CAUTION -> Triple(semantic.cautionAccent, semantic.cautionBg, Icons.Rounded.ErrorOutline)
        null -> Triple(MaterialTheme.colorScheme.outline, MaterialTheme.colorScheme.surfaceContainerHigh.copy(alpha = 0.55f), null)
    }

    Surface(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(topStart = 4.dp, bottomStart = 4.dp, topEnd = 12.dp, bottomEnd = 12.dp),
        color = bg,
    ) {
        Row(modifier = Modifier.height(IntrinsicSize.Min)) {
            Box(
                modifier = Modifier
                    .width(4.dp)
                    .fillMaxHeight()
                    .background(accent),
            )
            Column(
                modifier = Modifier
                    .weight(1f)
                    .padding(horizontal = 12.dp, vertical = 10.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                if (block.alert != null && icon != null) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Icon(icon, contentDescription = null, tint = accent, modifier = Modifier.size(16.dp))
                        Spacer(Modifier.width(6.dp))
                        Text(
                            text = block.alert.label,
                            style = MaterialTheme.typography.labelLarge,
                            fontWeight = FontWeight.SemiBold,
                            color = accent,
                        )
                    }
                }
                block.blocks.forEach { inner ->
                    MarkdownBlockView(inner, imageLoader, onOpenFile, onDownloadUrl)
                }
            }
        }
    }
}

@Composable
private fun ListBlockView(
    block: MdBlock.ListBlock,
    imageLoader: ImageLoader?,
    onOpenFile: ((String) -> Unit)?,
    onDownloadUrl: ((String, String?) -> Unit)?,
) {
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        block.items.forEachIndexed { idx, item ->
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.Top,
            ) {
                when {
                    item.checked != null -> {
                        Checkbox(
                            checked = item.checked,
                            onCheckedChange = null,
                            modifier = Modifier.padding(end = 6.dp, top = 2.dp).size(20.dp),
                        )
                    }
                    block.ordered -> {
                        Text(
                            text = "${item.number ?: (block.startNumber + idx)}.",
                            style = MaterialTheme.typography.bodyLarge,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.widthIn(min = 24.dp).padding(end = 6.dp),
                        )
                    }
                    else -> {
                        Text(
                            text = "•",
                            style = MaterialTheme.typography.bodyLarge,
                            color = MaterialTheme.colorScheme.primary,
                            fontWeight = FontWeight.Bold,
                            modifier = Modifier.widthIn(min = 18.dp).padding(end = 6.dp),
                        )
                    }
                }
                Column(
                    modifier = Modifier.weight(1f),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    item.children.forEach { child ->
                        MarkdownBlockView(child, imageLoader, onOpenFile, onDownloadUrl)
                    }
                }
            }
        }
    }
}

@Composable
private fun TableCard(block: MdBlock.Table, onOpenFile: ((String) -> Unit)?) {
    val context = LocalContext.current
    val outline = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.7f)
    val headerBg = MaterialTheme.colorScheme.surfaceContainerHigh
    val stripeBg = MaterialTheme.colorScheme.surfaceContainerLow.copy(alpha = 0.65f)
    val colCount = block.headers.size
    if (colCount == 0) return

    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .border(1.dp, outline, MaterialTheme.shapes.small),
        shape = MaterialTheme.shapes.small,
        color = MaterialTheme.colorScheme.surfaceContainerLowest,
    ) {
        Box(modifier = Modifier.horizontalScroll(rememberScrollState())) {
            Column {
                // Header
                Row(modifier = Modifier.background(headerBg)) {
                    for (c in 0 until colCount) {
                        val align = when (block.alignments.getOrNull(c) ?: TableAlign.START) {
                            TableAlign.START -> TextAlign.Start
                            TableAlign.CENTER -> TextAlign.Center
                            TableAlign.END -> TextAlign.End
                        }
                        Box(
                            modifier = Modifier
                                .widthIn(min = 84.dp, max = 260.dp)
                                .padding(horizontal = 12.dp, vertical = 9.dp),
                        ) {
                            Text(
                                text = buildInlineText(block.headers[c], onOpenFile, context),
                                style = MaterialTheme.typography.labelLarge,
                                fontWeight = FontWeight.SemiBold,
                                color = MaterialTheme.colorScheme.onSurface,
                                textAlign = align,
                            )
                        }
                    }
                }
                HorizontalDivider(color = outline)
                // Rows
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
                                    .widthIn(min = 84.dp, max = 260.dp)
                                    .padding(horizontal = 12.dp, vertical = 8.dp),
                            ) {
                                Text(
                                    text = buildInlineText(row.getOrElse(c) { emptyList() }, onOpenFile, context),
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = MaterialTheme.colorScheme.onSurface,
                                    textAlign = align,
                                )
                            }
                        }
                    }
                    if (rowIndex < block.rows.lastIndex) {
                        HorizontalDivider(color = outline.copy(alpha = 0.5f))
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
) {
    var bitmap by remember(url) { mutableStateOf<Bitmap?>(null) }
    var loading by remember(url) { mutableStateOf(imageLoader != null) }
    var zoomed by remember { mutableStateOf(false) }

    if (imageLoader != null) {
        LaunchedEffect(url) {
            loading = true
            bitmap = imageLoader.load(url, maxDimPx = 1280)
            loading = false
        }
    }

    Surface(
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surfaceContainer,
        modifier = Modifier
            .fillMaxWidth()
            .clip(MaterialTheme.shapes.medium)
            .clickable(enabled = bitmap != null) { zoomed = true },
    ) {
        when {
            bitmap != null -> {
                Box {
                    Image(
                        bitmap = bitmap!!.asImageBitmap(),
                        contentDescription = alt.ifBlank { "图片" },
                        contentScale = ContentScale.Fit,
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(max = 360.dp),
                    )
                    if (onDownloadUrl != null && imageLoader != null) {
                        FilledTonalIconButton(
                            onClick = { onDownloadUrl(imageLoader.resolveUrl(url), alt.ifBlank { null }) },
                            modifier = Modifier
                                .align(Alignment.BottomEnd)
                                .padding(8.dp)
                                .size(34.dp),
                        ) {
                            Icon(Icons.Rounded.Download, contentDescription = "保存到下载", modifier = Modifier.size(18.dp))
                        }
                    }
                }
            }
            loading -> {
                Box(Modifier.fillMaxWidth().height(120.dp), contentAlignment = Alignment.Center) {
                    CircularProgressIndicator(strokeWidth = 2.dp, modifier = Modifier.size(24.dp))
                }
            }
            else -> {
                Row(
                    modifier = Modifier.padding(12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = alt.ifBlank { url },
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.weight(1f),
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (onDownloadUrl != null && imageLoader != null) {
                        IconButton(onClick = { onDownloadUrl(imageLoader.resolveUrl(url), alt.ifBlank { null }) }) {
                            Icon(Icons.Rounded.Download, contentDescription = "下载图片", modifier = Modifier.size(18.dp))
                        }
                    }
                }
            }
        }
    }

    if (zoomed && bitmap != null) {
        ImageLightboxDialog(
            bitmap = bitmap!!,
            title = alt.ifBlank { "图片预览" },
            onDownload = if (onDownloadUrl != null && imageLoader != null) {
                { onDownloadUrl(imageLoader.resolveUrl(url), alt.ifBlank { null }) }
            } else null,
            onDismiss = { zoomed = false },
        )
    }
}

@Composable
internal fun ImageLightboxDialog(
    bitmap: Bitmap,
    title: String,
    onDownload: (() -> Unit)?,
    onDismiss: () -> Unit,
) {
    var scale by remember { mutableFloatStateOf(1f) }
    var offset by remember { mutableStateOf(Offset.Zero) }
    val transform = rememberTransformableState { zoomChange, panChange, _ ->
        scale = (scale * zoomChange).coerceIn(1f, 5f)
        offset = if (scale > 1f) offset + panChange else Offset.Zero
    }

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false),
    ) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(Color.Black.copy(alpha = 0.94f)),
        ) {
            Image(
                bitmap = bitmap.asImageBitmap(),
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
                    .transformable(transform),
            )
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .align(Alignment.TopCenter)
                    .padding(horizontal = 12.dp, vertical = 20.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                IconButton(onClick = onDismiss) {
                    Icon(Icons.Rounded.Close, contentDescription = "关闭", tint = Color.White)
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
                        Icon(Icons.Rounded.Download, contentDescription = "下载", tint = Color.White)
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
        Toast.makeText(context, "无法打开链接", Toast.LENGTH_SHORT).show()
    }
}
