package com.arteam.node.control

import com.arteam.node.core.UiText
import com.arteam.node.ui.ArteamTheme
import com.arteam.node.ui.configureImmersiveEdgeToEdge

import android.os.Bundle
import android.os.SystemClock
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.background
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Cast
import androidx.compose.material.icons.rounded.Security
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import com.arteam.node.ui.theme.BloomShape
import com.arteam.node.ui.theme.LocalBloomColors
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay

internal const val PROMPT_TIMEOUT_MS = 30_000L

internal data class ScreenPrompt(
    val token: String,
    val origin: String,
    val deadline: Long,
    val controller: LeaseHolder? = null,
    val workspace: String? = null,
    val ttlMs: Long = 0,
    val aiCapture: Boolean = false,
    val aiConsent: PendingAiConsent? = null,
) {
    val title get() = when (controller) {
        LeaseHolder.AI -> UiText.allow_ai_to_control_this_phone
        LeaseHolder.HUMAN -> UiText.allow_a_remote_user_to_take_control
        null -> if (aiCapture) UiText.allow_ai_to_view_the_screen else UiText.share_your_phone_screen
    }

    val description get() = aiConsent?.intent ?: when (controller) {
        null -> UiText.after_confirmation_your_entire_screen_will_be
        else -> {
            val seconds = (ttlMs + 999) / 1_000
            val stop = if (controller == LeaseHolder.AI) UiText.floating_bar_or_notification else UiText.notification
            UiText.allow_reading_the_interface_tapping_and_typing(seconds, stop)
        }
    }

    fun remainingSeconds(now: Long) = ((deadline - now).coerceAtLeast(0) + 999) / 1_000
}

// Both review activities live in :node. Only the opaque token crosses an Intent boundary.
// Process death, withdrawal or replacement invalidates even a pending system activity result.
internal class PromptSlot {
    var current by mutableStateOf<ScreenPrompt?>(null)
        private set

    fun show(prompt: ScreenPrompt) { current = prompt }
    fun clear() { current = null }

    fun match(token: String?, now: Long = SystemClock.elapsedRealtime()): ScreenPrompt? =
        current?.takeIf { it.token == token && it.deadline > now }
}

internal abstract class ScreenPromptActivity(private val slot: PromptSlot) : ComponentActivity() {
    private var settled = false
    private var counted = false
    protected val token get() = intent.getStringExtra("token")
    protected abstract fun decide(allow: Boolean)
    protected open fun decideScope(scope: AiControlScope?) = decide(scope != null)
    protected open val waiting: Boolean get() = false

    protected fun finishOnce(deliver: (ScreenPrompt) -> Unit) {
        if (settled) return
        settled = true
        slot.match(token)?.let(deliver)
        if (!isFinishing) finish()
    }

    override fun onDestroy() {
        if (isFinishing && !settled) decide(false)
        super.onDestroy()
    }

    override fun onStart() {
        super.onStart()
        if (slot.match(token) != null) {
            counted = true
            visibleReviews++
        }
    }

    override fun onStop() {
        if (counted) {
            counted = false
            visibleReviews--
        }
        super.onStop()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        window.decorView.filterTouchesWhenObscured = true
        configureImmersiveEdgeToEdge(this)
        if (slot.match(token) == null) {
            finish()
            return
        }
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() = decide(false)
        })
        setContent {
            val prompt = slot.match(token)
            if (prompt == null) {
                LaunchedEffect(Unit) { finish() }
            } else ArteamTheme {
                ScreenPromptCard(prompt, waiting, ::decide, ::decideScope)
            }
        }
    }

    companion object {
        private var visibleReviews = 0
        val reviewVisible: Boolean get() = visibleReviews > 0
    }
}

@Composable
internal fun ScreenPromptCard(
    prompt: ScreenPrompt, waiting: Boolean, decide: (Boolean) -> Unit,
    decideScope: (AiControlScope?) -> Unit = { decide(it != null) },
) {
    var remaining by remember(prompt.token) { mutableStateOf(prompt.remainingSeconds(SystemClock.elapsedRealtime())) }
    LaunchedEffect(prompt.token) {
        while (remaining > 0) {
            delay(500)
            remaining = prompt.remainingSeconds(SystemClock.elapsedRealtime())
        }
        decide(false)
    }
    val ai = prompt.aiConsent
    val bloom = LocalBloomColors.current
    Box(
        modifier = Modifier.fillMaxSize().safeDrawingPadding().verticalScroll(rememberScrollState()).padding(16.dp),
        contentAlignment = Alignment.Center,
    ) {
        Surface(
            color = bloom.pane,
            shape = BloomShape(32.dp),
            modifier = Modifier.widthIn(max = 440.dp).fillMaxWidth(),
        ) {
            Column(Modifier.padding(24.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Icon(
                        if (prompt.controller == null) Icons.Rounded.Cast else Icons.Rounded.Security,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.primary,
                        modifier = Modifier.size(28.dp),
                    )
                    Spacer(Modifier.weight(1f))
                    Text(UiText.expires_in_seconds(remaining), style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                Text(prompt.title, style = if (ai == null) MaterialTheme.typography.headlineSmall else MaterialTheme.typography.titleSmall, color = bloom.dim)
                if (ai != null) {
                    Text(ai.intent, style = MaterialTheme.typography.headlineSmall, color = bloom.strong)
                    Text(ai.toolName, style = MaterialTheme.typography.labelLarge, color = bloom.ink,
                        modifier = Modifier.background(bloom.soft, BloomShape(16.dp)).padding(horizontal = 12.dp, vertical = 6.dp))
                }
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(prompt.origin.ifBlank { UiText.yoke_local }, style = MaterialTheme.typography.titleSmall,
                        color = MaterialTheme.colorScheme.primary)
                    prompt.workspace?.let {
                        Text(UiText.workspace(it), style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
                if (ai != null) {
                    for (choice in ai.scopes) {
                        val preferred = choice == ai.suggestedScope && choice != AiControlScope.ALWAYS_ALLOW
                        Surface(onClick = { decideScope(choice) }, enabled = remaining > 0 && !waiting,
                            shape = BloomShape(24.dp), modifier = Modifier.fillMaxWidth(),
                            color = if (preferred) bloom.accent else bloom.soft,
                            contentColor = if (preferred) bloom.on else bloom.ink) {
                            Column(Modifier.padding(horizontal = 20.dp, vertical = 14.dp)) {
                                Text(UiText.allowScope(choice), style = MaterialTheme.typography.titleMedium)
                                if (choice == AiControlScope.ALWAYS_ALLOW) {
                                    Text(UiText.ai_control_automatic, style = MaterialTheme.typography.bodySmall, color = bloom.dim)
                                }
                            }
                        }
                    }
                    TextButton(onClick = { decideScope(null) }, modifier = Modifier.fillMaxWidth()) {
                        Text(UiText.decline, color = bloom.error)
                    }
                    return@Column
                }
                Text(prompt.description, style = MaterialTheme.typography.bodyMedium)
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(12.dp, Alignment.End),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    TextButton(onClick = { decide(false) }) { Text(UiText.decline) }
                    Button(onClick = { decide(true) }, enabled = remaining > 0 && !waiting) {
                        Text(when {
                            waiting -> UiText.waiting_for_system_confirmation
                            prompt.controller == null -> UiText.continue_sharing
                            else -> UiText.allow_this_session
                        })
                    }
                }
            }
        }
    }
}
