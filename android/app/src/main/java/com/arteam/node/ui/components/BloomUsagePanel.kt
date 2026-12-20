package com.arteam.node.ui.components

import androidx.compose.animation.AnimatedVisibility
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
import androidx.compose.foundation.shape.RoundedCornerShape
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
import androidx.compose.ui.text.font.FontFamily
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

/** Exact port of `webview/src/sidebar/quota.ts#orderedLimits`. */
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
                    "Credits",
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

    Canvas(modifier = modifier.height(26.dp)) {
        val strokePx = 4.dp.toPx()
        val cy = size.height / 2f
        val r = (size.height / 2f - strokePx).coerceAtLeast(4f)
        val p = unroll.coerceIn(0f, 1f)

        trackPath.reset()
        if (p >= 0.985f && size.width > r * 2.6f) {
            val pad = strokePx
            trackPath.moveTo(pad, cy)
            trackPath.lineTo(size.width - pad, cy)
        } else {
            val w = max(r * 2f + strokePx * 2f, r * 2f + strokePx * 2f + (size.width - r * 2f - strokePx * 2f) * p)
            val startX = (size.width - w) / 2f
            val angle = PI * (1.0 - p)
            val reach = r * sin(angle).toFloat()
            val inset = strokePx + if (angle > PI / 2.0) r else reach
            val rise = (r * 0.5f) * (1.0 - cos(angle)).toFloat()
            val sweepDeg = (180.0 * (1.0 - p)).toFloat().coerceAtLeast(1f)

            val leftCx = startX + inset
            val rightCx = startX + w - inset
            val arcCy = cy + r - rise
            val leftRect = Rect(leftCx - r, arcCy - r, leftCx + r, arcCy + r)
            val rightRect = Rect(rightCx - r, arcCy - r, rightCx + r, arcCy + r)

            if (p <= 0.02f) {
                // Full closed circle starting from bottom (-270 -> 90)
                trackPath.addArc(Rect(leftCx - r, cy - r, leftCx + r, cy + r), 90f, 359.5f)
            } else {
                trackPath.moveTo(leftCx - reach, cy + rise)
                trackPath.arcTo(leftRect, 270f - sweepDeg, sweepDeg, forceMoveTo = false)
                trackPath.lineTo(rightCx, cy - rise)
                trackPath.arcTo(rightRect, 270f, sweepDeg, forceMoveTo = false)
            }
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
        animationSpec = tween(420, easing = BloomEase),
        label = "usage_unroll",
    )
    val chevronRot by animateFloatAsState(
        targetValue = if (expanded) 180f else 0f,
        animationSpec = tween(300, easing = BloomEase),
        label = "usage_chev",
    )

    val quota = status?.quota.orEmpty()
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
        shape = RoundedCornerShape(24.dp),
        color = bloom.pane,
        modifier = modifier.fillMaxWidth(),
    ) {
        Column(modifier = Modifier.fillMaxWidth()) {
            // Summary header (clickable to unroll rings -> bars!)
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(24.dp))
                    .clickable { expanded = !expanded }
                    .padding(horizontal = 14.dp, vertical = 11.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (!expanded) {
                    // Compact single-row rings (`CPU`, `Mem`, `Peak Quota`) + chevron
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        if (hasMetrics) {
                            CompactRingStat(
                                label = "CPU",
                                pct = cpuUsage.roundToInt(),
                                unroll = unroll,
                                modifier = Modifier.weight(1f),
                            )
                            CompactRingStat(
                                label = "Mem",
                                pct = memPct,
                                unroll = unroll,
                                modifier = Modifier.weight(1f),
                            )
                        }
                        if (peak != null) {
                            CompactRingStat(
                                label = "${peak.account.take(6)} ${peak.period}",
                                pct = (peak.utilization * 100f).roundToInt(),
                                unroll = unroll,
                                modifier = Modifier.weight(1.2f),
                            )
                        }
                        if (!hasMetrics && peak == null) {
                            Text("Accounts", style = MaterialTheme.typography.labelLarge, color = bloom.ink, modifier = Modifier.weight(1f))
                        }
                        BloomArtIcon(
                            name = "expand_more",
                            size = 18.dp,
                            tint = bloom.dim,
                            modifier = Modifier.rotate(chevronRot),
                        )
                    }
                } else {
                    // Expanded: each stat unrolls smoothly into full-width bar + detailed labels
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = "系统与配额",
                            style = MaterialTheme.typography.labelLarge,
                            fontWeight = FontWeight.SemiBold,
                            color = bloom.ink,
                            modifier = Modifier.weight(1f),
                        )
                        BloomArtIcon(
                            name = "expand_more",
                            size = 18.dp,
                            tint = bloom.dim,
                            modifier = Modifier.rotate(chevronRot),
                        )
                    }
                    if (hasMetrics) {
                        ExpandedUsageStatRow(
                            label = "CPU",
                            detail = null,
                            pct = cpuUsage.roundToInt(),
                            unroll = unroll,
                        )
                        ExpandedUsageStatRow(
                            label = "Mem",
                            detail = "${formatGiB(memUsed)} / ${formatGiB(memTotal)}",
                            pct = memPct,
                            unroll = unroll,
                        )
                    }
                    if (peak != null) {
                        ExpandedUsageStatRow(
                            label = "${peak.account} ${peak.period}",
                            detail = formatQuotaDetail(peak),
                            pct = (peak.utilization * 100f).roundToInt(),
                            unroll = unroll,
                        )
                    }
                }
            }

            // Remaining quota bars & account selector
            AnimatedVisibility(
                visible = expanded && (remaining.isNotEmpty() || accounts.isNotEmpty()),
                enter = expandVertically(tween(300, easing = BloomEase)) + fadeIn(tween(200)),
                exit = shrinkVertically(tween(200)) + fadeOut(tween(140)),
            ) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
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
                                    fontFamily = FontFamily.Monospace,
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
                        Text("默认账号", fontSize = 11.sp, fontWeight = FontWeight.SemiBold, color = bloom.accent)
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

