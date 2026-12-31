package fogsong.yoke.surface

import fogsong.yoke.core.json
import fogsong.yoke.core.string
import org.json.JSONObject

internal data class PhoneApproval(val kind: Kind, val status: Status, val leaseId: String? = null) {
    enum class Kind(val wire: String) { PROJECTION("projection"), CONTROL("control") }
    enum class Status(val wire: String) { WAITING("waiting"), NOTIFICATIONS_BLOCKED("notifications_blocked") }

    fun json(): JSONObject = json("kind" to kind.wire, "status" to status.wire).apply {
        leaseId?.let { put("leaseId", it) }
    }

    companion object {
        fun read(value: JSONObject?): PhoneApproval? {
            val kind = Kind.entries.firstOrNull { it.wire == value?.string("kind") } ?: return null
            val status = Status.entries.firstOrNull { it.wire == value?.string("status") } ?: return null
            val leaseId = value?.string("leaseId")
            if (kind == Kind.CONTROL && leaseId.isNullOrBlank()) return null
            return PhoneApproval(kind, status, leaseId)
        }
    }
}
