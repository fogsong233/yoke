
package fogsong.yoke.ui.screens.chat.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import fogsong.yoke.core.UiText
import fogsong.yoke.data.model.ChatMessage
import fogsong.yoke.data.model.PluginWidgetState
import fogsong.yoke.data.model.PluginWorkspaceState
import fogsong.yoke.ui.components.MarkdownView
import fogsong.yoke.ui.theme.BloomShape
import fogsong.yoke.ui.theme.LocalBloomColors
import java.util.UUID
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.abs

private fun JSONArray?.objects(): List<JSONObject> =
    if (this == null) emptyList() else (0 until length()).mapNotNull(::optJSONObject)

private fun JSONArray?.arrays(): List<JSONArray> =
    if (this == null) emptyList() else (0 until length()).mapNotNull(::optJSONArray)

private fun JSONArray?.strings(): List<String> =
    if (this == null) emptyList() else (0 until length()).map { index ->
        if (isNull(index)) "—" else optString(index)
    }

private fun JSONObject.cell(key: String): String = if (isNull(key)) "—" else optString(key)

private typealias WidgetAction = (JSONObject, Any?) -> Unit

@Composable
internal fun PluginStatePlaceholder(
    loading: Boolean,
    message: String,
    modifier: Modifier = Modifier,
    onRetry: (() -> Unit)? = null,
) {
    val bloom = LocalBloomColors.current
    Box(
        modifier = modifier.fillMaxSize().padding(24.dp),
        contentAlignment = Alignment.Center,
    ) {
        Surface(
            shape = BloomShape(14.dp),
            color = bloom.soft,
            border = BorderStroke(1.dp, bloom.rule),
        ) {
            Row(
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                if (loading) {
                    CircularProgressIndicator(
                        modifier = Modifier.size(16.dp),
                        strokeWidth = 2.dp,
                        color = bloom.accent,
                    )
                }
                Text(
                    text = message,
                    color = bloom.dim,
                    style = MaterialTheme.typography.bodySmall,
                    fontWeight = FontWeight.Medium,
                )
                if (onRetry != null) {
                    PluginButton(UiText.plugin_retry, selected = true, click = onRetry)
                }
            }
        }
    }
}

