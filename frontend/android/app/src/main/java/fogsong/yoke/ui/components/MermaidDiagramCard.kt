package fogsong.yoke.ui.components

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.rememberTransformableState
import androidx.compose.foundation.gestures.transformable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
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
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Fill
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.TextMeasurer
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import fogsong.yoke.core.UiText
import fogsong.yoke.logic.markdown.FlowDirection
import fogsong.yoke.logic.markdown.FlowPoint
import fogsong.yoke.logic.markdown.LayoutFlowEdge
import fogsong.yoke.logic.markdown.LayoutFlowNode
import fogsong.yoke.logic.markdown.MdBlock
import fogsong.yoke.logic.markdown.MermaidDiagramKind
import fogsong.yoke.logic.markdown.MermaidEdgeStyle
import fogsong.yoke.logic.markdown.MermaidFlowParser
import fogsong.yoke.logic.markdown.MermaidLayout
import fogsong.yoke.logic.markdown.MermaidNodeShape
import fogsong.yoke.logic.markdown.SyntaxHighlighter
import fogsong.yoke.ui.theme.BloomColors
import fogsong.yoke.ui.theme.BloomShape
import fogsong.yoke.ui.theme.LocalBloomColors
import fogsong.yoke.ui.theme.LocalReadingSizeSp
import kotlinx.coroutines.delay
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.min
import kotlin.math.sin

