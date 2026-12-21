package com.arteam.node.ui.components

import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Modifier

// A short sheet is already at its bottom. Follow only when the previous
// content fit or the reader had reached the end, never while browsing above it.
@Composable
internal fun Modifier.bloomSheetScroll(state: ScrollState = rememberScrollState()): Modifier {
    LaunchedEffect(state) {
        var previous = Int.MAX_VALUE
        snapshotFlow { state.maxValue }.collect { limit ->
            if (limit > previous && state.value >= previous && !state.isScrollInProgress) {
                state.scrollTo(limit)
            }
            previous = limit
        }
    }
    return imePadding().verticalScroll(state)
}
