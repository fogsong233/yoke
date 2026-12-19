package com.arteam.node

import android.os.Handler
import android.os.SystemClock
import java.net.Proxy
import java.net.URI
import java.util.Locale
import java.util.UUID
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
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
            require(url.length <= 2_048) { "Center 地址过长" }
            val address = if (url.isEmpty()) null else requireNotNull(CenterAddress.parse(url)) {
                "请输入 HTTPS 地址或本机回环 HTTP 地址"
            }
            require(deviceId.matches(id) && id !in reservedIds) { "设备 ID 需使用 1 至 64 位字母、数字、下划线或短横线" }
            require(name.isNotEmpty() && name.length <= 80 && name.none(Char::isISOControl)) { "请输入本机设备名称" }
            require(token.isEmpty() || deviceToken.matches(token)) { "请输入 Center 为该设备签发的节点 Token" }
            require(address != null || token.isEmpty()) { "请填写节点 Token 对应的 Center 地址" }
            if (previous != null && token.isNotEmpty() && token == previous.token) {
                require(address?.origin == previous.address?.origin && id == previous.id) {
                    "更换 Center 或设备 ID 时，请填写对应的新节点 Token"
                }
            }
            return CenterConfig(address, id, name, token)
        }
    }
}

internal enum class CenterPhase(val label: String) {
    UNCONFIGURED("未配置"), CONNECTING("连接中"), ONLINE("已在线"), ERROR("连接失败"),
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

internal fun centerCapabilities(selection: CodexSelection) = json(
    "accounts" to jsonArray(emptyList()),
    "defaultAccount" to null,
    "projects" to JSONObject().apply {
        selection.model?.let { put("model", it) }
        selection.effort?.let { put("effort", it) }
    },
    "quota" to jsonArray(emptyList()),
)

internal data class CenterCall(val method: String, val payload: JSONObject?, val id: String?)
internal data class CenterReceipt(val outgoing: List<JSONObject> = emptyList(), val call: CenterCall? = null)
internal typealias CenterReply = (JSONObject?, String?) -> Unit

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
    val windowFull: Boolean
        get() = outbox.size >= MAX_WINDOW

    fun open(): JSONObject {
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

    // A replay placeholder requests a Channel acknowledgement without dispatching an RPC.
    fun probe() = send(json("payload" to null))

    fun reply(id: String, value: JSONObject?, error: String?) = send(json("id" to id).apply {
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
            return CenterReceipt(outgoing)
        }
        val seq = requireNotNull(packet.integer("seq"))
        require(seq in 1..received + 1) { "Center sequence gap" }
        val id = packet.string("id")?.let(::uuid)
        val method = packet.string("method")
        var call: CenterCall? = null
        if (seq > received) {
            received = seq
            if (method != null && registered) call = CenterCall(method, packet.optJSONObject("payload"), id)
        }
        return CenterReceipt(listOf(json("ack" to received)), call)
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
    }

    private val http = centerHttpClient()
    private val loopback = http.newBuilder().proxy(Proxy.NO_PROXY).build()
    private val socketLock = Any()
    @Volatile private var active: ActiveSocket? = null
    private var config: CenterConfig? = null
    private var channel = CenterChannel()
    private var lastCapabilities: String? = null
    private val receipts = linkedMapOf<Long, () -> Unit>()
    private var networkAvailable = true
    private var profile = CenterPowerProfile.BACKGROUND
    private var consecutiveFailures = 0
    private var failedAt: Long? = null
    private var retryJitter = 0.0
    private val retry = Runnable(::connect)
    private val deadline = Runnable {
        if (channel.windowFull) channel = CenterChannel()
        failed("Center 未确认节点注册")
    }
    private var lastReceived = 0L
    private var probeSeq: Long? = null
    private val heartbeat = Runnable { checkIdleConnection() }
    private val probeDeadline = Runnable { failed("Center 未确认连接，正在重连") }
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
            change(CenterStatus(CenterPhase.ERROR, "网络不可用，等待恢复"))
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
            .onFailure { failed("Center 能力上报失败，正在重连") }
    }

