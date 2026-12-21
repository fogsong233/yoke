package com.arteam.node.core

import com.arteam.node.runtime.CodexSelection
import com.arteam.node.runtime.http
import com.arteam.node.runtime.stream

import android.os.Handler
import android.os.SystemClock
import java.net.Proxy
import java.net.URI
import java.util.Locale
import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import kotlin.random.Random
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import org.json.JSONObject

internal const val RECOMMENDED_CENTER = "https://agent-team-center.fogsong233.workers.dev"

internal data class CenterAddress(val url: String, val origin: String) {
    val nodeUrl get() = origin.replaceFirst("http", "ws") + "/api/node"
    val isLoopback get() = URI(origin).host in setOf("127.0.0.1", "localhost")

    companion object {
        fun parse(value: String): CenterAddress? = runCatching {
            val uri = URI(value.trim())
            val scheme = requireNotNull(uri.scheme).lowercase(Locale.ROOT)
            val host = requireNotNull(uri.host).lowercase(Locale.ROOT)
            require(scheme == "https" || (scheme == "http" && host in setOf("127.0.0.1", "localhost")))
            require(uri.rawUserInfo == null && (uri.port == -1 || uri.port in 1..65535))
            val port = uri.port.takeIf { it != -1 && it != if (scheme == "https") 443 else 80 }
            val origin = "$scheme://$host${port?.let { ":$it" }.orEmpty()}"
            CenterAddress(origin + uri.toASCIIString().substring(uri.scheme.length + 3 + uri.rawAuthority.length), origin)
        }.getOrNull()
    }
}

internal data class CenterConfig(val address: CenterAddress?, val id: String, val name: String, val token: String) {
    val configured get() = address != null && token.isNotEmpty()

    fun wire() = json("url" to address?.url, "id" to id, "name" to name, "token" to token)

    fun request(): Request {
        require(configured)
        return Request.Builder().url(requireNotNull(address).nodeUrl)
            .header("X-Agent-Node", id)
            .header("X-Agent-Node-Keepalive", "channel-ack")
            .header("Authorization", "Bearer $token")
            .build()
    }

    companion object {
        private val deviceId = Regex("[A-Za-z0-9_-]{1,64}")
        private val deviceToken = Regex("[A-Za-z0-9_-]{43,256}")
        private val reservedIds = setOf(
            "local", "constructor", "__proto__", "__defineGetter__", "__defineSetter__",
            "__lookupGetter__", "__lookupSetter__", "hasOwnProperty", "isPrototypeOf",
            "propertyIsEnumerable", "toLocaleString", "toString", "valueOf",
        )

        fun parse(value: JSONObject, previous: CenterConfig? = null): CenterConfig {
            val url = value.string("url").orEmpty().trim()
            val id = value.string("id").orEmpty().trim()
            val name = value.string("name").orEmpty().trim()
            val token = value.string("token").orEmpty().trim()
            require(url.length <= 2_048) { UiText.center_address_is_too_long }
            val address = if (url.isEmpty()) null else requireNotNull(CenterAddress.parse(url)) {
                UiText.use_https_or_a_local_loopback_http
            }
            require(deviceId.matches(id) && id !in reservedIds) { UiText.use_1_64_letters_digits_underscores_or }
            require(name.isNotEmpty() && name.length <= 80 && name.none(Char::isISOControl)) { UiText.enter_this_device_s_name }
            require(token.isEmpty() || deviceToken.matches(token)) { UiText.enter_the_node_token_issued_for_this }
            require(address != null || token.isEmpty()) { UiText.enter_the_center_address_for_this_token }
            if (previous != null && token.isNotEmpty() && token == previous.token) {
                require(address?.origin == previous.address?.origin && id == previous.id) {
                    UiText.enter_a_new_token_when_changing_the
                }
            }
            return CenterConfig(address, id, name, token)
        }
    }
}

internal enum class CenterPhase(private val display: () -> String) {
    UNCONFIGURED({ UiText.not_configured }), CONNECTING({ UiText.connecting }), ONLINE({ UiText.online }), ERROR({ UiText.connection_failed });

    val label get() = display()
}