@Composable
internal fun PluginButton(label: String, enabled: Boolean = true, selected: Boolean = false, click: () -> Unit) {
    val bloom = LocalBloomColors.current
    Surface(
        onClick = click, enabled = enabled, shape = BloomShape(12.dp),
        color = if (selected) bloom.sel else bloom.soft,
        border = BorderStroke(1.dp, if (selected) bloom.accent.copy(alpha = 0.35f) else bloom.rule),
    ) {
        Text(
            label, color = if (!enabled) bloom.mute else if (selected) bloom.selink else bloom.ink,
            style = MaterialTheme.typography.labelMedium,
            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
            modifier = Modifier.padding(horizontal = 11.dp, vertical = 6.dp),
        )
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun PluginProbes(state: PluginWorkspaceState, online: Boolean, send: (JSONObject) -> Boolean) {
    val bloom = LocalBloomColors.current
    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        for (probe in state.probes) {
            val status = if (online) probe.status else "unknown"
            val color = when (status) {
                "up" -> Color(0xff4b9869)
                "down" -> bloom.error
                else -> bloom.mute
            }
            Surface(
                onClick = { send(JSONObject().put("type", "plugin_state").put("probe", true).put("workspaceId", state.workspaceId)) },
                enabled = online, shape = BloomShape(12.dp), color = bloom.soft,
                border = BorderStroke(1.dp, bloom.rule),
                modifier = Modifier.semantics { contentDescription = probe.label + " · " + status },
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp),
                ) {
                    Box(Modifier.size(7.dp).background(color, CircleShape))
                    Text(probe.label, style = MaterialTheme.typography.labelSmall, color = bloom.ink)
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun PluginTriggers(state: PluginWorkspaceState, online: Boolean, send: (JSONObject) -> Boolean) {
    val hash = state.hash ?: return
    if (state.triggers.isEmpty()) return
    val bloom = LocalBloomColors.current
    var open by remember(state.workspaceId) { mutableStateOf(false) }
    Column(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp)) {
        PluginButton(UiText.plugin_triggers + " (${state.triggers.size})", selected = open) { open = !open }
        if (!open) return@Column
        Column(
            Modifier.fillMaxWidth().heightIn(max = 200.dp).verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            for (trigger in state.triggers) {
                val id = trigger.optString("id")
                val enabled = trigger.optBoolean("enabled")
                val running = trigger.optInt("running")
                val gate = trigger.optJSONObject("lastGate")
                val worker = trigger.optJSONObject("lastWorker")
                fun request(operation: String) {
                    send(JSONObject().put("type", "plugin_trigger").put("workspaceId", state.workspaceId)
                        .put("hash", hash).put("triggerId", id).put("operation", operation))
                }
                Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                    Text(trigger.optString("label", id), color = bloom.ink, fontWeight = FontWeight.SemiBold)
                    Text(listOfNotNull(
                        trigger.optString("type").replace('_', ' '),
                        if (enabled) UiText.plugin_trigger_on else UiText.plugin_trigger_off,
                        UiText.plugin_trigger_running.takeIf { running > 0 },
                        UiText.plugin_trigger_cooldown.takeIf { trigger.optLong("cooldownUntil") > System.currentTimeMillis() },
                    ).joinToString(" · "), color = bloom.dim, style = MaterialTheme.typography.labelMedium)
                    if (gate != null) {
                        val label = if (gate.optBoolean("dryRun")) UiText.plugin_trigger_dry_run else UiText.plugin_trigger_gate
                        val time = java.text.DateFormat.getDateTimeInstance().format(java.util.Date(gate.optLong("at")))
                        Text(listOf(label, UiText.plugin_trigger_outcome(gate.optString("outcome")), time,
                            gate.optString("summary")).filter { it.isNotBlank() }.joinToString(" · "),
                            color = bloom.dim, style = MaterialTheme.typography.labelMedium, maxLines = 3)
                    }
                    if (worker != null) Text(
                        UiText.plugin_trigger_worker + " · " + UiText.plugin_trigger_outcome(worker.optString("outcome")),
                        color = bloom.dim, style = MaterialTheme.typography.labelMedium,
                    )
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        PluginButton(if (enabled) UiText.plugin_trigger_disable else UiText.plugin_trigger_enable, online) {
                            request(if (enabled) "disable" else "enable")
                        }
                        PluginButton(UiText.plugin_trigger_test, online && running == 0) { request("test") }
                    }
                }
            }
        }
    }
}

@Composable
internal fun PluginApprovals(state: PluginWorkspaceState, online: Boolean, send: (JSONObject) -> Boolean) {
    val bloom = LocalBloomColors.current
    for (approval in state.approvals) {
        if (approval.optString("state") != "pending") continue
        key(approval.optString("id")) {
            var open by remember { mutableStateOf(true) }
            Surface(
                shape = BloomShape(14.dp), color = bloom.soft,
                border = BorderStroke(1.dp, bloom.rule),
                modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp),
            ) {
                Column(Modifier.padding(9.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                    PluginButton(UiText.plugin_approval, selected = open) { open = !open }
                    if (open) {
                        Column(Modifier.heightIn(max = 185.dp).verticalScroll(rememberScrollState()),
                            verticalArrangement = Arrangement.spacedBy(5.dp)) {
                            SelectionContainer {
                                Text("SHA-256 " + approval.optString("hash"),
                                    fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall)
                            }
                            if (!approval.isNull("base")) SelectionContainer {
                                Text(UiText.plugin_previous_hash + " " + approval.optString("base"),
                                    fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall)
                            }
                            for (reason in approval.optJSONArray("reasons").strings()) Text(reason)
                            for (file in approval.optJSONArray("files").objects()) {
                                key(file.optString("path")) {
                                    var show by remember { mutableStateOf(false) }
                                    PluginButton(file.optString("path"), selected = show) { show = !show }
                                    if (show) {
                                        val hashes = listOfNotNull(
                                            file.optString("before").takeIf(String::isNotEmpty)?.let { "− " + it },
                                            file.optString("after").takeIf(String::isNotEmpty)?.let { "+ " + it },
                                        )
                                        Diff((hashes + file.optString("diff")).joinToString("\n"))
                                    }
                                }
                            }
                        }
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            for ((decision, label) in listOf("reject" to UiText.plugin_reject, "approve" to UiText.plugin_approve)) {
                                PluginButton(label, enabled = online, selected = decision == "approve") {
                                    send(JSONObject().put("type", "plugin_decide").put("workspaceId", state.workspaceId)
                                        .put("id", approval.optString("id")).put("hash", approval.optString("hash"))
                                        .put("decision", decision))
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
internal fun PluginMessage(
    message: ChatMessage, workspaceId: String, online: Boolean,
    send: (JSONObject) -> Boolean, quote: () -> Unit,
) {
    val bloom = LocalBloomColors.current
    Surface(
        modifier = Modifier.fillMaxWidth(),
        shape = BloomShape(14.dp),
        color = bloom.soft,
        border = BorderStroke(1.dp, bloom.rule),
    ) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (message.content.isNotEmpty()) MarkdownView(message.content)
            message.widget?.let { PluginWidget(it, workspaceId, online, send) }
            if (message.widget?.preview != true) PluginButton(UiText.plugin_quote, click = quote)
        }
    }
}

@Composable
internal fun PluginWidget(
    widget: PluginWidgetState, workspaceId: String, online: Boolean,
    send: (JSONObject) -> Boolean, chat: (@Composable () -> Unit)? = null,
) {
    val ids = remember(widget.id, widget.revision) { mutableMapOf<String, String>() }
    var pending by remember(widget.id, widget.revision) { mutableStateOf<Pair<JSONObject, Any?>?>(null) }
    fun submit(node: JSONObject, value: Any?, confirmed: Boolean) {
        val target = node.optString("id")
        val actionId = ids.getOrPut(target + ":" + value) { UUID.randomUUID().toString() }
        val request = JSONObject().put("type", "widget_action").put("workspaceId", workspaceId)
            .put("widgetId", widget.id).put("nodeId", target).put("actionId", actionId)
            .put("revision", widget.revision)
        if (value != null) request.put("value", value)
        if (confirmed) request.put("confirmed", true)
        send(request)
    }
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (widget.preview) Text("PREVIEW", fontWeight = FontWeight.Bold, style = MaterialTheme.typography.labelMedium)
        PluginNode(widget.tree, online && !widget.preview, { node, value ->
            if (node.optString("confirm").isBlank()) submit(node, value, false) else pending = node to value
        }, chat)
    }
    pending?.let { (node, value) ->
        val bloom = LocalBloomColors.current
        AlertDialog(
            onDismissRequest = { pending = null },
            containerColor = bloom.pane,
            title = { Text(node.optString("label")) },
            text = { Text(node.optString("confirm")) },
            confirmButton = {
                TextButton(onClick = {
                    submit(node, value, true)
                    pending = null
                }) { Text(UiText.plugin_confirm) }
            },
            dismissButton = { TextButton(onClick = { pending = null }) { Text(UiText.plugin_cancel) } },
        )
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun PluginNode(
    node: JSONObject, active: Boolean, act: WidgetAction, chat: (@Composable () -> Unit)?,
) {
    val bloom = LocalBloomColors.current
    val type = node.optString("type")
    val label = node.optString("label")
    val entries = node.optJSONArray("children").objects()
    val children: @Composable () -> Unit = {
        for (child in entries) key(child.optString("id")) { PluginNode(child, active, act, chat) }
    }
    val title: @Composable () -> Unit = {
        node.optString("title").takeIf(String::isNotEmpty)?.let {
            Text(it, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
        }
    }
    when (type) {
        "page", "column" -> Column(verticalArrangement = Arrangement.spacedBy(10.dp)) { title(); children() }
        "card" -> Surface(
            shape = BloomShape(14.dp),
            color = bloom.soft,
            border = BorderStroke(1.dp, bloom.rule),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) { title(); children() }
        }
        "row" -> Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            title()
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) { children() }
        }
        "grid" -> Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            title()
            val columns = node.optInt("columns", 2).coerceIn(1, 8)
            for (row in entries.chunked(columns)) Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                for (child in row) key(child.optString("id")) {
                    Box(Modifier.weight(1f)) { PluginNode(child, active, act, chat) }
                }
                repeat(columns - row.size) { Spacer(Modifier.weight(1f)) }
            }
        }
        "scroll" -> Column(
            Modifier.heightIn(max = 280.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp),
        ) { title(); children() }
        "tabs" -> {
            val tabs = node.optJSONArray("tabs").objects()
            var selected by remember { mutableIntStateOf(0) }
            val index = selected.coerceAtMost((tabs.size - 1).coerceAtLeast(0))
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                    tabs.forEachIndexed { i, tab -> PluginButton(tab.optString("label"), selected = i == index) { selected = i } }
                }
                for (child in tabs.getOrNull(index)?.optJSONArray("children").objects()) key(child.optString("id")) {
                    PluginNode(child, active, act, chat)
                }
            }
        }
        "chat_embed" -> chat?.invoke()
        "kv" -> FlowRow(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            for (item in node.optJSONArray("items").objects()) {
                Surface(
                    shape = BloomShape(10.dp),
                    color = bloom.pane,
                    border = BorderStroke(1.dp, bloom.rule),
                    modifier = Modifier.widthIn(min = 96.dp, max = 260.dp),
                ) {
                    Column(Modifier.padding(horizontal = 10.dp, vertical = 7.dp)) {
                        Text(item.optString("label"), color = bloom.dim, style = MaterialTheme.typography.labelSmall)
                        Text(item.cell("value"), color = bloom.ink, fontWeight = FontWeight.SemiBold)
                    }
                }
            }
        }
        "table" -> Table(node)
        "chart" -> Chart(node)
        "log_stream" -> Diff(node.optJSONArray("lines").strings().joinToString("\n"), log = true)
        "markdown" -> MarkdownView(node.optString("text"))
        "diff" -> Diff(node.optString("text"))
        "button" -> PluginButton(label, active) { act(node, null) }
        "toggle" -> Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(label)
            Switch(checked = node.optBoolean("checked"), enabled = active, onCheckedChange = { act(node, it) })
        }
        "select" -> Select(label, node.optJSONArray("options").objects(), node.optString("selected"), active) { act(node, it) }
        "form" -> PluginForm(node, active, act)
    }
}

@Composable
private fun Select(label: String, options: List<JSONObject>, value: String, active: Boolean, select: (String) -> Unit) {
    var expanded by remember { mutableStateOf(false) }
    val current = options.firstOrNull { it.optString("value") == value }?.optString("label")
    Box {
        PluginButton(listOfNotNull(label, current).joinToString(" · "), active) { expanded = true }
        DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
            for (item in options) DropdownMenuItem(text = { Text(item.optString("label")) }, onClick = {
                expanded = false
                select(item.optString("value"))
            })
        }
    }
}

