package com.arteam.node.ui.screens.chat.components

import android.net.Uri
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.Forward
import androidx.compose.material.icons.rounded.AddPhotoAlternate
import androidx.compose.material.icons.rounded.Archive
import androidx.compose.material.icons.rounded.ArrowDownward
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.ArrowDownward
import androidx.compose.material.icons.rounded.Build
import androidx.compose.material.icons.rounded.ChatBubbleOutline
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Code
import androidx.compose.material.icons.rounded.ContentCopy
import androidx.compose.material.icons.rounded.CreateNewFolder
import androidx.compose.material.icons.rounded.Dashboard
import androidx.compose.material.icons.rounded.Delete
import androidx.compose.material.icons.rounded.Download
import androidx.compose.material.icons.rounded.ErrorOutline
import androidx.compose.material.icons.rounded.ExpandLess
import androidx.compose.material.icons.rounded.ExpandMore
import androidx.compose.material.icons.rounded.FolderOpen
import androidx.compose.material.icons.rounded.FormatQuote
import androidx.compose.material.icons.rounded.Group
import androidx.compose.material.icons.rounded.Info
import androidx.compose.material.icons.rounded.Menu
import androidx.compose.material.icons.rounded.MoreVert
import androidx.compose.material.icons.rounded.Psychology
import androidx.compose.material.icons.rounded.Schedule
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material.icons.rounded.SmartToy
import androidx.compose.material.icons.rounded.StopCircle
import androidx.compose.material.icons.rounded.Unarchive
import androidx.compose.material.icons.rounded.WarningAmber
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SmallFloatingActionButton
import androidx.compose.material3.SuggestionChip
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.arteam.node.data.model.AgentInfo
import com.arteam.node.data.auth.AppearancePrefs
import com.arteam.node.data.model.CenterUiState
import com.arteam.node.data.model.ChatMessage
import com.arteam.node.data.media.ImageLoader
import com.arteam.node.data.model.MessageStatus
import com.arteam.node.data.model.NoticeLevel
import com.arteam.node.data.model.RunState
import com.arteam.node.data.model.StreamEvent
import com.arteam.node.logic.StreamMerger
import com.arteam.node.data.model.WorkspaceInfo
import com.arteam.node.ui.components.MarkdownImageCard
import com.arteam.node.ui.components.MarkdownView
import com.arteam.node.ui.components.copyToClipboard
import com.arteam.node.ui.components.BloomAgentOrb
import com.arteam.node.ui.components.BouncySurfaceCard
import com.arteam.node.ui.components.ComposerActionMode
import com.arteam.node.ui.components.ContextRingMeter
import com.arteam.node.ui.components.MorphingComposerButton
import com.arteam.node.ui.components.StreamingCursor
import com.arteam.node.ui.components.ThinkingShimmerBar
import com.arteam.node.ui.components.parseHexColor
import com.arteam.node.ui.theme.LocalSemanticColors
import com.arteam.node.ui.theme.StatusPill
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONObject
import com.arteam.node.ui.screens.chat.PendingAttachment

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun MessageActionSheet(
    message: ChatMessage,
    agents: List<AgentInfo>,
    onCopy: () -> Unit,
    onQuote: () -> Unit,
    onForward: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    ModalBottomSheet(onDismissRequest = onDismiss) {
        Column(modifier = Modifier.fillMaxWidth().padding(bottom = 20.dp)) {
            ListItem(
                modifier = Modifier.clickable { onCopy(); onDismiss() },
                colors = ListItemDefaults.colors(containerColor = Color.Transparent),
                leadingContent = { Icon(Icons.Rounded.ContentCopy, contentDescription = null) },
                headlineContent = { Text("复制 Markdown 原文") },
            )
            ListItem(
                modifier = Modifier.clickable { onQuote(); onDismiss() },
                colors = ListItemDefaults.colors(containerColor = Color.Transparent),
                leadingContent = { Icon(Icons.Rounded.FormatQuote, contentDescription = null) },
                headlineContent = { Text("引用并回复") },
            )
            val targets = agents.filter { it.id != message.agentId }
            if (targets.isNotEmpty()) {
                HorizontalDivider(modifier = Modifier.padding(vertical = 6.dp))
                Text(
                    text = "转发给其他 Agent",
                    style = MaterialTheme.typography.labelLarge,
                    color = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
                )
                targets.forEach { ag ->
                    ListItem(
                        modifier = Modifier.clickable { onForward(ag.id); onDismiss() },
                        colors = ListItemDefaults.colors(containerColor = Color.Transparent),
                        leadingContent = { Icon(Icons.AutoMirrored.Rounded.Forward, contentDescription = null) },
                        headlineContent = { Text(ag.name) },
                        supportingContent = { Text(ag.model.substringAfterLast('/')) },
                    )
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
internal fun ManageAgentsSheet(
    workspace: WorkspaceInfo,
    state: CenterUiState,
    onAddAgent: (name: String, model: String, avatar: String, color: String, effort: String?) -> Unit,
    onRemoveAgent: (String) -> Unit,
    onClearContext: (String) -> Unit,
    onCancelWakeup: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    val host = state.hostById(workspace.hostId)
    val models = remember(host, state.models) { host?.availableModels(state.models) ?: state.models }
    var adding by remember { mutableStateOf(false) }
    var name by remember { mutableStateOf(state.presets.firstOrNull()?.name ?: "Helper") }
    var modelId by remember(models) { mutableStateOf(models.firstOrNull()?.id.orEmpty()) }
    var effort by remember(modelId) { mutableStateOf(models.firstOrNull { it.id == modelId }?.defaultEffort) }

    ModalBottomSheet(onDismissRequest = onDismiss) {
        Column(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp).padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("会话 Agents (${workspace.agents.size})", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                if (!workspace.task) {
                    FilledTonalButton(onClick = { adding = !adding }) {
                        Icon(Icons.Rounded.Add, contentDescription = null, modifier = Modifier.size(16.dp))
                        Spacer(Modifier.width(4.dp))
                        Text(if (adding) "收起" else "添加")
                    }
                }
            }
            workspace.agents.forEach { ag ->
                Surface(shape = RoundedCornerShape(16.dp), color = MaterialTheme.colorScheme.surfaceContainerLow, modifier = Modifier.fillMaxWidth()) {
                    Row(modifier = Modifier.padding(12.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        BloomAgentOrb(ag.avatar, parseHexColor(ag.color, MaterialTheme.colorScheme.primary), ag.state, size = 32.dp)
                        Column(Modifier.weight(1f)) {
                            Text(ag.name + if (ag.isDefault) " · 默认" else "", style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold)
                            Text(ag.model.substringAfterLast('/') + (ag.effort?.let { " · $it" } ?: ""), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                        ag.wake?.let {
                            TextButton(onClick = { onCancelWakeup(ag.id) }) { Text("取消唤醒", style = MaterialTheme.typography.labelSmall) }
                        }
                        TextButton(onClick = { onClearContext(ag.id) }) { Text("清上下文", style = MaterialTheme.typography.labelSmall) }
                        if (!ag.isDefault && workspace.agents.size > 1) {
                            IconButton(onClick = { onRemoveAgent(ag.id) }) {
                                Icon(Icons.Rounded.Delete, contentDescription = "移除", tint = MaterialTheme.colorScheme.error, modifier = Modifier.size(18.dp))
                            }
                        }
                    }
                }
            }
            AnimatedVisibility(visible = adding) {
                Surface(shape = RoundedCornerShape(16.dp), color = MaterialTheme.colorScheme.surfaceContainerHigh, modifier = Modifier.fillMaxWidth()) {
                    Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedTextField(value = name, onValueChange = { name = it }, label = { Text("名称") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            models.take(10).forEach { m ->
                                FilterChip(selected = modelId == m.id, onClick = { modelId = m.id }, label = { Text(m.label) })
                            }
                        }
                        Button(
                            enabled = name.isNotBlank() && modelId.isNotBlank(),
                            onClick = {
                                val preset = state.presets.firstOrNull { it.name == name } ?: state.presets.firstOrNull()
                                onAddAgent(name.trim(), modelId, preset?.avatar ?: "✦", preset?.color ?: "#8ab4f8", effort)
                                adding = false
                            },
                            modifier = Modifier.fillMaxWidth(),
                        ) { Text("添加到会话") }
                    }
                }
            }
        }
    }
}
