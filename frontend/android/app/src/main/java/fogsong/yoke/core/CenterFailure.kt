package fogsong.yoke.core

import java.util.concurrent.CompletionException

internal enum class FailureCode(val wire: String, val text: String) {
    DENIED("denied", "Transfer access revoked"),
    LINK_LOST("link_lost", "WebRTC connection lost"),
    CHANNEL_LOST("channel_lost", "WebRTC channel lost"),
    OFFLINE("offline", "Device offline"),
    CHANNEL_USED("channel_used", "Channel already used"),
    LINK_EXISTS("link_exists", "Peer connection already exists"),
    RELAY_UNAVAILABLE("relay_unavailable", "Direct connection failed. TURN is not configured."),
    CAPACITY("capacity", "Too many peer connections"),
    FILE_EXISTS("file_exists", "File already exists"),
    BUSY("busy", "Transfer busy"),
    INVALID_OFFSET("invalid_offset", "Unexpected transfer offset"),
    EXPIRED("expired", "Unknown or expired transfer"),
    INVALID_CHUNK("invalid_chunk", "Invalid transfer chunk"),
    INCOMPLETE("incomplete", "Incomplete transfer"),
    SOURCE_CHANGED("source_changed", "Source changed"),
    CHECKSUM("checksum", "Transfer checksum mismatch"),
    TOO_LARGE("too_large", "File exceeds transfer limit"),
    TOO_MANY("too_many", "Too many transfers"),
    NOT_REGULAR("not_regular", "Expected an unlinked regular file"),
    INVALID_NAME("invalid_name", "Invalid or private transfer name"),
    INVALID_DIRECTORY("invalid_directory", "Linked or invalid transfer directory"),
    PRIVATE_WORKSPACE("private_workspace", "Private or linked workspace"),
    RAW_TOO_LARGE("raw_too_large", "Files of 10 MB or more require a peer download.");

    fun require(valid: Boolean) {
        if (!valid) throw InvalidRequest(this)
    }

    fun check(valid: Boolean) {
        if (!valid) throw FailedOperation(this)
    }
}

internal sealed interface CodedFailure { val code: FailureCode }
internal class InvalidRequest(override val code: FailureCode) : IllegalArgumentException(code.text), CodedFailure
internal open class FailedOperation(override val code: FailureCode, message: String = code.text) :
    IllegalStateException(message), CodedFailure

internal class CenterResponder(private val send: (Any?, String?, FailureCode?) -> Unit) : CenterReply {
    override fun invoke(value: Any?, error: String?) = send(value, error, null)

    fun fail(error: Throwable?, fallback: String) {
        val cause = (error as? CompletionException)?.cause ?: error
        val message = when (cause) {
            is IllegalArgumentException, is IllegalStateException -> cause.message ?: fallback
            else -> fallback
        }
        send(null, message, (cause as? CodedFailure)?.code)
    }
}
