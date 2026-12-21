package com.arteam.node.ui.components

import com.arteam.node.core.UiText
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.PressInteraction
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.draw.drawWithContent
import kotlinx.coroutines.flow.collectLatest
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import com.arteam.node.ui.theme.BloomShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathMeasure
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.ui.unit.lerp
import com.arteam.node.ui.theme.BloomUnrollEase
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.arteam.node.data.model.DeviceMetrics
import com.arteam.node.data.model.QuotaEntry
import com.arteam.node.data.model.SystemStatus
import com.arteam.node.ui.theme.BloomColors
import com.arteam.node.ui.theme.BloomEase
import com.arteam.node.ui.theme.LocalBloomColors
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.roundToInt
import kotlin.math.sin

internal data class OrderedQuotaLimit(
    val key: String,
    val account: String,
    val period: String,
    val utilization: Float,
    val resetAt: Long?,
    val creditsRemaining: Int? = null,
    val creditsTotal: Int? = null,
)

/** Exact port of `frontend/webview/src/sidebar/quota.ts#orderedLimits`. */
internal fun orderedQuotaLimits(quota: List<QuotaEntry>): List<OrderedQuotaLimit> {
    val limits = ArrayList<OrderedQuotaLimit>()
    for (q in quota) {
        val account = q.label.ifBlank {
            when (q.source) {
                "codex" -> "Codex"
                "agy" -> "agy"
                "qoder" -> "Qoder CN"
                else -> "Claude"
            }
        }
        val key = "${q.source ?: "claude"}-$account"
        q.fiveHour?.let {
            limits.add(OrderedQuotaLimit("$key-5h", account, "5h", it.utilization.toFloat().coerceIn(0f, 1f), it.resetsAt))
        }
        q.sevenDay?.let {
            limits.add(OrderedQuotaLimit("$key-7d", account, "7d", it.utilization.toFloat().coerceIn(0f, 1f), it.resetsAt))
        }
        q.credits?.takeIf { it.total > 0.0 && it.remaining >= 0.0 && it.remaining <= it.total }?.let { c ->
            val util = ((c.total - c.remaining) / c.total).toFloat().coerceIn(0f, 1f)
            limits.add(
                OrderedQuotaLimit(
                    "$key-credits",
                    account,
                    UiText.credits,
                    util,
                    c.resetsAt,
                    c.remaining.roundToInt(),
                    c.total.roundToInt(),
                ),
            )
        }
    }
    return limits.sortedByDescending { it.utilization }
}

internal fun quotaColor(pct: Int, bloom: BloomColors): Color = when {
    pct >= 80 -> bloom.error
    pct >= 50 -> bloom.warning
    else -> bloom.accent
}

/**
 * Exact Web Bloom ring-unrolling-into-bar animation from `SystemStatusPanel.tsx#usagePath`:
 * At `unroll = 0f`, renders a compact circular progress ring; as `unroll -> 1f`,
 * unrolls BOTH halves of the circle smoothly outwards into a full-width horizontal bar!
 */
