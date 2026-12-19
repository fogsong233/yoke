package com.arteam.node.ui.panels

import android.graphics.BitmapFactory
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.Computer
import androidx.compose.material.icons.rounded.Home
import androidx.compose.material.icons.rounded.PanTool
import androidx.compose.material.icons.rounded.PhoneAndroid
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.StopCircle
import androidx.compose.material.icons.rounded.Visibility
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import com.arteam.node.client.CenterClient
import com.arteam.node.client.CenterUiState
import com.arteam.node.client.RemoteSurfaceInfo
import com.arteam.node.ui.theme.LocalSemanticColors
import com.arteam.node.ui.theme.SettingsIconBadge
import com.arteam.node.ui.theme.StatusPill
import org.json.JSONObject

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun SurfaceScreen(
    state: CenterUiState,
    client: CenterClient,
    onBack: () -> Unit,
) {
    val activeSurface = remember(state.surfaces, state.activeSurfaceHostId, state.activeSurfaceId) {
        state.surfaces.firstOrNull {
            it.hostId == state.activeSurfaceHostId && it.id == state.activeSurfaceId
        }
    }

    LaunchedEffect(Unit) {
        client.listSurfaces()
    }

    DisposableEffect(Unit) {
        onDispose {
            val hostId = state.activeSurfaceHostId
            val surfId = state.activeSurfaceId
            if (hostId != null && surfId != null) {
                client.unwatchSurface(hostId, surfId)
            }
        }
    }

    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        contentWindowInsets = WindowInsets(0, 0, 0, 0),
        topBar = {
            TopAppBar(
                colors = TopAppBarDefaults.topAppBarColors(containerColor = MaterialTheme.colorScheme.background),
                navigationIcon = {
                    IconButton(onClick = {
                        if (activeSurface != null) {
                            client.unwatchSurface(activeSurface.hostId, activeSurface.id)
                        } else {
                            onBack()
                        }
                    }) {
                        Icon(Icons.AutoMirrored.Rounded.ArrowBack, contentDescription = "返回")
                    }
                },
                title = {
                    Text(
                        text = activeSurface?.title ?: "设备与屏幕",
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                },
                actions = {
                    IconButton(onClick = {
                        if (activeSurface != null) {
                            client.requestSurfaceSnapshot(activeSurface.hostId, activeSurface.id)
                        } else {
                            client.listSurfaces()
                        }
                    }) {
                        Icon(Icons.Rounded.Refresh, contentDescription = "刷新")
                    }
                },
            )
        },
    ) { padding ->
        if (activeSurface != null) {
            LiveViewportPane(
                surface = activeSurface,
                state = state,
                client = client,
                modifier = Modifier.fillMaxSize().padding(padding),
            )
        } else {
            SurfaceDeviceList(
                state = state,
                onSelect = { s -> client.watchSurface(s.hostId, s.id, tier = "server") },
                modifier = Modifier.fillMaxSize().padding(padding),
            )
        }
    }
}

