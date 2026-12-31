package fogsong.yoke.control

import fogsong.yoke.core.UiText
import fogsong.yoke.core.DeviceSetupGuide
import fogsong.yoke.ui.YokeTheme
import fogsong.yoke.ui.configureImmersiveEdgeToEdge

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.provider.Settings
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
import fogsong.yoke.ui.theme.BloomShape
import fogsong.yoke.ui.theme.LocalBloomColors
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

internal fun screenPromptChannel(id: String, name: String) =
    NotificationChannel(id, name, NotificationManager.IMPORTANCE_HIGH).apply {
        enableVibration(true)
        setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION),
            AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION).build())
    }

@Suppress("DEPRECATION")
internal fun Notification.Builder.screenPromptAlert(review: PendingIntent): Notification.Builder =
    setCategory(Notification.CATEGORY_CALL).setPriority(Notification.PRIORITY_MAX)
        .setContentIntent(review).setFullScreenIntent(review, true)

internal fun canNotifyScreenPrompt(context: Context, manager: NotificationManager, channel: String): Boolean =
    (Build.VERSION.SDK_INT < 33 || context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) ==
        PackageManager.PERMISSION_GRANTED) && manager.areNotificationsEnabled() &&
        (manager.getNotificationChannel(channel)?.importance ?: NotificationManager.IMPORTANCE_NONE) >
            NotificationManager.IMPORTANCE_NONE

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
    private var review: String? = null

    fun show(prompt: ScreenPrompt) { current = prompt }
    fun clear() { current = null }

    fun match(token: String?, now: Long = SystemClock.elapsedRealtime()): ScreenPrompt? =
        current?.takeIf { it.token == token && it.deadline > now }

    fun claim(token: String): Boolean {
        if (review == token || match(token) == null) return false
        review = token
        return true
    }

    fun release(token: String) {
        if (review == token) review = null
    }
}

internal abstract class ScreenPromptActivity(private val slot: PromptSlot) : ComponentActivity() {
    private var settled = false
    private var claimed: String? = null
    private var reviewToken: String? = null
    private var fullScreenAllowed by mutableStateOf(true)
    private var overlayAllowed by mutableStateOf(true)
    private var bannerAllowed by mutableStateOf(true)
    protected abstract val channelId: String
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
        claimed?.let(slot::release)
        super.onDestroy()
    }

    override fun onStart() {
        super.onStart()
        slot.match(token)?.token?.let { active ->
            reviewToken = active
            visibleReviews[active] = (visibleReviews[active] ?: 0) + 1
            visibilityChanged?.invoke()
        }
    }

    override fun onStop() {
        reviewToken?.let { active ->
            val count = (visibleReviews[active] ?: 1) - 1
            if (count == 0) visibleReviews.remove(active) else visibleReviews[active] = count
            reviewToken = null
            visibilityChanged?.invoke()
        }
        super.onStop()
    }

    override fun onResume() {
        super.onResume()
        val manager = getSystemService(NotificationManager::class.java)
        fullScreenAllowed = Build.VERSION.SDK_INT < 34 || manager.canUseFullScreenIntent()
        bannerAllowed = manager.areNotificationsEnabled() &&
            (manager.getNotificationChannel(channelId)?.importance ?: NotificationManager.IMPORTANCE_NONE) >=
                NotificationManager.IMPORTANCE_HIGH
        overlayAllowed = Settings.canDrawOverlays(this)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        window.decorView.filterTouchesWhenObscured = true
        configureImmersiveEdgeToEdge(this)
        val request = token
        if (request == null || !slot.claim(request)) {
            settled = true
            finish()
            return
        }
        claimed = request
        if (Build.VERSION.SDK_INT >= 27) {
            setShowWhenLocked(true)
            setTurnScreenOn(true)
        }
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() = decide(false)
        })
        val guide = DeviceSetupGuide(this)
        setContent {
            val prompt = slot.match(token)
            if (prompt == null) {
                LaunchedEffect(Unit) { finish() }
            } else YokeTheme {
                val settings = when {
                    !bannerAllowed -> UiText.remote_notification_banners to { guide.notificationChannel(channelId) }
                    !fullScreenAllowed -> UiText.remote_full_screen_alerts to guide::fullScreenNotifications
                    !overlayAllowed && prompt.controller == LeaseHolder.AI ->
                        UiText.floating_emergency_stop to guide::overlay
                    else -> null
                }
                ScreenPromptCard(prompt, waiting, ::decide, ::decideScope, settings)
            }
        }
    }

    companion object {
        private val visibleReviews = mutableMapOf<String, Int>()
        val reviewVisible: Boolean get() = visibleReviews.isNotEmpty()
        var visibilityChanged: (() -> Unit)? = null
        fun isReviewing(token: String?) = token != null && visibleReviews.containsKey(token)
    }
}

@Composable
internal fun ScreenPromptCard(
    prompt: ScreenPrompt, waiting: Boolean, decide: (Boolean) -> Unit,
    decideScope: (AiControlScope?) -> Unit = { decide(it != null) },
    settings: Pair<String, () -> Unit>? = null,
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
                settings?.let { (label, open) ->
                    TextButton(onClick = open) { Text(label) }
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