internal data class CenterStatus(val phase: CenterPhase = CenterPhase.UNCONFIGURED, val detail: String? = null) {
    fun wire() = json("state" to phase.name.lowercase(Locale.ROOT), "label" to phase.label, "detail" to detail)
}

internal enum class CenterPowerProfile(val heartbeatMs: Long, private val retryBaseMs: Long, private val retryMaxMs: Long) {
    ACTIVE(30_000, 500, 15_000),
    BACKGROUND(90_000, 4_000, 120_000),
    QUIET(120_000, 10_000, 300_000);

    fun retryDelay(failures: Int, jitter: Double): Long {
        val base = retryBaseMs * (1L shl (failures - 1).coerceIn(0, 10))
        return (base.coerceAtMost(retryMaxMs) * (0.5 + jitter * 0.5)).toLong()
    }
}

internal fun centerCapabilities(selection: CodexSelection, quota: JSONObject? = null) = json(
    "taskChat" to true,
    "codexOnly" to true,
    "peerPool" to 1,
    "peerMedia" to true,
    "accounts" to jsonArray(emptyList()),
    "defaultAccount" to null,
    "projects" to selection.projects(),
    "quota" to jsonArray(listOfNotNull(quota)),
)

internal data class CenterCall(
    val method: String, val payload: JSONObject?, val id: String?, val live: () -> Boolean = { true },
)
internal data class CenterReceipt(val outgoing: List<JSONObject> = emptyList(), val call: CenterCall? = null,
    val response: JSONObject? = null, val restores: List<CenterCall> = emptyList())
internal typealias CenterReply = (Any?, String?) -> Unit

internal fun centerHttpClient(): OkHttpClient = OkHttpClient.Builder()
    .followRedirects(false)
    .followSslRedirects(false)
    .connectTimeout(10, TimeUnit.SECONDS)
    .build()

// The Center marks a device ready only after it processes the settings notification.
internal class CenterChannel(private val epoch: String = UUID.randomUUID().toString()) {
    private var peer: String? = null
    private var received = 0L
    private var sent = 0L
    private val outbox = linkedMapOf<Long, JSONObject>()
    private var settingsSeq: Long? = null
    private var pendingSettings = false
    var registered = false
        private set
    var negotiated = false
        private set
    var acknowledged = 0L
        private set
    private val restores = mutableListOf<CenterCall>()
    val canStream get() = outbox.size < MAX_WINDOW - 32
    val windowFull: Boolean
        get() = outbox.size >= MAX_WINDOW

    fun open(): JSONObject {
        restores.clear()
        negotiated = false
        registered = false
        settingsSeq = null
        pendingSettings = false
        return json("epoch" to epoch, "received" to received).apply { peer?.let { put("peer", it) } }
    }

    fun settings(capabilities: JSONObject): JSONObject {
        val packet = notify("settings", capabilities)
        if (settingsSeq == null) settingsSeq = packet.getLong("seq")
        return packet
    }

    fun notify(method: String, payload: JSONObject) =
        send(json("method" to method, "payload" to payload))

    fun call(id: String, method: String, payload: JSONObject) =
        send(json("id" to id, "method" to method, "payload" to payload))

    // A replay placeholder requests a Channel acknowledgement without dispatching an RPC.
    fun probe() = send(json("payload" to null))

    fun reply(id: String, value: Any?, error: String?) = send(json("id" to id).apply {
        if (error == null) put("payload", value ?: JSONObject.NULL) else put("error", error)
    })

