package com.arteam.node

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
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Cast
import androidx.compose.material.icons.rounded.Security
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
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
) {
    val title get() = when (controller) {
        LeaseHolder.AI -> "允许 AI 控制手机？"
        LeaseHolder.HUMAN -> "允许远程用户接管？"
        null -> if (aiCapture) "允许 AI 查看屏幕？" else "共享手机屏幕？"
    }

    val description get() = when (controller) {
        null -> "系统确认后将共享整个屏幕，可能包含敏感内容。可从本机设置随时停止。"
        else -> {
            val seconds = (ttlMs + 999) / 1_000
            val stop = if (controller == LeaseHolder.AI) "悬浮条或通知栏" else "通知栏"
            "允许读取界面、点按和输入，最长 ${seconds} 秒。可从${stop}急停。"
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
    protected val token get() = intent.getStringExtra("token")
    protected abstract fun decide(allow: Boolean)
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
                ScreenPromptCard(prompt, waiting, ::decide)
            }
        }
    }
}

@Composable
internal fun ScreenPromptCard(prompt: ScreenPrompt, waiting: Boolean, decide: (Boolean) -> Unit) {
    var remaining by remember(prompt.token) { mutableStateOf(prompt.remainingSeconds(SystemClock.elapsedRealtime())) }
    LaunchedEffect(prompt.token) {
        while (remaining > 0) {
            delay(500)
            remaining = prompt.remainingSeconds(SystemClock.elapsedRealtime())
        }
        decide(false)
    }
    Box(
        modifier = Modifier.fillMaxSize().safeDrawingPadding().verticalScroll(rememberScrollState()).padding(16.dp),
        contentAlignment = Alignment.Center,
    ) {
        Surface(
            color = MaterialTheme.colorScheme.surfaceContainerHigh,
            shape = MaterialTheme.shapes.extraLarge,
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
                    Text("${remaining} 秒后失效", style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                Text(prompt.title, style = MaterialTheme.typography.headlineSmall)
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(prompt.origin.ifBlank { "Arteam · 本机" }, style = MaterialTheme.typography.titleSmall,
                        color = MaterialTheme.colorScheme.primary)
                    prompt.workspace?.let {
                        Text("工作区  $it", style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
                Text(prompt.description, style = MaterialTheme.typography.bodyMedium)
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(12.dp, Alignment.End),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    TextButton(onClick = { decide(false) }) { Text("拒绝") }
                    Button(onClick = { decide(true) }, enabled = remaining > 0 && !waiting) {
                        Text(when {
                            waiting -> "等待系统确认"
                            prompt.controller == null -> "继续共享"
                            else -> "允许此次控制"
                        })
                    }
                }
            }
        }
    }
}
