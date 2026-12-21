package com.arteam.node.ui.screens.chat.components

import com.arteam.node.core.UiText
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.arteam.node.ui.theme.BloomShape
import com.arteam.node.ui.theme.LocalBloomColors
import kotlinx.coroutines.delay

internal fun nearHistoryStart(index: Int, count: Int, distance: Int, threshold: Int, reversed: Boolean) =
    count > 0 && index == (if (reversed) count - 1 else 0) && distance <= threshold

// Keep the paging affordance outside the list. A prepended page must never anchor to a header.
@Composable
internal fun HistoryPager(
    state: LazyListState, cursor: Long?, reversed: Boolean, loading: Boolean, connected: Boolean,
    enabled: Boolean, modifier: Modifier, request: () -> Unit,
) {
    val threshold = with(LocalDensity.current) { 120.dp.roundToPx() }
    val near by remember(state, reversed, threshold) {
        derivedStateOf {
            val info = state.layoutInfo
            val item = if (reversed) info.visibleItemsInfo.lastOrNull() else info.visibleItemsInfo.firstOrNull()
            if (item == null) info.totalItemsCount == 0 && !reversed
            else nearHistoryStart(item.index, info.totalItemsCount,
                if (reversed) item.offset + item.size - info.viewportEndOffset else -item.offset,
                threshold, reversed)
        }
    }
    val latestRequest by rememberUpdatedState(request)
    var requested by remember(state, connected) { mutableStateOf<Long?>(null) }
    var retry by remember(state, cursor, connected) { mutableStateOf(false) }
    var attempts by remember(state, cursor) { mutableIntStateOf(0) }
    val active = enabled && near && connected && cursor != null
    LaunchedEffect(active, cursor, loading, attempts) {
        if (!active) return@LaunchedEffect
        if (!loading && requested != cursor) {
            delay(100)
            requested = cursor
            latestRequest()
        }
        delay(if (loading) 15000L else 1000L)
        retry = true
    }
    if (!enabled || !near || cursor == null || (!loading && !retry && connected)) return
    val bloom = LocalBloomColors.current
    Box(modifier.fillMaxWidth(), contentAlignment = Alignment.TopCenter) {
        Text(when {
            !connected -> UiText.offline
            retry -> UiText.retry_earlier_messages
            else -> UiText.loading_earlier_messages
        }, color = bloom.dim, fontSize = 12.sp, modifier = Modifier.clip(BloomShape(16.dp))
            .background(bloom.soft).clickable(enabled = retry && connected) {
                attempts++
                retry = false
                latestRequest()
            }.padding(horizontal = 12.dp, vertical = 6.dp))
    }
}