@Composable
private fun PluginForm(node: JSONObject, active: Boolean, act: WidgetAction) {
    val fields = node.optJSONArray("fields").objects()
    val values = remember(node.optJSONArray("fields")?.toString()) { mutableStateMapOf<String, Any?>() }
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(node.optString("label"), fontWeight = FontWeight.SemiBold)
        for (field in fields) {
            val name = field.optString("name")
            val label = field.optString("label")
            val value = if (values.containsKey(name)) values[name] else field.opt("value")?.takeUnless { it == JSONObject.NULL }
            key(name) {
                when (field.optString("type")) {
                    "toggle" -> Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text(label)
                        Switch(checked = value == true, onCheckedChange = { values[name] = it }, enabled = active)
                    }
                    "select" -> Select(label, field.optJSONArray("options").objects(), value?.toString().orEmpty(), active) { values[name] = it }
                    else -> OutlinedTextField(
                        value = value?.toString().orEmpty(), onValueChange = { values[name] = it },
                        enabled = active, label = { Text(label) }, singleLine = true,
                        keyboardOptions = KeyboardOptions(keyboardType = if (field.optString("type") == "number")
                            KeyboardType.Decimal else KeyboardType.Text),
                    )
                }
            }
        }
        PluginButton(node.optString("submit", UiText.plugin_submit), active) {
            val result = JSONObject()
            for (field in fields) {
                val name = field.optString("name")
                val value = if (values.containsKey(name)) values[name] else field.opt("value")
                result.put(name, when (field.optString("type")) {
                    "toggle" -> value == true
                    "number" -> value?.toString()?.toDoubleOrNull()?.takeIf(Double::isFinite) ?: JSONObject.NULL
                    else -> value?.takeUnless { it == JSONObject.NULL }?.toString().orEmpty()
                })
            }
            act(node, result)
        }
    }
}