    fun receive(packet: JSONObject, capabilities: () -> JSONObject): CenterReceipt {
        if (!negotiated) {
            val nextPeer = uuid(packet.requiredString("epoch"))
            val mark = requireNotNull(packet.integer("received")).also { require(it >= 0) }
            val knownByPeer = packet.string("peer")?.let(::uuid)
            if (peer != nextPeer || knownByPeer != epoch) {
                peer = nextPeer
                received = 0
                sent = 0
                acknowledged = 0
                outbox.clear()
            } else acknowledge(mark)
            val replay = outbox.values.toList()
            negotiated = true
            return if (outbox.size < MAX_WINDOW) {
                pendingSettings = false
                CenterReceipt(replay + settings(capabilities()))
            } else {
                // Window is full: replay placeholders first and emit settings as soon as an ack frees a slot.
                pendingSettings = true
                CenterReceipt(replay)
            }
        }
        if (packet.has("ack")) {
            val mark = requireNotNull(packet.integer("ack"))
            acknowledge(mark)
            val outgoing = mutableListOf<JSONObject>()
            if (pendingSettings && outbox.size < MAX_WINDOW) {
                pendingSettings = false
                outgoing.add(settings(capabilities()))
            }
            if (settingsSeq?.let { mark >= it } == true) registered = true
            if (registered && restores.isNotEmpty()) {
                return CenterReceipt(outgoing, restores = restores.toList()).also { restores.clear() }
            }
            return CenterReceipt(outgoing)
        }
        val seq = requireNotNull(packet.integer("seq"))
        require(seq in 1..received + 1) { "Center sequence gap" }
        val id = packet.string("id")?.let(::uuid)
        val method = packet.string("method")
        var call: CenterCall? = null
        var response: JSONObject? = null
        if (seq > received) {
            received = seq
            val payload = packet.optJSONObject("payload")
            when {
                registered && method != null -> call = CenterCall(method, payload, id)
                registered && id != null -> response = packet
                // RemoteHost restores sessions before acknowledging the settings frame.
                method == "restore" || method == "restore_task" ||
                    (method == "action" && payload?.string("action") == "tools") -> {
                    require(restores.size < 4096)
                    restores.add(CenterCall(method, payload, id))
                }
            }
        }
        return CenterReceipt(listOf(json("ack" to received)), call, response)
    }

    private fun send(packet: JSONObject): JSONObject {
        require(outbox.size < MAX_WINDOW) { "Center acknowledgement window is full" }
        packet.put("seq", ++sent)
        // Center commands, frames and responses belong to the active socket; only sequence placeholders replay.
        outbox[sent] = json("seq" to sent, "payload" to null)
        return packet
    }

    private fun acknowledge(mark: Long) {
        require(mark in 0..sent) { "Invalid Center acknowledgement" }
        acknowledged = maxOf(mark, acknowledged)
        val entries = outbox.keys.iterator()
        while (entries.hasNext() && entries.next() <= mark) entries.remove()
    }

    private fun uuid(value: String): String = value.also {
        require(UUID.fromString(it).toString().equals(it, ignoreCase = true)) { "Invalid Center channel ID" }
    }

    companion object {
        const val MAX_WINDOW = 128
    }
}

