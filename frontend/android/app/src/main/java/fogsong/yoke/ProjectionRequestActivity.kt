package fogsong.yoke

import fogsong.yoke.control.PROMPT_TIMEOUT_MS
import fogsong.yoke.control.PromptSlot
import fogsong.yoke.control.ScreenPrompt
import fogsong.yoke.control.ScreenPromptActivity
import fogsong.yoke.control.canNotifyScreenPrompt
import fogsong.yoke.control.screenPromptAlert
import fogsong.yoke.control.screenPromptChannel
import fogsong.yoke.core.NodeIpc
import fogsong.yoke.core.UiText

import android.app.Activity
import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.media.projection.MediaProjectionConfig
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import java.util.UUID

private val projectionPrompt = PromptSlot()

internal fun projectionReview(context: Context, token: String) =
    Intent(context, ProjectionRequestActivity::class.java).putExtra("token", token)

internal fun projectionDenied(context: Context, token: String) =
    Intent(context, AndroidNodeService::class.java).setAction(NodeIpc.PROJECTION_DENIED).putExtra("token", token)

internal class ProjectionPromptNotification(private val context: Context) {
    private val manager = context.getSystemService(NotificationManager::class.java)

    init {
        manager.createNotificationChannel(screenPromptChannel(CHANNEL, UiText.yoke_screen_sharing_request))
        dismiss()
    }

    val pending get() = projectionPrompt.current != null
    val pendingToken get() = projectionPrompt.current?.token

    fun begin(origin: String, ai: Boolean): String {
        val token = UUID.randomUUID().toString()
        projectionPrompt.show(ScreenPrompt(token, origin, SystemClock.elapsedRealtime() + PROMPT_TIMEOUT_MS, aiCapture = ai))
        return token
    }

    fun accepts(token: String?) = projectionPrompt.match(token) != null

    fun show(token: String): Boolean {
        val prompt = projectionPrompt.match(token) ?: return false
        if (!canNotifyScreenPrompt(context, manager, CHANNEL)) return false
        val flags = PendingIntent.FLAG_CANCEL_CURRENT or PendingIntent.FLAG_IMMUTABLE
        val review = PendingIntent.getActivity(context, ID,
            projectionReview(context, token).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), flags)
        val deny = PendingIntent.getService(context, ID, projectionDenied(context, token), flags)
        val notice = Notification.Builder(context, CHANNEL)
            .setSmallIcon(android.R.drawable.ic_menu_view)
            .screenPromptAlert(review)
            .setContentTitle(prompt.title)
            .setContentText(prompt.origin.ifBlank { UiText.yoke_local })
            .setDeleteIntent(deny)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setAutoCancel(true)
            .setTimeoutAfter((prompt.deadline - SystemClock.elapsedRealtime()).coerceAtLeast(1))
            .addAction(Notification.Action.Builder(null, UiText.decline, deny).build())
            .addAction(Notification.Action.Builder(null, UiText.review_request, review).build())
            .build()
        return runCatching { manager.notify(ID, notice) }.isSuccess
    }

    fun dismiss() {
        projectionPrompt.clear()
        manager.cancel(ID)
    }

    companion object {
        internal const val CHANNEL = "yoke-projection-requests"
        private const val ID = 83
    }
}

internal class ProjectionRequestActivity : ScreenPromptActivity(projectionPrompt) {
    override val channelId get() = ProjectionPromptNotification.CHANNEL
    override var waiting by mutableStateOf(false)
        private set
    private val captureLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult(),
    ) { result ->
        complete(result.data.takeIf { result.resultCode == Activity.RESULT_OK })
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        waiting = savedInstanceState?.getBoolean("waiting") == true
        super.onCreate(savedInstanceState)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        outState.putBoolean("waiting", waiting)
        super.onSaveInstanceState(outState)
    }

    override fun decide(allow: Boolean) {
        if (!allow || projectionPrompt.match(token) == null) return complete(null)
        if (waiting || isFinishing) return
        waiting = true
        runCatching {
            val manager = getSystemService(MediaProjectionManager::class.java)
            val request = if (Build.VERSION.SDK_INT >= 34) {
                manager.createScreenCaptureIntent(MediaProjectionConfig.createConfigForDefaultDisplay())
            } else {
                manager.createScreenCaptureIntent()
            }
            captureLauncher.launch(request)
        }.onFailure { complete(null) }
    }

    private fun complete(data: Intent?) = finishOnce { prompt ->
        val submitted = data != null && runCatching {
            startForegroundService(Intent(this, AndroidNodeService::class.java)
                .setAction(NodeIpc.PROJECTION).putExtra("token", prompt.token).putExtra("projection", data))
        }.getOrNull() != null
        if (!submitted) runCatching { startService(projectionDenied(this, prompt.token)) }
    }
}
