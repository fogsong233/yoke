package fogsong.yoke.ui.screens.chat

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import fogsong.yoke.core.UiText
import fogsong.yoke.data.media.ImageLoader
import fogsong.yoke.data.model.AgentInfo
import fogsong.yoke.data.model.ChatMessage
import fogsong.yoke.data.model.ForwardRef
import fogsong.yoke.ui.screens.chat.components.UserMessageBubble
import fogsong.yoke.ui.theme.LocalBloomColors

@Composable
internal fun OutgoingBubble(
    item: OutgoingMessage,
    agents: List<AgentInfo>,
    imageLoader: ImageLoader,
    outbox: ChatOutbox,
    reselect: () -> Unit,
    onCopied: (String) -> Unit,
) {
    val bloom = LocalBloomColors.current
    val draft = item.draft
    val message = ChatMessage(
        id = item.id,
        kind = "user",
        content = draft.text,
        recipientId = draft.recipient,
        forwardRef = draft.quote?.let { quote ->
            val author = agents.find { it.id == quote.agentId }?.name ?: quote.agentId ?: UiText.you
            ForwardRef(quote.id, author, "", quote.content)
        },
    )
    Column(horizontalAlignment = Alignment.End, modifier = Modifier.fillMaxWidth()) {
        UserMessageBubble(
            message, agents, imageLoader,
            onCancelQueued = {}, onDownloadUrl = { _, _ -> }, onCopied = onCopied,
            pendingFiles = draft.files.map { it.name },
        )
        val style = MaterialTheme.typography.labelSmall
        if (item.status == DeliveryStatus.SENDING) {
            Text(UiText.sending, Modifier.padding(top = 4.dp, end = 6.dp), style = style, color = bloom.dim)
        } else {
            val restored = item.status == DeliveryStatus.UNCONFIRMED
            val needImages = item.needsImages
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(if (restored) UiText.deliveryUnconfirmed else UiText.could_not_send_message, Modifier.weight(1f, fill = false), style = style, color = bloom.error)
                Text(UiText.discard, Modifier.clickable { outbox.discard(item) }.padding(10.dp), style = style, color = bloom.dim)
                Text(if (needImages) UiText.reselect_and_send else UiText.retry,
                    Modifier.clickable { if (needImages) reselect() else outbox.retry(item) }.padding(10.dp),
                    style = style, color = bloom.accent)
            }
        }
    }
}