    fun notify(method: String, payload: JSONObject, delivered: (() -> Unit)? = null) {
        val current = active?.takeIf { it.alive.get() } ?: return
        val ws = current.ws ?: return
        if (status.phase != CenterPhase.ONLINE) return
        runCatching {
            val packet = channel.notify(method, payload)
            if (delivered != null) receipts[packet.getLong("seq")] = delivered
            transmit(ws, packet)
        }.onFailure { failed("Center 消息发送失败，正在重连") }
    }

    fun resetControl() {
        if (active != null && status.phase == CenterPhase.ONLINE) failed("正在重新建立 Center 控制连接")
    }

    private fun connect() {
        val next = config?.takeIf { it.configured } ?: return
        if (active != null) return
        main.removeCallbacks(retry)
        failedAt = null
        val local = next.address?.isLoopback == true
        if (!local && !networkAvailable) {
            change(CenterStatus(CenterPhase.ERROR, "网络不可用，等待恢复"))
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

            override fun onMessage(webSocket: WebSocket, text: String) = handleLive(holder) {
                require(text.length <= 256 * 1024)
                val wasRegistered = channel.registered
                val receipt = channel.receive(JSONObject(text)) {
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
                receipt.call?.let { dispatch(holder, it) }
            }

            override fun onMessage(webSocket: WebSocket, bytes: ByteString) = handleLive(holder) {
                failed("Center 返回了不支持的消息")
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                // Synchronously block any already-queued input before posting teardown to main.
                markSocketDead(holder)
                handleTeardown(holder) {
                    failed("Center 已断开，正在重连")
                }
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                markSocketDead(holder)
                handleTeardown(holder) {
                    failed("Center 已断开，正在重连")
                }
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                // Synchronously block any already-queued input before posting teardown to main.
                markSocketDead(holder)
                val reason = when (response?.code) {
                    401, 403 -> "Center 拒绝此设备，请核对已登记的设备 ID 和节点 Token"
                    503 -> "Center 暂不可用，请检查设备注册配置"
                    null -> "暂时无法连接 Center，正在重连"
                    else -> "Center 握手失败（HTTP ${response.code}）"
                }
                handleTeardown(holder) {
                    failed(reason)
                }
            }
        })
        } catch (_: Exception) {
            if (active === holder) failed("暂时无法连接 Center，正在重连")
        }
    }

    private fun markSocketDead(source: ActiveSocket) {
        synchronized(socketLock) {
            if (active === source && source.alive.getAndSet(false)) onLinkLost()
        }
    }

    private fun dispatch(source: ActiveSocket, call: CenterCall) {
        var answered = false
        fun reply(value: JSONObject?, error: String?) {
            val id = call.id ?: return
            val ws = source.ws ?: return
            if (answered || active !== source || !source.alive.get()) return
            answered = true
            runCatching { transmit(ws, channel.reply(id, value, error)) }
                .onFailure { failed("Center 响应发送失败，正在重连") }
        }
        try {
            incoming(call, ::reply)
        } catch (error: Exception) {
            reply(null, if (error is IllegalArgumentException || error is IllegalStateException) error.message
                ?: "Invalid Android node request" else "Android node request failed")
        }
    }

    private fun handleLive(source: ActiveSocket, action: () -> Unit) {
        main.post {
            if (active !== source || !source.alive.get()) return@post
            runCatching(action).onFailure { failed("Center 节点协议中断，正在重连") }
        }
    }

    private fun handleTeardown(source: ActiveSocket, action: () -> Unit) {
        main.post {
            if (active !== source) return@post
            runCatching(action).onFailure { failed("Center 节点协议中断，正在重连") }
        }
    }

    private fun transmit(target: WebSocket, message: JSONObject) {
        check(target.send(message.toString()))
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
        }.onFailure { failed("Center 无法确认连接，正在重连") }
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
    }

    override fun close() {
        resetSocket()
        http.connectionPool.evictAll()
        http.dispatcher.executorService.shutdown()
    }
}