@Composable
private fun Table(node: JSONObject) {
    val bloom = LocalBloomColors.current
    val headers = node.optJSONArray("columns").strings()
    val rows = node.optJSONArray("rows").arrays().map { it.strings() }
    val columns = maxOf(headers.size, rows.maxOfOrNull { it.size } ?: 0)
    Surface(
        shape = BloomShape(12.dp),
        color = bloom.pane,
        border = BorderStroke(1.dp, bloom.rule),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(Modifier.fillMaxWidth()) {
            if (columns > 3 && rows.isNotEmpty()) {
                rows.forEachIndexed { index, row ->
                    if (index > 0) HorizontalDivider(thickness = 1.dp, color = bloom.rule)
                    Column(
                        Modifier
                            .fillMaxWidth()
                            .background(if (index % 2 == 0) bloom.soft else Color.Transparent)
                            .padding(horizontal = 10.dp, vertical = 8.dp),
                        verticalArrangement = Arrangement.spacedBy(2.dp),
                    ) {
                        repeat(columns) { c ->
                            headers.getOrNull(c)?.let {
                                Text(it, style = MaterialTheme.typography.labelSmall, color = bloom.dim)
                            }
                            Text(row.getOrNull(c).orEmpty(), style = MaterialTheme.typography.bodySmall, color = bloom.ink)
                        }
                    }
                }
            } else {
                (listOf(headers) + rows).forEachIndexed { index, row ->
                    if (index > 0) HorizontalDivider(thickness = 1.dp, color = bloom.rule)
                    Row(
                        Modifier
                            .fillMaxWidth()
                            .background(if (index == 0) bloom.pale else Color.Transparent),
                    ) {
                        repeat(columns) { c ->
                            Text(
                                row.getOrNull(c).orEmpty(),
                                modifier = Modifier.weight(1f).padding(horizontal = 9.dp, vertical = 7.dp),
                                style = if (index == 0) MaterialTheme.typography.labelSmall else MaterialTheme.typography.bodySmall,
                                color = if (index == 0) bloom.dim else bloom.ink,
                                fontWeight = if (index == 0) FontWeight.SemiBold else FontWeight.Normal,
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun Diff(text: String, log: Boolean = false) {
    val bloom = LocalBloomColors.current
    Surface(
        shape = BloomShape(10.dp),
        color = bloom.pane,
        border = BorderStroke(1.dp, bloom.rule),
        modifier = Modifier.fillMaxWidth(),
    ) {
        SelectionContainer {
            Column(
                Modifier
                    .fillMaxWidth()
                    .heightIn(max = 220.dp)
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = 10.dp, vertical = 8.dp),
            ) {
                for (line in text.lines()) Text(
                    line, fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall,
                    color = when {
                        !log && line.startsWith("-") -> bloom.error
                        !log && line.startsWith("+") -> bloom.ok
                        else -> bloom.ink
                    },
                )
            }
        }
    }
}

private data class Point(val label: String, val value: Float)
private data class Candle(val label: String, val open: Float, val high: Float, val low: Float, val close: Float)

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Chart(node: JSONObject) {
    val bloom = LocalBloomColors.current
    val data = node.optJSONObject("data") ?: return
    val type = data.optString("chart")
    val series = data.optJSONArray("series").objects()
    val points = series.map { s -> s.optJSONArray("points").arrays().map { p -> Point(p.optString(0), p.optDouble(1).toFloat()) } }
    val candles = data.optJSONArray("candles").arrays().map { p ->
        Candle(p.optString(0), p.optDouble(1).toFloat(), p.optDouble(2).toFloat(), p.optDouble(3).toFloat(), p.optDouble(4).toFloat())
    }
    val labels = (points.flatten().map { it.label } + candles.map { it.label }).distinct()
    val values = points.flatten().map { it.value } + candles.flatMap { listOf(it.open, it.high, it.low, it.close) }
    val label = node.optString("label")
    val colors = listOf(bloom.accent, Color(0xff4b9869), Color(0xffb0754a), Color(0xff9172c7),
        bloom.error, Color(0xff398ea9), Color(0xff82914f), Color(0xffa87996))
    if (values.isEmpty()) return
    Column(verticalArrangement = Arrangement.spacedBy(5.dp)) {
        if (label.isNotEmpty()) Text(label, fontWeight = FontWeight.SemiBold)
        Canvas(Modifier.fillMaxWidth().height(150.dp).semantics { contentDescription = label.ifBlank { type } }) {
            val base = if (type == "bar" || type == "area") 0f else values.first()
            val low = minOf(base, values.min())
            val high = maxOf(base, values.max())
            val range = (high - low).takeIf { it > 0f } ?: 1f
            val step = size.width / labels.size.coerceAtLeast(1)
            val index = labels.withIndex().associate { it.value to it.index }
            fun x(value: String) = ((index[value] ?: 0) + .5f) * step
            fun y(value: Float) = size.height - 6.dp.toPx() - (value - low) / range * (size.height - 12.dp.toPx())
            for (v in listOf(low, low + (high - low) / 2, high)) {
                drawLine(bloom.mute.copy(alpha = .32f), Offset(0f, y(v)), Offset(size.width, y(v)))
            }
            for (c in candles) {
                val color = if (c.close >= c.open) colors[1] else bloom.error
                drawLine(color, Offset(x(c.label), y(c.high)), Offset(x(c.label), y(c.low)), 1.5.dp.toPx())
                drawRect(color, Offset(x(c.label) - step * .24f, minOf(y(c.open), y(c.close))),
                    Size(step * .48f, maxOf(1f, abs(y(c.open) - y(c.close)))))
            }
            for ((i, dataset) in points.withIndex()) {
                if (dataset.isEmpty()) continue
                val color = colors[i % colors.size]
                if (type == "bar") {
                    val width = step * .8f / points.size
                    for (p in dataset) drawRect(color, Offset(x(p.label) - step * .4f + i * width, minOf(y(0f), y(p.value))),
                        Size(width, maxOf(1f, abs(y(p.value) - y(0f)))))
                } else {
                    val path = Path().apply {
                        moveTo(x(dataset.first().label), y(dataset.first().value))
                        for (p in dataset.drop(1)) lineTo(x(p.label), y(p.value))
                    }
                    drawPath(path, color, style = Stroke(2.dp.toPx()))
                    if (dataset.size == 1) drawCircle(color, 3.dp.toPx(), Offset(x(dataset[0].label), y(dataset[0].value)))
                    if (type == "area") {
                        path.lineTo(x(dataset.last().label), y(0f))
                        path.lineTo(x(dataset.first().label), y(0f))
                        path.close()
                        drawPath(path, color.copy(alpha = .24f))
                    }
                }
            }
        }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            series.forEachIndexed { i, s -> Text(s.optString("label"), color = colors[i % colors.size], style = MaterialTheme.typography.labelSmall) }
        }
    }
}