@Composable
internal fun BloomUnrollingUsageGauge(
    percent: Float,
    unroll: Float,
    modifier: Modifier = Modifier,
) {
    val bloom = LocalBloomColors.current
    val clampedPct = percent.coerceIn(0f, 100f)
    val animatedPct by animateFloatAsState(
        targetValue = clampedPct,
        animationSpec = tween(360, easing = BloomEase),
        label = "usage_pct",
    )
    val fillColor = quotaColor(animatedPct.roundToInt(), bloom)
    val trackPath = remember { Path() }
    val fillPath = remember { Path() }
    val measure = remember { PathMeasure() }

    Canvas(modifier = modifier.height(28.dp)) {
        val strokePx = 4.dp.toPx()
        val cy = size.height / 2f
        val r = 10.dp.toPx()
        val p = unroll.coerceIn(0f, 1f)

        trackPath.reset()
        val pad = 3.dp.toPx()
        if (p >= .999f) {
            trackPath.moveTo(pad, cy)
            trackPath.lineTo(size.width - pad, cy)
        } else {
            val angle = PI * (1.0 - p)
            val reach = r * sin(angle).toFloat()
            val inset = pad + if (angle > PI / 2) r else reach
            val rise = r * .5f * (1.0 - cos(angle)).toFloat()
            val sweep = 180f * (1f - p)
            val arcY = cy + r - rise
            trackPath.addArc(Rect(inset - r, arcY - r, inset + r, arcY + r), 270f - sweep, sweep)
            trackPath.lineTo(size.width - inset, cy - rise)
            trackPath.arcTo(Rect(size.width - inset - r, arcY - r, size.width - inset + r, arcY + r),
                270f, sweep, forceMoveTo = false)
        }

        drawPath(
            path = trackPath,
            color = bloom.rule,
            style = Stroke(width = strokePx, cap = StrokeCap.Round),
        )

        if (animatedPct > 0.5f) {
            measure.setPath(trackPath, forceClosed = false)
            val len = measure.length
            if (len > 0f) {
                fillPath.reset()
                measure.getSegment(0f, len * (animatedPct / 100f), fillPath, startWithMoveTo = true)
                drawPath(
                    path = fillPath,
                    color = fillColor,
                    style = Stroke(width = strokePx, cap = StrokeCap.Round),
                )
            }
        }
    }
}