@Composable
internal fun MermaidDiagramCard(
    block: MdBlock.CodeBlock,
    onHoldCopy: ((String) -> Unit)? = null,
    onDoubleClick: (() -> Unit)? = null,
) {
    val parsed = remember(block.code) { MermaidFlowParser.parse(block.code) }
    if (parsed == null) {
        BloomCodeBlockCard(block, onHoldCopy = onHoldCopy, onDoubleClick = onDoubleClick)
        return
    }

    val context = LocalContext.current
    val bloom = LocalBloomColors.current
    val readingSize = LocalReadingSizeSp.current
    val density = LocalDensity.current
    val textMeasurer = rememberTextMeasurer()

    var showSource by remember(block.code) { mutableStateOf(false) }
    var expanded by remember(block.code) { mutableStateOf(false) }
    var copied by remember { mutableStateOf(false) }
    LaunchedEffect(copied) {
        if (copied) {
            delay(1500)
            copied = false
        }
    }

    val titleSp = 12.5f
    val detailSp = 11.2f
    val edgeSp = 10.5f
    val titleStyle = remember(titleSp) {
        TextStyle(fontSize = titleSp.sp, fontWeight = FontWeight.SemiBold, lineHeight = (titleSp * 1.38f).sp)
    }
    val detailStyle = remember(detailSp) {
        TextStyle(fontSize = detailSp.sp, fontWeight = FontWeight.Normal, lineHeight = (detailSp * 1.38f).sp)
    }
    val edgeStyle = remember(edgeSp) {
        TextStyle(fontSize = edgeSp.sp, fontWeight = FontWeight.Medium, lineHeight = (edgeSp * 1.35f).sp)
    }
    val subgraphStyle = remember {
        TextStyle(fontSize = 10.5.sp, fontWeight = FontWeight.SemiBold)
    }

    val titleLabel = if (parsed.kind == MermaidDiagramKind.STATE) {
        UiText.state_diagram_label
    } else {
        "${UiText.flowchart_label} · ${parsed.direction.name}"
    }

    val copyAction: () -> Unit = {
        val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        cm.setPrimaryClip(ClipData.newPlainText(UiText.code, block.code))
        copied = true
        onHoldCopy?.invoke(UiText.copied_label)
    }

    val shape = BloomShape(18.dp)
    Surface(
        modifier = Modifier.fillMaxWidth(),
        shape = shape,
        color = bloom.soft,
    ) {
        Column(Modifier.fillMaxWidth()) {
            // Header bar: Diagram title + Diagram/Source pill + Expand + Copy
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 12.dp, vertical = 7.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Text(
                    text = titleLabel,
                    fontFamily = FontFamily.Monospace,
                    fontSize = 11.sp,
                    fontWeight = FontWeight.Medium,
                    color = bloom.mute,
                    modifier = Modifier.weight(1f),
                )
                Surface(
                    onClick = { showSource = !showSource },
                    shape = BloomShape(12.dp),
                    color = bloom.pane,
                ) {
                    Text(
                        text = if (showSource) UiText.diagram_label else UiText.source_label,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Medium,
                        color = bloom.strong,
                        modifier = Modifier.padding(horizontal = 9.dp, vertical = 4.dp),
                    )
                }
                if (!showSource) {
                    Surface(
                        onClick = { expanded = true },
                        shape = BloomShape(12.dp),
                        color = bloom.pane,
                    ) {
                        Text(
                            text = UiText.expand_label,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.Medium,
                            color = bloom.strong,
                            modifier = Modifier.padding(horizontal = 9.dp, vertical = 4.dp),
                        )
                    }
                }
                Surface(
                    onClick = copyAction,
                    shape = BloomShape(12.dp),
                    color = if (copied) bloom.sel else bloom.pane,
                ) {
                    Text(
                        text = if (copied) UiText.copied_label else UiText.copy,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = if (copied) bloom.selink else bloom.strong,
                        modifier = Modifier.padding(horizontal = 9.dp, vertical = 4.dp),
                    )
                }
            }
            HorizontalDivider(color = bloom.rule.copy(alpha = 0.65f))

            if (showSource) {
                val highlighted = remember(block.code, bloom.isDark, bloom.ink) {
                    SyntaxHighlighter.highlight(
                        code = block.code,
                        language = block.language.ifBlank { "mermaid" },
                        isDark = bloom.isDark,
                        plainColor = if (bloom.isDark) null else bloom.ink,
                    )
                }
                Box(Modifier.fillMaxWidth().padding(12.dp)) {
                    Text(
                        text = highlighted,
                        fontFamily = FontFamily.Monospace,
                        fontSize = (readingSize * 0.84f).sp,
                        lineHeight = (readingSize * 1.4f).sp,
                    )
                }
            } else {
                BoxWithConstraints(Modifier.fillMaxWidth()) {
                    val availDp = maxWidth.value.coerceAtLeast(260f)
                    val layout = remember(parsed, availDp, density.density, density.fontScale) {
                        val maxTextDp = (availDp - 64f).coerceIn(190f, 320f)
                        MermaidFlowParser.layout(
                            parsed = parsed,
                            maxNodeTextWidth = maxTextDp,
                            titleSize = titleSp,
                            detailSize = detailSp,
                            edgeLabelSize = edgeSp,
                            measure = { text, size, bold ->
                                val st = when {
                                    size <= edgeSp + 0.1f -> edgeStyle
                                    bold -> titleStyle
                                    else -> detailStyle
                                }
                                with(density) {
                                    textMeasurer.measure(text, style = st, maxLines = 1).size.width.toDp().value + 2f
                                }
                            },
                        )
                    }

                    val fitScale = if (layout.width > availDp) {
                        (availDp / layout.width).coerceAtLeast(0.72f)
                    } else 1f
                    val drawWidthDp = (layout.width * fitScale).dp
                    val drawHeightDp = (layout.height * fitScale).dp
                    val hScroll = rememberScrollState()

                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .horizontalScroll(hScroll)
                            .clickable { expanded = true }
                            .padding(vertical = 8.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        MermaidDiagramCanvas(
                            layout = layout,
                            scale = fitScale,
                            bloom = bloom,
                            textMeasurer = textMeasurer,
                            titleStyle = titleStyle,
                            detailStyle = detailStyle,
                            edgeStyle = edgeStyle,
                            subgraphStyle = subgraphStyle,
                            modifier = Modifier.size(drawWidthDp, drawHeightDp),
                        )
                    }

                    if (expanded) {
                        MermaidFullscreenDialog(
                            title = titleLabel,
                            layout = layout,
                            bloom = bloom,
                            textMeasurer = textMeasurer,
                            titleStyle = titleStyle,
                            detailStyle = detailStyle,
                            edgeStyle = edgeStyle,
                            subgraphStyle = subgraphStyle,
                            onCopy = copyAction,
                            copied = copied,
                            onDismiss = { expanded = false },
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun MermaidDiagramCanvas(
    layout: MermaidLayout,
    scale: Float,
    bloom: BloomColors,
    textMeasurer: TextMeasurer,
    titleStyle: TextStyle,
    detailStyle: TextStyle,
    edgeStyle: TextStyle,
    subgraphStyle: TextStyle,
    modifier: Modifier = Modifier,
) {
    val nodeFill = bloom.pane
    val diamondFill = bloom.mix(bloom.accent, bloom.pane, if (bloom.isDark) 0.10f else 0.06f)
    val nodeStroke = bloom.mix(bloom.ink, bloom.rule, 0.28f)
    val diamondStroke = bloom.mix(bloom.accent, bloom.ink, 0.45f)
    val edgeStroke = bloom.dim
    val thickStroke = bloom.ink
    val pillFill = bloom.pane
    val pillStroke = bloom.rule
    val subFill = bloom.mix(bloom.soft, bloom.bg, 0.55f)
    val subStroke = bloom.rule
    val titleColor = bloom.ink
    val detailColor = bloom.dim
    val horizontal = layout.direction == FlowDirection.LR || layout.direction == FlowDirection.RL

    Canvas(modifier = modifier) {
        val unitPx = density * scale

        fun px(v: Float) = v * unitPx

        // 1. Subgraphs
        val dashedSub = PathEffect.dashPathEffect(floatArrayOf(px(4f), px(3f)), 0f)
        for (sg in layout.subgraphs) {
            drawRoundRect(
                color = subFill,
                topLeft = Offset(px(sg.x), px(sg.y)),
                size = Size(px(sg.width), px(sg.height)),
                cornerRadius = CornerRadius(px(10f), px(10f)),
            )
            drawRoundRect(
                color = subStroke,
                topLeft = Offset(px(sg.x), px(sg.y)),
                size = Size(px(sg.width), px(sg.height)),
                cornerRadius = CornerRadius(px(10f), px(10f)),
                style = Stroke(width = px(1f), pathEffect = dashedSub),
            )
            val tm = textMeasurer.measure(
                text = sg.subgraph.title,
                style = subgraphStyle.copy(fontSize = (10.5f * scale).sp, color = detailColor),
                maxLines = 1,
            )
            drawText(tm, topLeft = Offset(px(sg.x + 10f), px(sg.y + 6f)))
        }

        // 2. Edges
        val dottedEdge = PathEffect.dashPathEffect(floatArrayOf(px(4f), px(4f)), 0f)
        for (edge in layout.edges) {
            if (edge.points.size < 2) continue
            val path = buildEdgePath(edge, horizontal, ::px)
            val color = if (edge.edge.style == MermaidEdgeStyle.THICK) thickStroke else edgeStroke
            val strokeW = if (edge.edge.style == MermaidEdgeStyle.THICK) px(2.1f) else px(1.35f)
            drawPath(
                path = path,
                color = color,
                style = Stroke(
                    width = strokeW,
                    cap = StrokeCap.Round,
                    join = StrokeJoin.Round,
                    pathEffect = if (edge.edge.style == MermaidEdgeStyle.DOTTED) dottedEdge else null,
                ),
            )
            if (edge.edge.arrowEnd) {
                val tip = edge.points.last()
                val prev = edge.points[edge.points.lastIndex - 1]
                val angle = arrowEndAngle(prev, tip, horizontal, edge.isBackEdge)
                drawArrowHead(Offset(px(tip.x), px(tip.y)), angle, px(7.5f), color)
            }
            if (edge.edge.arrowStart) {
                val tip = edge.points.first()
                val next = edge.points[1]
                val angle = arrowStartAngle(tip, next, horizontal, edge.isBackEdge, edge.sideExit)
                drawArrowHead(Offset(px(tip.x), px(tip.y)), angle, px(7.5f), color)
            }
        }

        // 3. Nodes
        for (item in layout.nodes) {
            drawMermaidNode(
                item = item,
                px = ::px,
                nodeFill = nodeFill,
                diamondFill = diamondFill,
                nodeStroke = nodeStroke,
                diamondStroke = diamondStroke,
                dotColor = titleColor,
                bgColor = bloom.soft,
            )
            if (item.lines.isNotEmpty()) {
                val lineHeightPx = px(12.5f * 1.46f)
                val totalH = item.lines.size * lineHeightPx
                var curY = px(item.y) - totalH / 2f
                item.lines.forEachIndexed { idx, line ->
                    val st = (if (idx == 0) titleStyle else detailStyle).copy(
                        fontSize = ((if (idx == 0) 12.5f else 11.2f) * scale).sp,
                        color = if (idx == 0) titleColor else detailColor,
                    )
                    val measured = textMeasurer.measure(line, style = st, maxLines = 1)
                    val topY = curY + (lineHeightPx - measured.size.height) / 2f
                    drawText(
                        textLayoutResult = measured,
                        topLeft = Offset(px(item.x) - measured.size.width / 2f, topY),
                    )
                    curY += lineHeightPx
                }
            }
        }

        // 4. Edge label pills
        for (edge in layout.edges) {
            val pos = edge.labelPos ?: continue
            val lines = edge.labelLines ?: continue
            if (lines.isEmpty()) continue
            val w = px(edge.labelWidth)
            val h = px(edge.labelHeight)
            val left = px(pos.x) - w / 2f
            val top = px(pos.y) - h / 2f
            drawRoundRect(
                color = pillFill,
                topLeft = Offset(left, top),
                size = Size(w, h),
                cornerRadius = CornerRadius(h / 2f, h / 2f),
            )
            drawRoundRect(
                color = pillStroke,
                topLeft = Offset(left, top),
                size = Size(w, h),
                cornerRadius = CornerRadius(h / 2f, h / 2f),
                style = Stroke(width = px(1f)),
            )
            val lh = px(10.5f * 1.38f)
            var curY = px(pos.y) - (lines.size * lh) / 2f
            for (line in lines) {
                val st = edgeStyle.copy(fontSize = (10.5f * scale).sp, color = detailColor)
                val measured = textMeasurer.measure(line, style = st, maxLines = 1)
                drawText(
                    textLayoutResult = measured,
                    topLeft = Offset(
                        px(pos.x) - measured.size.width / 2f,
                        curY + (lh - measured.size.height) / 2f,
                    ),
                )
                curY += lh
            }
        }
    }
}

private fun buildEdgePath(edge: LayoutFlowEdge, horizontal: Boolean, px: (Float) -> Float): Path {
    val pts = edge.points
    val path = Path()
    path.moveTo(px(pts[0].x), px(pts[0].y))
    if (edge.isBackEdge && pts.size == 4) {
        val radius = px(14f)
        for (i in 1 until pts.lastIndex) {
            val prev = Offset(px(pts[i - 1].x), px(pts[i - 1].y))
            val curr = Offset(px(pts[i].x), px(pts[i].y))
            val next = Offset(px(pts[i + 1].x), px(pts[i + 1].y))
            val v1 = prev - curr
            val v2 = next - curr
            val l1 = hypot(v1.x, v1.y)
            val l2 = hypot(v2.x, v2.y)
            val r = min(radius, min(l1 / 2f, l2 / 2f))
            if (r < 1f) {
                path.lineTo(curr.x, curr.y)
            } else {
                val p1 = Offset(curr.x + v1.x / l1 * r, curr.y + v1.y / l1 * r)
                val p2 = Offset(curr.x + v2.x / l2 * r, curr.y + v2.y / l2 * r)
                path.lineTo(p1.x, p1.y)
                path.quadraticTo(curr.x, curr.y, p2.x, p2.y)
            }
        }
        path.lineTo(px(pts.last().x), px(pts.last().y))
        return path
    }
    if (pts.size == 2) {
        val a = pts[0]
        val b = pts[1]
        if (edge.sideExit == 0 && (abs(a.x - b.x) < 1f || abs(a.y - b.y) < 1f)) {
            path.lineTo(px(b.x), px(b.y))
        } else if (!horizontal) {
            val dy = (b.y - a.y) * 0.5f
            val c1x = if (edge.sideExit != 0) {
                if (abs(b.x - a.x) >= 22f) b.x else a.x + edge.sideExit * 24f
            } else a.x
            val c1y = if (edge.sideExit != 0) a.y else a.y + dy
            path.cubicTo(px(c1x), px(c1y), px(b.x), px(b.y - dy), px(b.x), px(b.y))
        } else {
            val dx = (b.x - a.x) * 0.5f
            val c1x = if (edge.sideExit != 0) a.x else a.x + dx
            val c1y = if (edge.sideExit != 0) {
                if (abs(b.y - a.y) >= 22f) b.y else a.y + edge.sideExit * 24f
            } else a.y
            path.cubicTo(px(c1x), px(c1y), px(b.x - dx), px(b.y), px(b.x), px(b.y))
        }
        return path
    }
    for (i in 0 until pts.lastIndex) {
        val a = pts[i]
        val b = pts[i + 1]
        if (!horizontal) {
            val dy = (b.y - a.y) * 0.55f
            val c1x = if (i == 0 && abs(b.x - a.x) > 20f) b.x else a.x
            val c1y = if (i == 0 && abs(b.x - a.x) > 20f) a.y else a.y + dy
            path.cubicTo(px(c1x), px(c1y), px(b.x), px(b.y - dy), px(b.x), px(b.y))
        } else {
            val dx = (b.x - a.x) * 0.55f
            val c1x = if (i == 0 && abs(b.y - a.y) > 20f) a.x else a.x + dx
            val c1y = if (i == 0 && abs(b.y - a.y) > 20f) b.y else a.y
            path.cubicTo(px(c1x), px(c1y), px(b.x - dx), px(b.y), px(b.x), px(b.y))
        }
    }
    return path
}

private fun arrowEndAngle(prev: FlowPoint, tip: FlowPoint, horizontal: Boolean, isBackEdge: Boolean): Float {
    if (isBackEdge) return atan2(tip.y - prev.y, tip.x - prev.x)
    return if (!horizontal) {
        if (tip.y >= prev.y) (Math.PI / 2.0).toFloat() else (-Math.PI / 2.0).toFloat()
    } else {
        if (tip.x >= prev.x) 0f else Math.PI.toFloat()
    }
}

private fun arrowStartAngle(
    tip: FlowPoint,
    next: FlowPoint,
    horizontal: Boolean,
    isBackEdge: Boolean,
    sideExit: Int,
): Float {
    if (isBackEdge || sideExit != 0) return atan2(tip.y - next.y, tip.x - next.x)
    return if (!horizontal) {
        if (next.y >= tip.y) (-Math.PI / 2.0).toFloat() else (Math.PI / 2.0).toFloat()
    } else {
        if (next.x >= tip.x) Math.PI.toFloat() else 0f
    }
}

private fun DrawScope.drawArrowHead(tip: Offset, angle: Float, size: Float, color: Color) {
    val spread = 0.44f
    val p1 = Offset(tip.x - size * cos(angle - spread), tip.y - size * sin(angle - spread))
    val p2 = Offset(tip.x - size * cos(angle + spread), tip.y - size * sin(angle + spread))
    val path = Path().apply {
        moveTo(tip.x, tip.y)
        lineTo(p1.x, p1.y)
        lineTo(p2.x, p2.y)
        close()
    }
    drawPath(path, color = color, style = Fill)
}

private fun DrawScope.drawMermaidNode(
    item: LayoutFlowNode,
    px: (Float) -> Float,
    nodeFill: Color,
    diamondFill: Color,
    nodeStroke: Color,
    diamondStroke: Color,
    dotColor: Color,
    bgColor: Color,
) {
    val cx = px(item.x)
    val cy = px(item.y)
    val w = px(item.width)
    val h = px(item.height)
    val left = cx - w / 2f
    val top = cy - h / 2f
    val stroke = Stroke(width = px(1.25f), join = StrokeJoin.Round)

    when (item.node.shape) {
        MermaidNodeShape.STATE_START -> {
            drawCircle(color = dotColor, radius = w / 2f, center = Offset(cx, cy))
        }
        MermaidNodeShape.STATE_END -> {
            drawCircle(color = bgColor, radius = w / 2f, center = Offset(cx, cy))
            drawCircle(color = dotColor, radius = w / 2f, center = Offset(cx, cy), style = Stroke(px(1.5f)))
            drawCircle(color = dotColor, radius = (w / 2f - px(4f)).coerceAtLeast(px(3f)), center = Offset(cx, cy))
        }
        MermaidNodeShape.DIAMOND -> {
            val path = Path().apply {
                moveTo(cx, top)
                lineTo(left + w, cy)
                lineTo(cx, top + h)
                lineTo(left, cy)
                close()
            }
            drawPath(path, color = diamondFill, style = Fill)
            drawPath(path, color = diamondStroke, style = stroke)
        }
        MermaidNodeShape.HEXAGON -> {
            val inset = min(px(16f), w * 0.16f)
            val path = Path().apply {
                moveTo(left + inset, top)
                lineTo(left + w - inset, top)
                lineTo(left + w, cy)
                lineTo(left + w - inset, top + h)
                lineTo(left + inset, top + h)
                lineTo(left, cy)
                close()
            }
            drawPath(path, color = nodeFill, style = Fill)
            drawPath(path, color = nodeStroke, style = stroke)
        }
        MermaidNodeShape.PARALLELOGRAM -> {
            val skew = min(px(14f), w * 0.14f)
            val path = Path().apply {
                moveTo(left + skew, top)
                lineTo(left + w, top)
                lineTo(left + w - skew, top + h)
                lineTo(left, top + h)
                close()
            }
            drawPath(path, color = nodeFill, style = Fill)
            drawPath(path, color = nodeStroke, style = stroke)
        }
        MermaidNodeShape.ASYMMETRIC -> {
            val notch = min(px(12f), w * 0.12f)
            val path = Path().apply {
                moveTo(left, top)
                lineTo(left + w, top)
                lineTo(left + w, top + h)
                lineTo(left, top + h)
                lineTo(left + notch, cy)
                close()
            }
            drawPath(path, color = nodeFill, style = Fill)
            drawPath(path, color = nodeStroke, style = stroke)
        }
        MermaidNodeShape.CIRCLE -> {
            drawCircle(color = nodeFill, radius = w / 2f, center = Offset(cx, cy))
            drawCircle(color = nodeStroke, radius = w / 2f, center = Offset(cx, cy), style = stroke)
        }
        MermaidNodeShape.DOUBLE_CIRCLE -> {
            drawCircle(color = nodeFill, radius = w / 2f, center = Offset(cx, cy))
            drawCircle(color = nodeStroke, radius = w / 2f, center = Offset(cx, cy), style = stroke)
            drawCircle(color = nodeStroke, radius = (w / 2f - px(4f)).coerceAtLeast(px(4f)), center = Offset(cx, cy), style = Stroke(px(1f)))
        }
        MermaidNodeShape.STADIUM -> {
            drawRoundRect(color = nodeFill, topLeft = Offset(left, top), size = Size(w, h), cornerRadius = CornerRadius(h / 2f, h / 2f))
            drawRoundRect(color = nodeStroke, topLeft = Offset(left, top), size = Size(w, h), cornerRadius = CornerRadius(h / 2f, h / 2f), style = stroke)
        }
        MermaidNodeShape.SUBROUTINE -> {
            val r = CornerRadius(px(7f), px(7f))
            drawRoundRect(color = nodeFill, topLeft = Offset(left, top), size = Size(w, h), cornerRadius = r)
            drawRoundRect(color = nodeStroke, topLeft = Offset(left, top), size = Size(w, h), cornerRadius = r, style = stroke)
            drawLine(color = nodeStroke, start = Offset(left + px(8f), top), end = Offset(left + px(8f), top + h), strokeWidth = px(1f))
            drawLine(color = nodeStroke, start = Offset(left + w - px(8f), top), end = Offset(left + w - px(8f), top + h), strokeWidth = px(1f))
        }
        MermaidNodeShape.CYLINDER -> {
            val ry = px(7f)
            val body = Path().apply {
                addOval(Rect(left, top, left + w, top + ry * 2f))
                moveTo(left, top + ry)
                lineTo(left, top + h - ry)
                arcTo(Rect(left, top + h - ry * 2f, left + w, top + h), 180f, -180f, false)
                lineTo(left + w, top + ry)
            }
            drawPath(body, color = nodeFill, style = Fill)
            drawPath(body, color = nodeStroke, style = stroke)
            drawOval(color = nodeStroke, topLeft = Offset(left, top), size = Size(w, ry * 2f), style = Stroke(px(1f)))
        }
        MermaidNodeShape.ROUNDED -> {
            val r = CornerRadius(px(12f), px(12f))
            drawRoundRect(color = nodeFill, topLeft = Offset(left, top), size = Size(w, h), cornerRadius = r)
            drawRoundRect(color = nodeStroke, topLeft = Offset(left, top), size = Size(w, h), cornerRadius = r, style = stroke)
        }
        MermaidNodeShape.RECT -> {
            val r = CornerRadius(px(8f), px(8f))
            drawRoundRect(color = nodeFill, topLeft = Offset(left, top), size = Size(w, h), cornerRadius = r)
            drawRoundRect(color = nodeStroke, topLeft = Offset(left, top), size = Size(w, h), cornerRadius = r, style = stroke)
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun MermaidFullscreenDialog(
    title: String,
    layout: MermaidLayout,
    bloom: BloomColors,
    textMeasurer: TextMeasurer,
    titleStyle: TextStyle,
    detailStyle: TextStyle,
    edgeStyle: TextStyle,
    subgraphStyle: TextStyle,
    onCopy: () -> Unit,
    copied: Boolean,
    onDismiss: () -> Unit,
) {
    var scale by remember { mutableFloatStateOf(1f) }
    var offset by remember { mutableStateOf(Offset.Zero) }
    val transformState = rememberTransformableState { zoomChange, panChange, _ ->
        scale = (scale * zoomChange).coerceIn(0.5f, 3.5f)
        offset += panChange
    }

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false),
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .background(bloom.bg)
                .statusBarsPadding(),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 14.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    text = title,
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                    color = bloom.ink,
                    modifier = Modifier.weight(1f),
                )
                Surface(
                    onClick = { scale = 1f; offset = Offset.Zero },
                    shape = CircleShape,
                    color = bloom.pane,
                ) {
                    Text(
                        text = "${(scale * 100).toInt()}%",
                        fontSize = 12.sp,
                        fontFamily = FontFamily.Monospace,
                        color = bloom.dim,
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
                    )
                }
                Surface(
                    onClick = onCopy,
                    shape = CircleShape,
                    color = if (copied) bloom.sel else bloom.pane,
                ) {
                    Text(
                        text = if (copied) UiText.copied_label else UiText.copy,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = if (copied) bloom.selink else bloom.strong,
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 5.dp),
                    )
                }
                Surface(
                    onClick = onDismiss,
                    shape = CircleShape,
                    color = bloom.pane,
                ) {
                    Text(
                        text = UiText.close_label,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = bloom.ink,
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 5.dp),
                    )
                }
            }
            HorizontalDivider(color = bloom.rule)
            Box(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .transformable(state = transformState),
                contentAlignment = Alignment.Center,
            ) {
                MermaidDiagramCanvas(
                    layout = layout,
                    scale = 1f,
                    bloom = bloom,
                    textMeasurer = textMeasurer,
                    titleStyle = titleStyle,
                    detailStyle = detailStyle,
                    edgeStyle = edgeStyle,
                    subgraphStyle = subgraphStyle,
                    modifier = Modifier
                        .size(layout.width.dp, layout.height.dp)
                        .graphicsLayer {
                            scaleX = scale
                            scaleY = scale
                            translationX = offset.x
                            translationY = offset.y
                        },
                )
            }
        }
    }
}
