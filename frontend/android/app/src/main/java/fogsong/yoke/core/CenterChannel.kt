package fogsong.yoke.core

import fogsong.yoke.kernel.DeviceChannel
import fogsong.yoke.kernel.DeviceKernel as K
import java.util.UUID
import org.json.JSONObject

internal data class CenterCall(
    val method: String, val payload: JSONObject?, val id: String?, val live: () -> Boolean = { true },
)
internal data class CenterReceipt(val outgoing: List<JSONObject> = emptyList(), val call: CenterCall? = null,
    val response: JSONObject? = null, val restores: List<CenterCall> = emptyList())
internal typealias CenterReply = (Any?, String?) -> Unit

// The process tree is tied to the Android socket. Only empty sequence
// placeholders survive reconnect, so there is no Android payload outbox.
internal class CenterChannel(private val epoch: String = UUID.randomUUID().toString()) {
    private val flow = DeviceChannel()
    private var peer: String? = null
    private val restores = mutableListOf<CenterCall>()
    val registered get() = flow.registered == 1L
    val negotiated get() = flow.negotiated == 1L
    val acknowledged get() = flow.acknowledged
    val sent get() = flow.sent
    val canStream get() = flow.canStream == 1L
    val windowFull get() = flow.windowFull == 1L

    fun open(): JSONObject {
        restores.clear()
        flow.step(K.CH_OPEN, MAX_WINDOW.toLong(), 1, 0)
        return json("epoch" to epoch, "received" to flow.received).apply { peer?.let { put("peer", it) } }
    }

    fun settings(capabilities: JSONObject) =
        send(json("method" to "settings", "payload" to capabilities), K.CH_SETTINGS)

    fun notify(method: String, payload: JSONObject) =
        send(json("method" to method, "payload" to payload))

    fun call(id: String, method: String, payload: JSONObject) =
        send(json("id" to id, "method" to method, "payload" to payload))

    fun probe() = send(json("payload" to null))

    fun reply(id: String, value: Any?, error: String?, code: FailureCode? = null) = send(json("id" to id).apply {
        if (error == null) put("payload", value ?: JSONObject.NULL) else {
            put("error", error)
            code?.let { put("code", it.wire) }
        }
    })

    fun receive(packet: JSONObject, capabilities: () -> JSONObject): CenterReceipt {
        if (!negotiated || packet.has("ack")) {
            val outgoing = mutableListOf<JSONObject>()
            val result = if (!negotiated) {
                val nextPeer = uuid(packet.requiredString("epoch"))
                val other = packet.string("peer")?.let(::uuid)
                flow.step(K.CH_HELLO, (peer == nextPeer).bit(), (other == epoch).bit(),
                    requireNotNull(packet.integer("received"))).also { action ->
                    when (action) {
                        K.CH_RESET -> peer = nextPeer
                        K.CH_RESUME -> for (seq in acknowledged + 1..sent) {
                            outgoing.add(json("seq" to seq, "payload" to null))
                        }
                    }
                }
            } else flow.step(K.CH_ACK, requireNotNull(packet.integer("ack")))
            require(result >= 0) { "Invalid Center acknowledgement" }
            if (flow.needSettings == 1L) outgoing.add(settings(capabilities()))
            val ready = if (result == K.CH_REGISTERED) restores.toList().also { restores.clear() } else emptyList()
            return CenterReceipt(outgoing, restores = ready)
        }

        val seq = requireNotNull(packet.integer("seq"))
        val id = packet.string("id")?.let(::uuid)
        val method = packet.string("method")
        val payload = packet.optJSONObject("payload")
        val key = if (method == "action") "action." + payload?.string("action") else method
        val kind = if (key in recovery) K.CH_RESTORE else K.CH_EPHEMERAL
        val action = flow.step(K.CH_PACKET, seq, (method != null).bit(), (id != null).bit(), kind.toLong())
        require(action >= 0) { "Invalid Center sequence" }
        val outgoing = listOf(json("ack" to flow.received))
        fun call() = CenterCall(requireNotNull(method), payload, id)
        when (action) {
            K.CH_DEFER -> restores.add(call())
            K.CH_DISPATCH -> return CenterReceipt(outgoing, call = call())
            K.CH_RESOLVE -> return CenterReceipt(outgoing, response = packet)
        }
        return CenterReceipt(outgoing)
    }

    private fun send(packet: JSONObject, kind: Int = K.CH_EPHEMERAL): JSONObject {
        require(flow.step(K.CH_SEND, kind.toLong()) >= 0) { "Center acknowledgement window is full" }
        return packet.put("seq", sent)
    }

    private fun Boolean.bit() = if (this) 1L else 0L

    private fun uuid(value: String): String = value.also {
        require(UUID.fromString(it).toString().equals(it, ignoreCase = true)) { "Invalid Center channel ID" }
    }

    companion object {
        const val MAX_WINDOW = K.CH_WINDOW
        private val recovery = K.CH_RECOVERY.split("/")
    }
}