@Composable
private fun CompactRingStat(
    label: String,
    pct: Int,
    unroll: Float,
    modifier: Modifier = Modifier,
) {
    val bloom = LocalBloomColors.current
    Row(
        modifier = modifier,
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        BloomUnrollingUsageGauge(
            percent = pct.toFloat(),
            unroll = unroll,
            modifier = Modifier.width(26.dp),
        )
        Column {
            Text(label, fontSize = 10.5.sp, color = bloom.dim, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(
                "$pct%",
                fontSize = 12.sp,
                fontFamily = FontFamily.Monospace,
                fontWeight = FontWeight.SemiBold,
                color = bloom.ink,
            )
        }
    }
}

@Composable
private fun ExpandedUsageStatRow(
    label: String,
    detail: String?,
    pct: Int,
    unroll: Float,
) {
    val bloom = LocalBloomColors.current
    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(label, fontSize = 12.sp, fontWeight = FontWeight.Medium, color = bloom.ink, modifier = Modifier.weight(1f))
            if (!detail.isNullOrBlank()) {
                Text(detail, fontSize = 10.5.sp, color = bloom.mute, modifier = Modifier.padding(end = 6.dp))
            }
            Text(
                text = "$pct%",
                fontSize = 12.sp,
                fontFamily = FontFamily.Monospace,
                fontWeight = FontWeight.SemiBold,
                color = quotaColor(pct, bloom),
            )
        }
        BloomUnrollingUsageGauge(
            percent = pct.toFloat(),
            unroll = unroll,
            modifier = Modifier.fillMaxWidth(),
        )
    }
}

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
                    diffMin < 60L -> "${diffMin}m后重置"
                    diffMin < 1440L -> "${diffMin / 60}h${diffMin % 60}m后重置"
                    else -> "${diffMin / 1440}d后重置"
                },
            )
        }
    }
    return parts.takeIf { it.isNotEmpty() }?.joinToString(" · ")
}