internal class CenterConnection(
    private val main: Handler,
    private val capabilities: () -> JSONObject,
    private val changed: (CenterStatus) -> Unit,
    private val incoming: (CenterCall, CenterReply) -> Unit,
    private val onLinkLost: () -> Unit = {},
    private val newSocket: (OkHttpClient, Request, WebSocketListener) -> WebSocket = OkHttpClient::newWebSocket,
) : AutoCloseable {
    private class ActiveSocket {
        var ws: WebSocket? = null
        val alive = AtomicBoolean(true)
        val queuedChars = AtomicInteger()
    }

    private val http = centerHttpClient()
    private val outgoing = Executors.newSingleThreadExecutor()
    private val loopback = http.newBuilder().proxy(Proxy.NO_PROXY).build()
    private val socketLock = Any()
    @Volatile private var active: ActiveSocket? = null
    private var config: CenterConfig? = null
    private var channel = CenterChannel()
    private var lastCapabilities: String? = null
    private val receipts = linkedMapOf<Long, () -> Unit>()
    private val calls = mutableMapOf<String, CompletableFuture<String>>()
    private val events = ArrayDeque<JSONObject>()
    private var networkAvailable = true
    private var profile = CenterPowerProfile.BACKGROUND
    private var consecutiveFailures = 0
    private var failedAt: Long? = null
    private var retryJitter = 0.0
    private val retry = Runnable(::connect)
    private val deadline = Runnable {
        if (channel.windowFull) channel = CenterChannel()
        failed(UiText.center_did_not_confirm_registration)
    }
    private var lastReceived = 0L
    private var probeSeq: Long? = null
    private val heartbeat = Runnable { checkIdleConnection() }
    private val probeDeadline = Runnable { failed(UiText.connection_unconfirmed_reconnecting) }
    private var status = CenterStatus()

    val isLinkAlive: Boolean
        get() = active?.alive?.get() == true

    fun configure(next: CenterConfig) {
        val previous = config
        resetSocket()
        if (previous?.address?.origin != next.address?.origin || previous?.id != next.id) channel = CenterChannel()
        config = next
        consecutiveFailures = 0
        if (next.configured) connect() else change(CenterStatus())
    }

    fun networkChanged(available: Boolean, handoff: Boolean = false) {
        if (networkAvailable == available && !handoff) return
        networkAvailable = available
        if (config?.configured != true || config?.address?.isLoopback == true) return
        if (!available) {
            resetSocket()
            change(CenterStatus(CenterPhase.ERROR, UiText.waiting_for_network))
        } else if (active == null) {
            consecutiveFailures = 0
            connect()
        } else if (handoff) {
            sendProbe()
        }
    }

    fun setPowerProfile(next: CenterPowerProfile) {
        if (profile == next) return
        profile = next
        scheduleRetry()
        scheduleHeartbeat()
    }

    fun publishCapabilities() {
        val current = active?.takeIf { it.alive.get() } ?: return
        val ws = current.ws ?: return
        if (!channel.registered) return
        val data = capabilities()
        val text = data.toString()
        if (lastCapabilities == text) return
        lastCapabilities = text
        runCatching { transmit(ws, channel.settings(data)) }
            .onFailure { failed(UiText.could_not_report_capabilities_reconnecting) }
    }

    fun notify(method: String, payload: JSONObject, delivered: (() -> Unit)? = null) {
        val current = active?.takeIf { it.alive.get() } ?: return
        val ws = current.ws ?: return
        if (status.phase != CenterPhase.ONLINE) return
        runCatching {
            val packet = channel.notify(method, payload)
            if (delivered != null) receipts[packet.getLong("seq")] = delivered
            transmit(ws, packet)
        }.onFailure { failed(UiText.could_not_send_message_reconnecting) }
    }

    // Keep room for control and RPC responses while Codex streams small deltas.
    fun event(payload: JSONObject) {
        if (!isLinkAlive || !channel.registered) return
        if (events.size >= 2048) return failed(UiText.message_backlog_reconnecting)
        events.addLast(payload)
        flushEvents()
    }

    private fun flushEvents() {
        while (events.isNotEmpty() && channel.canStream && isLinkAlive) notify("event", events.removeFirst())
    }

    fun call(method: String, payload: JSONObject, valid: () -> Boolean): CompletableFuture<String> {
        val result = CompletableFuture<String>()
        main.post {
            val current = active
            val ws = current?.takeIf { it.alive.get() }?.ws
            if (ws == null || !channel.registered || !valid() || calls.size >= 32) {
                result.completeExceptionally(IllegalStateException("Panel tool unavailable"))
                return@post
            }
            val id = UUID.randomUUID().toString()
            calls[id] = result
            val timeout = Runnable {
                calls.remove(id)?.completeExceptionally(IllegalStateException("Panel tool timed out"))
            }
            main.postDelayed(timeout, if (method == "surface_lease_ended") 3_000 else 60_000)
            result.whenComplete { _, _ -> main.post { main.removeCallbacks(timeout); calls.remove(id) } }
            runCatching { transmit(ws, channel.call(id, method, payload)) }
                .onFailure { failed(UiText.tool_call_failed_reconnecting) }
        }
        return result
    }

    fun resetControl() {
        if (active != null && status.phase == CenterPhase.ONLINE) failed(UiText.reconnecting_to_center)
    }

    private fun connect() {
        val next = config?.takeIf { it.configured } ?: return
        if (active != null) return
        main.removeCallbacks(retry)
        failedAt = null
        val local = next.address?.isLoopback == true
        if (!local && !networkAvailable) {
            change(CenterStatus(CenterPhase.ERROR, UiText.waiting_for_network))
            return
        }
        change(CenterStatus(CenterPhase.CONNECTING))
        main.postDelayed(deadline, 12_000)
        val client = if (local) loopback else http
        val holder = ActiveSocket()
        active = holder
        try {
            holder.ws = newSocket(client, next.request(), object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) = handleLive(holder) {
                transmit(webSocket, channel.open())
            }

            // The OkHttp reader is ordered. Decode large uploads here, keeping
            // lease expiry and emergency controls responsive on the node looper.
            override fun onMessage(webSocket: WebSocket, text: String) {
                if (text.length > 16 * 1024 * 1024 || holder.queuedChars.addAndGet(text.length) > 24 * 1024 * 1024) {
                    markSocketDead(holder)
                    return handleTeardown(holder) { failed(UiText.message_too_large_reconnecting) }
                }
                val packet = runCatching { JSONObject(text) }.getOrNull()
                handleLive(holder) {
                    holder.queuedChars.addAndGet(-text.length)
                    receive(webSocket, requireNotNull(packet))
                }
            }

            private fun receive(webSocket: WebSocket, packet: JSONObject) {
                val wasRegistered = channel.registered
                val receipt = channel.receive(packet) {
                    capabilities().also { lastCapabilities = it.toString() }
                }
                lastReceived = SystemClock.elapsedRealtime()
                receipt.outgoing.forEach { transmit(webSocket, it) }
                if (!wasRegistered && channel.registered) {
                    main.removeCallbacks(deadline)
                    consecutiveFailures = 0
                    change(CenterStatus(CenterPhase.ONLINE))
                    publishCapabilities()
                    scheduleHeartbeat()
                }
                if (probeSeq?.let { channel.acknowledged >= it } == true) {
                    probeSeq = null
                    main.removeCallbacks(probeDeadline)
                    scheduleHeartbeat()
                }
                val delivered = receipts.keys.takeWhile { it <= channel.acknowledged }.mapNotNull(receipts::remove)
                delivered.forEach { it() }
                flushEvents()
                receipt.response?.let { packet ->
                    val future = calls.remove(packet.string("id")) ?: return@let
                    val result = packet.string("payload")
                    if (result != null && !packet.has("error")) future.complete(result)
                    else future.completeExceptionally(IllegalStateException(packet.string("error") ?: "Panel tool failed"))
                }
                receipt.restores.forEach { dispatch(holder, it) }
                receipt.call?.let { dispatch(holder, it) }
            }

            override fun onMessage(webSocket: WebSocket, bytes: ByteString) = handleLive(holder) {
                failed(UiText.unsupported_center_message)
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                // Synchronously block any already-queued input before posting teardown to main.
                markSocketDead(holder)
                handleTeardown(holder) {
                    failed(UiText.disconnected_reconnecting)
                }
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                markSocketDead(holder)
                handleTeardown(holder) {
                    failed(UiText.disconnected_reconnecting)
                }
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                // Synchronously block any already-queued input before posting teardown to main.
                markSocketDead(holder)
                val reason = when (response?.code) {
                    401, 403 -> UiText.access_denied_check_your_device_id_and
                    503 -> UiText.center_unavailable_check_the_device_registration
                    null -> UiText.cannot_connect_to_center_retrying
                    else -> UiText.center_handshake_failed_http(response.code)
                }
                handleTeardown(holder) {
                    failed(reason)
                }
            }
        })
        } catch (_: Exception) {
            if (active === holder) failed(UiText.cannot_connect_to_center_retrying)
        }
    }

    private fun markSocketDead(source: ActiveSocket) {
        synchronized(socketLock) {
            if (active === source && source.alive.getAndSet(false)) onLinkLost()
        }
    }

    private fun dispatch(source: ActiveSocket, call: CenterCall) {
        var answered = false
        fun reply(value: Any?, error: String?) {
            val id = call.id ?: return
            val ws = source.ws ?: return
            if (answered || active !== source || !source.alive.get()) return
            answered = true
            runCatching { transmit(ws, channel.reply(id, value, error)) }
                .onFailure { failed(UiText.could_not_send_response_reconnecting) }
        }
        try {
            // A send reply must never overtake its initial "working" snapshot.
            if (call.method == "action" && call.payload?.string("action") == "send") {
                check(channel.canStream && events.isEmpty()) { "Center event stream is busy" }
            }
            incoming(call.copy(live = { active === source && source.alive.get() }), ::reply)
        } catch (error: Exception) {
            reply(null, if (error is IllegalArgumentException || error is IllegalStateException) error.message
                ?: "Invalid Android node request" else "Android node request failed")
        }
    }

    private fun handleLive(source: ActiveSocket, action: () -> Unit) {
        main.post {
            if (active !== source || !source.alive.get()) return@post
            runCatching(action).onFailure { failed(UiText.node_protocol_interrupted_reconnecting) }
        }
    }

    private fun handleTeardown(source: ActiveSocket, action: () -> Unit) {
        main.post {
            if (active !== source) return@post
            runCatching(action).onFailure { failed(UiText.node_protocol_interrupted_reconnecting) }
        }
    }

    private fun transmit(target: WebSocket, message: JSONObject) {
        val socket = active?.takeIf { it.ws === target } ?: return
        outgoing.execute {
            if (!socket.alive.get()) return@execute
            runCatching { check(target.send(message.toString())) }.onFailure {
                markSocketDead(socket)
                handleTeardown(socket) { failed(UiText.could_not_send_message_reconnecting) }
            }
        }
    }

    private fun failed(reason: String) {
        resetSocket()
        change(CenterStatus(CenterPhase.ERROR, reason))
        consecutiveFailures++
        failedAt = SystemClock.elapsedRealtime()
        retryJitter = Random.nextDouble()
        scheduleRetry()
    }

    private fun scheduleRetry() {
        main.removeCallbacks(retry)
        val failure = failedAt ?: return
        if (!networkAvailable && config?.address?.isLoopback != true) return
        val delay = profile.retryDelay(consecutiveFailures, retryJitter)
        main.postDelayed(retry, (failure + delay - SystemClock.elapsedRealtime()).coerceAtLeast(0))
    }

    private fun heartbeatRemaining() =
        (lastReceived + profile.heartbeatMs - SystemClock.elapsedRealtime()).coerceAtLeast(0)

    private fun scheduleHeartbeat() {
        main.removeCallbacks(heartbeat)
        if (status.phase == CenterPhase.ONLINE && isLinkAlive && probeSeq == null) {
            main.postDelayed(heartbeat, heartbeatRemaining())
        }
    }

    private fun checkIdleConnection() {
        if (heartbeatRemaining() > 0) scheduleHeartbeat() else sendProbe()
    }

    private fun sendProbe() {
        val source = active?.takeIf { it.alive.get() } ?: return
        val ws = source.ws ?: return
        if (status.phase != CenterPhase.ONLINE || probeSeq != null) return
        main.removeCallbacks(heartbeat)
        runCatching {
            val packet = channel.probe()
            transmit(ws, packet)
            probeSeq = packet.getLong("seq")
            main.postDelayed(probeDeadline, 12_000)
        }.onFailure { failed(UiText.connection_unconfirmed_retrying) }
    }

    private fun change(next: CenterStatus) {
        if (next == status) return
        status = next
        changed(next)
    }

    private fun resetSocket() {
        main.removeCallbacks(retry)
        main.removeCallbacks(deadline)
        main.removeCallbacks(heartbeat)
        main.removeCallbacks(probeDeadline)
        failedAt = null
        probeSeq = null
        val old = synchronized(socketLock) {
            active.also {
                if (it?.alive?.getAndSet(false) == true) onLinkLost()
                active = null
            }
        }
        old?.ws?.cancel()
        lastCapabilities = null
        receipts.clear()
        // Losing the socket stops the processes. Force RemoteHost to restore
        // sessions and reject uncertain requests instead of replaying old turns.
        channel = CenterChannel()
        events.clear()
        calls.values.forEach { it.completeExceptionally(IllegalStateException("Center disconnected")) }
        calls.clear()
    }

    override fun close() {
        resetSocket()
        outgoing.shutdownNow()
        http.connectionPool.evictAll()
        http.dispatcher.executorService.shutdown()
    }
}
