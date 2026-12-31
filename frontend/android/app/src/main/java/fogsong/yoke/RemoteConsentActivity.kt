package fogsong.yoke

import fogsong.yoke.control.AiControlScope
import fogsong.yoke.control.LeaseHolder
import fogsong.yoke.control.PROMPT_TIMEOUT_MS
import fogsong.yoke.control.PendingAiConsent
import fogsong.yoke.control.PromptSlot
import fogsong.yoke.control.ScreenPrompt
import fogsong.yoke.control.ScreenPromptActivity
import fogsong.yoke.control.canNotifyScreenPrompt
import fogsong.yoke.control.screenPromptAlert
import fogsong.yoke.control.screenPromptChannel
import fogsong.yoke.core.NodeIpc
import fogsong.yoke.core.UiText
import fogsong.yoke.surface.CenterLeaseOffer

import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.SystemClock

private val controlPrompt = PromptSlot()

internal fun controlReview(context: Context, token: String) =
    Intent(context, RemoteConsentActivity::class.java).putExtra("token", token)

internal class RemoteControlNotification(private val context: Context) {
    private val manager = context.getSystemService(NotificationManager::class.java)

    init {
        manager.createNotificationChannel(screenPromptChannel(CHANNEL, UiText.yoke_control_request))
        dismiss()
    }

    fun show(token: String, offer: CenterLeaseOffer, origin: String): Boolean {
        val duration = minOf(offer.ttl, PROMPT_TIMEOUT_MS)
        val prompt = ScreenPrompt(token, origin, SystemClock.elapsedRealtime() + duration,
            offer.holder, offer.workspace, offer.ttl)
        controlPrompt.show(prompt)
        return notify(prompt)
    }

    val remoteToken get() = controlPrompt.current?.takeIf { it.aiConsent == null }?.token

    fun showAi(request: PendingAiConsent, deadline: Long, origin: String) {
        val prompt = ScreenPrompt(
            request.requestId, origin, deadline, LeaseHolder.AI, request.workspaceId, aiConsent = request,
        )
        controlPrompt.show(prompt)
        notify(prompt)
    }

    private fun notify(prompt: ScreenPrompt): Boolean {
        if (!canNotifyScreenPrompt(context, manager, CHANNEL)) return false
        val flags = PendingIntent.FLAG_CANCEL_CURRENT or PendingIntent.FLAG_IMMUTABLE
        val review = PendingIntent.getActivity(context, ID,
            controlReview(context, prompt.token).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), flags)
        val deny = PendingIntent.getService(context, ID, decision(context, prompt, false), flags)
        val notice = Notification.Builder(context, CHANNEL)
            .setSmallIcon(android.R.drawable.ic_menu_view)
            .screenPromptAlert(review)
            .setContentTitle(prompt.title)
            .setContentText(prompt.aiConsent?.intent ?: prompt.origin.ifBlank { UiText.yoke_local })
            .setDeleteIntent(deny)
            .setAutoCancel(true)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setTimeoutAfter((prompt.deadline - SystemClock.elapsedRealtime()).coerceAtLeast(1))
            .addAction(Notification.Action.Builder(null, UiText.decline, deny).build())
            .addAction(Notification.Action.Builder(null, UiText.review_request, review).build())
            .build()
        return runCatching { manager.notify(ID, notice) }.isSuccess
    }

    fun dismiss(token: String? = null) {
        if (token != null && controlPrompt.current?.token != token) return
        controlPrompt.clear()
        manager.cancel(ID)
    }

    companion object {
        internal const val CHANNEL = "yoke-control-requests"
        private const val ID = 82
    }
}

private fun decision(context: Context, prompt: ScreenPrompt, allow: Boolean, scope: AiControlScope? = null) =
    Intent(context, AndroidNodeService::class.java)
        .setAction(if (prompt.aiConsent == null) NodeIpc.REMOTE_DECISION else NodeIpc.AI_CONTROL_DECISION)
        .putExtra("token", prompt.token)
        .putExtra("allowed", allow)
        .putExtra("scope", scope?.name)

internal class RemoteConsentActivity : ScreenPromptActivity(controlPrompt) {
    override val channelId get() = RemoteControlNotification.CHANNEL
    override fun decide(allow: Boolean) = finishOnce { prompt ->
        runCatching { startService(decision(this, prompt, allow)) }
    }

    override fun decideScope(scope: AiControlScope?) = finishOnce { prompt ->
        runCatching { startService(decision(this, prompt, scope != null, scope)) }
    }
}
