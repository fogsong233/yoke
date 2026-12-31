package fogsong.yoke.ui.screens.permissions

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.lifecycle.Lifecycle
import fogsong.yoke.core.UiText
import fogsong.yoke.data.model.AccessDecision
import fogsong.yoke.data.model.AccessEntry
import fogsong.yoke.logic.CenterClient
import fogsong.yoke.ui.theme.BloomShape
import fogsong.yoke.ui.theme.LocalBloomColors
import kotlinx.coroutines.delay

/** Main and Settings share deferrals. A reconnect may temporarily remove all pending entries. */
internal class PermissionPrompts {
    private data class Response(val expiresAt: Long, val submittedOn: Int? = null)
    private val handled = mutableStateMapOf<Pair<String, String>, Response>()

    fun defer(origin: String, entry: AccessEntry) {
        handled[origin to entry.id] = Response(entry.expiresAt)
    }

    fun submit(origin: String, entry: AccessEntry, generation: Int) {
        handled[origin to entry.id] = Response(entry.expiresAt, generation)
    }

    fun sync(origin: String, generation: Int, rejected: Boolean) {
        handled.filter { (key, response) ->
            key.first == origin && response.submittedOn != null && (rejected || response.submittedOn != generation)
        }.keys.forEach { handled.remove(it) }
    }

    fun next(origin: String, pending: List<AccessEntry>, now: Long): AccessEntry? =
        pending.firstOrNull { it.expiresAt > now && handled[origin to it.id]?.expiresAt != it.expiresAt }

    fun prune(now: Long) {
        handled.filterValues { it.expiresAt <= now }.keys.forEach { handled.remove(it) }
    }
}

@Composable
internal fun PermissionPrompt(lifecycle: Lifecycle, client: CenterClient, prompts: PermissionPrompts) {
    val phase by lifecycle.currentStateFlow.collectAsState()
    if (phase != Lifecycle.State.RESUMED) return
    val state by client.state.collectAsState()
    val origin = state.centerOrigin ?: return
    if (!state.connected || state.authRequired) return
    LaunchedEffect(origin, state.initCount, state.permissionsError) {
        prompts.sync(origin, state.initCount, state.permissionsError != null)
    }
    val pending = state.permissions?.pending.orEmpty()
    var now by remember(origin, pending) { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(now) { prompts.prune(now) }
    val entry = prompts.next(origin, pending, now) ?: return
    LaunchedEffect(entry, now) {
        delay((entry.expiresAt - System.currentTimeMillis()).coerceAtLeast(1L))
        now = System.currentTimeMillis()
    }
    val later = { prompts.defer(origin, entry) }
    fun decide(decision: AccessDecision) {
        val current = client.state.value
        if (current.centerOrigin != origin || current.permissions?.pending?.contains(entry) != true) return
        now = System.currentTimeMillis()
        if (now < entry.expiresAt && client.decidePermission(entry.id, decision)) {
            prompts.submit(origin, entry, current.initCount)
        }
    }
    key(origin, entry.id) {
        Dialog(onDismissRequest = later) {
            val bloom = LocalBloomColors.current
            Surface(shape = BloomShape(24.dp), color = bloom.pane) {
                Column(
                    Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(20.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(UiText.agent_permissions, style = MaterialTheme.typography.labelLarge, color = bloom.dim)
                    AccessDetails(state, entry)
                    state.permissionsError?.let { Text(it, color = bloom.error) }
                    Button(onClick = { decide(AccessDecision.ONCE) }, modifier = Modifier.fillMaxWidth()) {
                        Text(UiText.allow_once)
                    }
                    OutlinedButton(onClick = { decide(AccessDecision.QUARTER_HOUR) }, modifier = Modifier.fillMaxWidth()) {
                        Text(UiText.allow_15_minutes)
                    }
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        TextButton(onClick = { decide(AccessDecision.DENY) }) { Text(UiText.decline, color = bloom.error) }
                        TextButton(onClick = later) { Text(UiText.later) }
                    }
                }
            }
        }
    }
}