@Composable
private fun SurfaceDeviceList(
    state: CenterUiState,
    onSelect: (RemoteSurfaceInfo) -> Unit,
    modifier: Modifier = Modifier,
) {
    val semantic = LocalSemanticColors.current
    LazyColumn(
        modifier = modifier,
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            Text(
                text = "在线设备",
                style = MaterialTheme.typography.titleSmall,
                color = MaterialTheme.colorScheme.primary,
                fontWeight = FontWeight.SemiBold,
            )
        }
        items(state.hosts, key = { "h_${it.id}" }) { host ->
            Surface(
                shape = RoundedCornerShape(20.dp),
                color = MaterialTheme.colorScheme.surfaceContainerLow,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Row(
                    modifier = Modifier.padding(14.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    SettingsIconBadge(
                        if (host.codexOnly) Icons.Rounded.PhoneAndroid else Icons.Rounded.Computer,
                        containerColor = if (host.connected) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surfaceContainerHighest,
                        contentColor = if (host.connected) MaterialTheme.colorScheme.onPrimaryContainer else MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Column(Modifier.weight(1f)) {
                        Text(host.label, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium)
                        val meta = buildList {
                            add(host.id)
                            host.metrics?.let { m ->
                                add("CPU ${m.cpuUsage.toInt()}%")
                                val usedGb = m.memUsed / (1024.0 * 1024.0 * 1024.0)
                                val totGb = m.memTotal / (1024.0 * 1024.0 * 1024.0)
                                add(String.format("%.1f/%.1fG", usedGb, totGb))
                            }
                        }.joinToString(" · ")
                        Text(meta, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    StatusPill(
                        if (host.connected) "在线" else "离线",
                        if (host.connected) semantic.successContainer else MaterialTheme.colorScheme.surfaceContainerHighest,
                        if (host.connected) semantic.success else MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }

        item {
            Spacer(Modifier.height(6.dp))
            Text(
                text = "可观看屏幕 (${state.surfaces.size})",
                style = MaterialTheme.typography.titleSmall,
                color = MaterialTheme.colorScheme.primary,
                fontWeight = FontWeight.SemiBold,
            )
        }

        if (state.surfaces.isEmpty()) {
            item {
                Text(
                    text = "暂无可用的远程屏幕或浏览器视口。请确保目标设备在线并开启屏幕共享。",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        } else {
            items(state.surfaces, key = { "${it.hostId}/${it.id}" }) { surf ->
                Surface(
                    shape = RoundedCornerShape(20.dp),
                    color = MaterialTheme.colorScheme.surfaceContainerLow,
                    modifier = Modifier.fillMaxWidth().clickable { onSelect(surf) },
                ) {
                    Row(
                        modifier = Modifier.padding(14.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        SettingsIconBadge(Icons.Rounded.Visibility)
                        Column(Modifier.weight(1f)) {
                            Text(surf.title, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium)
                            Text(
                                "${surf.hostId} · ${surf.kind} · ${surf.width}×${surf.height}",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                        StatusPill(
                            surf.controlMode,
                            MaterialTheme.colorScheme.secondaryContainer,
                            MaterialTheme.colorScheme.onSecondaryContainer,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun LiveViewportPane(
    surface: RemoteSurfaceInfo,
    state: CenterUiState,
    client: CenterClient,
    modifier: Modifier = Modifier,
) {
    val semantic = LocalSemanticColors.current
    val bitmap = remember(state.surfaceFrameBytes) {
        state.surfaceFrameBytes?.let { bytes ->
            runCatching { BitmapFactory.decodeByteArray(bytes, 0, bytes.size) }.getOrNull()
        }
    }
    var canvasSize by remember { mutableStateOf(IntSize.Zero) }
    var textInput by remember { mutableStateOf("") }
    val holdingHuman = surface.leaseHolder == "human" && !surface.leaseId.isNullOrBlank()
    val aspect = remember(state.surfaceFrameWidth, state.surfaceFrameHeight, surface.width, surface.height) {
        val w = if (state.surfaceFrameWidth > 0) state.surfaceFrameWidth else surface.width
        val h = if (state.surfaceFrameHeight > 0) state.surfaceFrameHeight else surface.height
        if (w > 0 && h > 0) (w.toFloat() / h).coerceIn(0.4f, 2.5f) else 16f / 9f
    }

    Column(
        modifier = modifier.padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        // Control bar
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            StatusPill(
                label = if (state.surfaceFrameTier == "server") "快照模式" else state.surfaceFrameTier,
                containerColor = MaterialTheme.colorScheme.secondaryContainer,
                contentColor = MaterialTheme.colorScheme.onSecondaryContainer,
            )
            StatusPill(
                label = when (surface.controlMode) {
                    "human" -> "人工接管"
                    "ai" -> "AI 控制中"
                    else -> "仅观看"
                },
                containerColor = when (surface.controlMode) {
                    "human" -> semantic.successContainer
                    "ai" -> semantic.warningBg
                    else -> MaterialTheme.colorScheme.surfaceContainerHighest
                },
                contentColor = when (surface.controlMode) {
                    "human" -> semantic.success
                    "ai" -> semantic.warningAccent
                    else -> MaterialTheme.colorScheme.onSurfaceVariant
                },
            )
            Spacer(Modifier.weight(1f))
            if (!holdingHuman) {
                FilledTonalButton(onClick = { client.grantSurfaceLease(surface.hostId, surface.id, "human") }) {
                    Icon(Icons.Rounded.PanTool, contentDescription = null, modifier = Modifier.size(16.dp))
                    Spacer(Modifier.width(6.dp))
                    Text("接管")
                }
            } else {
                Button(
                    onClick = { client.revokeSurfaceLease(surface.hostId, surface.id, surface.leaseId) },
                    colors = ButtonDefaults.buttonColors(
                        containerColor = MaterialTheme.colorScheme.error,
                        contentColor = MaterialTheme.colorScheme.onError,
                    ),
                ) {
                    Icon(Icons.Rounded.StopCircle, contentDescription = null, modifier = Modifier.size(16.dp))
                    Spacer(Modifier.width(6.dp))
                    Text("释放")
                }
            }
        }

        state.surfaceError?.let { err ->
            Text(err, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
        }

        // Viewport frame + overlay canvas
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .weight(1f)
                .background(Color.Black, RoundedCornerShape(18.dp)),
            contentAlignment = Alignment.Center,
        ) {
            if (bitmap == null) {
                Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    CircularProgressIndicator(color = Color.White, strokeWidth = 2.5.dp)
                    Text("正在等待画面首帧…", color = Color.White.copy(alpha = 0.8f), style = MaterialTheme.typography.bodySmall)
                }
            } else {
                val frameW = if (state.surfaceFrameWidth > 0) state.surfaceFrameWidth else bitmap.width
                val frameH = if (state.surfaceFrameHeight > 0) state.surfaceFrameHeight else bitmap.height
                Box(
                    modifier = Modifier
                        .aspectRatio(aspect)
                        .fillMaxWidth()
                        .onSizeChanged { canvasSize = it }
                        .pointerInput(holdingHuman, surface.leaseId, canvasSize, frameW, frameH) {
                            if (!holdingHuman || canvasSize.width == 0 || canvasSize.height == 0) return@pointerInput
                            detectTapGestures { offset ->
                                val x = (offset.x / canvasSize.width) * frameW
                                val y = (offset.y / canvasSize.height) * frameH
                                client.sendHumanInput(
                                    surface.hostId,
                                    surface.id,
                                    surface.leaseId!!,
                                    JSONObject().put("type", "click").put("x", x).put("y", y),
                                )
                                client.requestSurfaceSnapshot(surface.hostId, surface.id)
                            }
                        }
                        .pointerInput(holdingHuman, surface.leaseId, canvasSize, frameW, frameH) {
                            if (!holdingHuman || canvasSize.width == 0 || canvasSize.height == 0) return@pointerInput
                            var start = Offset.Zero
                            var end = Offset.Zero
                            detectDragGestures(
                                onDragStart = { start = it; end = it },
                                onDrag = { change, _ -> end = change.position },
                                onDragEnd = {
                                    val x1 = (start.x / canvasSize.width) * frameW
                                    val y1 = (start.y / canvasSize.height) * frameH
                                    val x2 = (end.x / canvasSize.width) * frameW
                                    val y2 = (end.y / canvasSize.height) * frameH
                                    client.sendHumanInput(
                                        surface.hostId,
                                        surface.id,
                                        surface.leaseId!!,
                                        JSONObject().put("type", "swipe")
                                            .put("x1", x1).put("y1", y1)
                                            .put("x2", x2).put("y2", y2)
                                            .put("durationMs", 280),
                                    )
                                    client.requestSurfaceSnapshot(surface.hostId, surface.id)
                                },
                            )
                        },
                ) {
                    Image(
                        bitmap = bitmap.asImageBitmap(),
                        contentDescription = surface.title,
                        contentScale = ContentScale.Fit,
                        modifier = Modifier.fillMaxSize(),
                    )
                    // Overlay rects / action indicators
                    val accent = MaterialTheme.colorScheme.primary
                    Canvas(modifier = Modifier.fillMaxSize()) {
                        state.surfaceOverlays.forEach { ov ->
                            if (ov.rectX != null && ov.rectY != null && ov.rectW != null && ov.rectH != null) {
                                drawRect(
                                    color = accent.copy(alpha = 0.85f),
                                    topLeft = Offset(ov.rectX * size.width, ov.rectY * size.height),
                                    size = Size(ov.rectW * size.width, ov.rectH * size.height),
                                    style = Stroke(width = 2.dp.toPx()),
                                )
                            }
                            if (ov.pointX != null && ov.pointY != null) {
                                drawCircle(
                                    color = accent.copy(alpha = 0.65f),
                                    radius = 12.dp.toPx(),
                                    center = Offset(ov.pointX * size.width, ov.pointY * size.height),
                                    style = Stroke(width = 2.dp.toPx()),
                                )
                            }
                        }
                    }
                }
            }
        }

        // Human input bar when holding control lease
        if (holdingHuman) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                FilledTonalIconButton(onClick = {
                    client.sendHumanInput(surface.hostId, surface.id, surface.leaseId!!, JSONObject().put("type", "nav").put("action", "back"))
                }) { Icon(Icons.AutoMirrored.Rounded.ArrowBack, contentDescription = "返回") }
                FilledTonalIconButton(onClick = {
                    client.sendHumanInput(surface.hostId, surface.id, surface.leaseId!!, JSONObject().put("type", "nav").put("action", "home"))
                }) { Icon(Icons.Rounded.Home, contentDescription = "主页") }
                OutlinedTextField(
                    value = textInput,
                    onValueChange = { textInput = it },
                    placeholder = { Text("发送文字") },
                    singleLine = true,
                    modifier = Modifier.weight(1f),
                )
                FilledTonalButton(
                    enabled = textInput.isNotEmpty(),
                    onClick = {
                        client.sendHumanInput(surface.hostId, surface.id, surface.leaseId!!, JSONObject().put("type", "text").put("text", textInput))
                        textInput = ""
                        client.requestSurfaceSnapshot(surface.hostId, surface.id)
                    },
                ) { Text("输入") }
            }
        }
    }
}