/**
 * Exact Web Bloom Drawer `SystemStatusPanel` (`drawer-usage`):
 * - Collapsed: compact horizontal row of live rings (CPU, Mem, Peak Quota) + expand chevron
 * - Expanded: rings smoothly UNROLL outwards into full-width bars (`BloomUnrollingUsageGauge`),
 *   showing Mem GB/GB, Peak Quota + reset time, ALL remaining Quota bars, and Account switcher!
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun BloomUsagePanel(
    hostQuota: List<QuotaEntry> = emptyList(),
    status: SystemStatus?,
    activeMetrics: DeviceMetrics?,
    accounts: List<String>,
    defaultAccount: String?,
    onSetDefaultAccount: (String?) -> Unit,
    modifier: Modifier = Modifier,
) {
    val bloom = LocalBloomColors.current
    var expanded by remember { mutableStateOf(false) }
    val unroll by animateFloatAsState(
        targetValue = if (expanded) 1f else 0f,
        animationSpec = tween(460, easing = BloomUnrollEase),
        label = "usage_unroll",
    )
    val presses = remember { MutableInteractionSource() }
    val spread = remember { Animatable(0f) }
    val opacity = remember { Animatable(0f) }
    var origin by remember { mutableStateOf(Offset.Zero) }
    LaunchedEffect(presses) {
        presses.interactions.collectLatest { interaction ->
            when (interaction) {
                is PressInteraction.Press -> {
                    origin = interaction.pressPosition
                    spread.snapTo(0f)
                    opacity.snapTo(.11f)
                    spread.animateTo(1f, tween(210, easing = BloomUnrollEase))
                }
                is PressInteraction.Release -> {
                    // Even a quick tap should reach the edges before fading.
                    if (spread.value < 1f) spread.animateTo(1f, tween(140, easing = BloomUnrollEase))
                    opacity.animateTo(0f, tween(220))
                }
                is PressInteraction.Cancel -> opacity.animateTo(0f, tween(90))
            }
        }
    }

    val quota = hostQuota.ifEmpty { status?.quota.orEmpty() }
    val limits = remember(quota) { orderedQuotaLimits(quota) }
    val peak = limits.firstOrNull()
    val remaining = remember(limits) { limits.drop(1) }
    val cpuUsage = activeMetrics?.cpuUsage ?: status?.cpuUsage ?: 0.0
    val memUsed = activeMetrics?.memUsed ?: status?.memUsed ?: 0L
    val memTotal = activeMetrics?.memTotal ?: status?.memTotal ?: 0L
    val hasMetrics = memTotal > 0L || cpuUsage > 0.0
    val memPct = if (memTotal > 0L) ((memUsed.toDouble() / memTotal.toDouble()) * 100.0).roundToInt() else 0

    if (!hasMetrics && peak == null && accounts.isEmpty()) return

    Surface(
        shape = BloomShape(24.dp),
        color = bloom.mix(bloom.pane, bloom.bg, unroll),
        modifier = modifier.fillMaxWidth(),
    ) {
        // The surface grows upwards during release. Draw across its live bounds,
        // including the account section, with only the outer Bloom shape clipping it.
        Column(modifier = Modifier.fillMaxWidth().drawWithContent {
            drawContent()
            if (opacity.value > 0f) {
                val start = if (origin.x.isFinite() && origin.y.isFinite()) origin else center
                val point = start + (center - start) * spread.value
                drawCircle(bloom.ink, size.maxDimension * spread.value, point, opacity.value)
            }
        }) {
            val stats = buildList {
                if (hasMetrics) {
                    add(GaugeStat("CPU", cpuUsage.roundToInt()))
                    add(GaugeStat(UiText.mem, memPct, formatGiB(memUsed) + " / " + formatGiB(memTotal)))
                }
                if (peak != null) add(GaugeStat(peak.account, (peak.utilization * 100).roundToInt(),
                    listOfNotNull(peak.period, formatQuotaDetail(peak)).joinToString(" · ")))
            }
            BoxWithConstraints(Modifier.fillMaxWidth().clickable(interactionSource = presses, indication = null) { expanded = !expanded }
                .padding(horizontal = 8.dp).height(lerp(52.dp, (stats.size.coerceAtLeast(1) * 46 + 8).dp, unroll))) {
                val plotWidth = maxWidth - 38.dp
                val slot = plotWidth / stats.size.coerceAtLeast(1)
                if (stats.isEmpty()) Text(UiText.accounts, color = bloom.ink, modifier = Modifier.align(Alignment.CenterStart))
                stats.forEachIndexed { index, stat ->
                    val x = slot * index
                    val y = (6 + 46 * index).dp
                    BloomUnrollingUsageGauge(stat.percent.toFloat(), unroll, Modifier
                        .offset(lerp(x, 0.dp, unroll), lerp(12.dp, y + 15.dp, unroll))
                        .width(lerp(26.dp, plotWidth, unroll)))
                    Text(stat.label, fontSize = 12.sp, lineHeight = 16.sp, fontWeight = FontWeight.Medium,
                        color = bloom.dim, maxLines = 1, overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.offset(lerp(x + 30.dp, 3.dp, unroll), lerp(8.dp, y, unroll))
                            .width(lerp((slot - 32.dp).coerceAtLeast(1.dp), plotWidth * .45f, unroll)))
                    if (!stat.detail.isNullOrBlank() && unroll > .55f) {
                        Text(stat.detail, fontSize = 11.sp, lineHeight = 16.sp,
                            color = bloom.dim.copy(alpha = ((unroll - .55f) / .45f).coerceIn(0f, 1f)),
                            maxLines = 1, overflow = TextOverflow.Ellipsis,
                            textAlign = androidx.compose.ui.text.style.TextAlign.End,
                            modifier = Modifier.offset(plotWidth * .38f, y).width((plotWidth * .62f - 46.dp).coerceAtLeast(1.dp)))
                    }
                    Text(stat.percent.toString() + "%", fontSize = 14.sp, lineHeight = 17.sp,
                        fontWeight = FontWeight.SemiBold, color = quotaColor(stat.percent, bloom), maxLines = 1,
                        modifier = Modifier.offset(lerp(x + 30.dp, plotWidth - 42.dp, unroll), lerp(25.dp, y, unroll)))
                }
                Box(
                    Modifier.align(Alignment.BottomEnd).padding(bottom = 10.dp)
                        .size(32.dp).background(bloom.sel, CircleShape),
                    contentAlignment = Alignment.Center,
                ) {
                    BloomArtIcon("expand_more", size = 24.dp, tint = bloom.selink,
                        modifier = Modifier.rotate(180f * (1f - unroll)))
                }
            }

            // Remaining quota bars & account selector
            AnimatedVisibility(
                visible = expanded && (remaining.isNotEmpty() || accounts.isNotEmpty()),
                enter = expandVertically(tween(460, easing = BloomUnrollEase)) + fadeIn(tween(200)),
                exit = shrinkVertically(tween(200)) + fadeOut(tween(140)),
            ) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(max = 220.dp).verticalScroll(rememberScrollState())
                        .padding(start = 14.dp, end = 14.dp, bottom = 12.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    remaining.forEach { lim ->
                        val pct = (lim.utilization * 100f).roundToInt()
                        val barColor = quotaColor(pct, bloom)
                        Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Text(
                                    text = "${lim.account} ${lim.period}",
                                    fontSize = 11.5.sp,
                                    fontWeight = FontWeight.Medium,
                                    color = bloom.ink,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f),
                                )
                                formatQuotaDetail(lim)?.let { d ->
                                    Text(d, fontSize = 10.5.sp, color = bloom.mute, modifier = Modifier.padding(end = 6.dp))
                                }
                                Text(
                                    text = "$pct%",
                                    fontSize = 11.5.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    color = barColor,
                                )
                            }
                            Canvas(modifier = Modifier.fillMaxWidth().height(5.dp).clip(CircleShape)) {
                                drawRoundRect(bloom.rule, cornerRadius = CornerRadius(size.height / 2f))
                                drawRoundRect(
                                    barColor,
                                    size = Size(size.width * lim.utilization.coerceIn(0f, 1f), size.height),
                                    cornerRadius = CornerRadius(size.height / 2f),
                                )
                            }
                        }
                    }

                    if (accounts.isNotEmpty()) {
                        Spacer(Modifier.height(2.dp))
                        Text(UiText.default_account, fontSize = 11.sp, fontWeight = FontWeight.SemiBold, color = bloom.accent)
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            val opts = listOf<String?>(null) + accounts
                            opts.forEach { acc ->
                                val selected = defaultAccount == acc
                                Surface(
                                    onClick = { onSetDefaultAccount(acc) },
                                    shape = CircleShape,
                                    color = if (selected) bloom.sel else bloom.soft,
                                ) {
                                    Text(
                                        text = acc ?: "local",
                                        fontSize = 11.5.sp,
                                        fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                                        color = if (selected) bloom.selink else bloom.dim,
                                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

private data class GaugeStat(val label: String, val percent: Int, val detail: String? = null)

private fun formatGiB(bytes: Long): String {
    if (bytes <= 0L) return "0G"
    val gib = bytes.toDouble() / (1024.0 * 1024.0 * 1024.0)
    return String.format("%.1fG", gib)
}

private fun formatQuotaDetail(lim: OrderedQuotaLimit): String? {
    val parts = ArrayList<String>(2)
    if (lim.creditsRemaining != null && lim.creditsTotal != null) {
        parts.add("${lim.creditsRemaining}/${lim.creditsTotal}")
    }
    lim.resetAt?.let { ts ->
        val diffMin = ((ts - System.currentTimeMillis()) / 60_000L).coerceAtLeast(0L)
        if (diffMin > 0L) {
            parts.add(
                when {
                    diffMin < 60L -> UiText.resets_in_m(diffMin)
                    diffMin < 1440L -> UiText.resets_in_h_m(diffMin / 60, diffMin % 60)
                    else -> UiText.resets_in_d(diffMin / 1440)
                },
            )
        }
    }
    return parts.takeIf { it.isNotEmpty() }?.joinToString(" · ")
}
