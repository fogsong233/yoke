package fogsong.yoke.core

import fogsong.yoke.kernel.DeviceKernel
import fogsong.yoke.kernel.NodeLink
import fogsong.yoke.runtime.CodexSelection
import fogsong.yoke.runtime.http
import fogsong.yoke.runtime.stream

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
    val nodeUrl get() = origin.replaceFirst("http", "ws") + DeviceKernel.NODE_PATH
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
            .header(DeviceKernel.NODE_ID_HEADER, id)
            .header(DeviceKernel.NODE_KEEPALIVE_HEADER, DeviceKernel.NODE_KEEPALIVE)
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

internal enum class CenterPowerProfile(val code: Int) {
    ACTIVE(DeviceKernel.NODE_ACTIVE), BACKGROUND(DeviceKernel.NODE_BACKGROUND), QUIET(DeviceKernel.NODE_QUIET)
}

internal fun centerCapabilities(selection: CodexSelection, quota: JSONObject? = null) = json(
    "taskChat" to true,
    "codexOnly" to true,
    "peerPool" to 1,
    "transferWindow" to fogsong.yoke.surface.PEER_TRANSFER_WINDOW,
    "peerMedia" to true,
    "accounts" to jsonArray(emptyList()),
    "defaultAccount" to null,
    "projects" to selection.projects(),
    "quota" to jsonArray(listOfNotNull(quota)),
)

internal fun centerHttpClient(): OkHttpClient = OkHttpClient.Builder()
    .followRedirects(false)
    .followSslRedirects(false)
    .connectTimeout(DeviceKernel.NODE_CONNECT_MS.toLong(), TimeUnit.MILLISECONDS)
    .build()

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
    private val link = NodeLink()
    private val wake = Runnable { tick(DeviceKernel.LINK_TICK) }
    private var status = CenterStatus()

    val isLinkAlive: Boolean
        get() = active?.alive?.get() == true

    fun configure(next: CenterConfig) {
        resetSocket()
        config = next
        link.step(DeviceKernel.LINK_STOP)
        if (next.configured) connect() else change(CenterStatus())
    }

    fun networkChanged(available: Boolean, handoff: Boolean = false) {
        if (networkAvailable == available && !handoff) return
        networkAvailable = available
        if (config?.configured != true || config?.address?.isLoopback == true) return
        if (!available) {
            resetSocket()
            link.step(DeviceKernel.LINK_STOP)
            change(CenterStatus(CenterPhase.ERROR, UiText.waiting_for_network))
        } else if (active == null) {
            link.step(DeviceKernel.LINK_STOP)
            connect()
        } else if (handoff) {
            tick(DeviceKernel.LINK_HANDOFF)
        }
    }

    fun setPowerProfile(next: CenterPowerProfile) {
        if (profile == next) return
        profile = next
        link.step(DeviceKernel.LINK_PROFILE, now(), next.code.toLong())
        schedule()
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
        main.removeCallbacks(wake)
        val local = next.address?.isLoopback == true
        if (!local && !networkAvailable) {
            change(CenterStatus(CenterPhase.ERROR, UiText.waiting_for_network))
            return
        }
        change(CenterStatus(CenterPhase.CONNECTING))
        link.step(DeviceKernel.LINK_START, now(), profile.code.toLong())
        schedule()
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
                receipt.outgoing.forEach { transmit(webSocket, it) }
                link.step(DeviceKernel.LINK_TRAFFIC, now(), if (channel.registered) 1 else 0, channel.acknowledged)
                schedule()
                if (!wasRegistered && channel.registered) {
                    change(CenterStatus(CenterPhase.ONLINE))
                    publishCapabilities()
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
        link.step(DeviceKernel.LINK_FAIL, now(), Random.nextInt(1001).toLong())
        schedule()
    }

    private fun now() = SystemClock.elapsedRealtime()

    private fun schedule() {
        main.removeCallbacks(wake)
        if (link.due == 0L || (!networkAvailable && config?.address?.isLoopback != true)) return
        main.postDelayed(wake, (link.due - now()).coerceAtLeast(0L))
    }

    private fun tick(event: Int) {
        when (link.step(event, now(), channel.sent)) {
            DeviceKernel.LINK_RECONNECT -> return connect()
            DeviceKernel.LINK_EXPIRED -> return failed(if (channel.registered)
                UiText.connection_unconfirmed_reconnecting else UiText.center_did_not_confirm_registration)
            DeviceKernel.LINK_PROBE -> {
                val ws = active?.takeIf { it.alive.get() }?.ws ?: return
                runCatching { transmit(ws, channel.probe()) }
                    .onFailure { return failed(UiText.connection_unconfirmed_retrying) }
            }
        }
        schedule()
    }

    private fun change(next: CenterStatus) {
        if (next == status) return
        status = next
        changed(next)
    }

    private fun resetSocket() {
        main.removeCallbacks(wake)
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
        link.step(DeviceKernel.LINK_STOP)
        outgoing.shutdownNow()
        http.connectionPool.evictAll()
        http.dispatcher.executorService.shutdown()
    }
}
