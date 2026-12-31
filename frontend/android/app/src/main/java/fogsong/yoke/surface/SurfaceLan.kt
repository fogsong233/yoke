package fogsong.yoke.surface

import fogsong.yoke.kernel.DeviceKernel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.withTimeout
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import org.json.JSONObject
import java.net.Proxy
import java.net.URI
import java.security.KeyStore
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import java.util.UUID
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509TrustManager

internal data class SurfaceLanOffer(
    val host: String, val surface: String, val session: String, val ticket: String,
    val certificate: String, val endpoints: List<String>,
) {
    companion object {
        fun read(value: JSONObject, host: String, surface: String): SurfaceLanOffer? {
            if (value.optString("hostId") != host || value.optString("surfaceId") != surface) return null
            fun id(name: String) = value.optString(name).takeIf {
                it.length == 36 && runCatching { UUID.fromString(it).toString() == it }.getOrDefault(false)
            }
            val session = id("session") ?: return null
            val ticket = id("ticket") ?: return null
            val certificate = value.optString("certificate").takeIf { it.length in 1..16384 } ?: return null
            val endpoints = value.optJSONArray("endpoints") ?: return null
            if (endpoints.length() !in 1..16) return null
            val urls = (0 until endpoints.length()).map { i ->
                val url = endpoints.optString(i)
                val uri = runCatching { URI(url) }.getOrNull() ?: return null
                if (uri.scheme != "wss" || uri.host.isNullOrEmpty() || uri.path != "/api/direct/surface" ||
                    uri.userInfo != null || uri.query != null || uri.fragment != null) return null
                url
            }
            return SurfaceLanOffer(host, surface, session, ticket, certificate, urls)
        }
    }
}

private fun pinnedClient(offer: SurfaceLanOffer): OkHttpClient {
    val leaf = CertificateFactory.getInstance("X.509")
        .generateCertificate(offer.certificate.byteInputStream()) as X509Certificate
    leaf.checkValidity()
    val store = KeyStore.getInstance(KeyStore.getDefaultType()).apply {
        load(null, null)
        setCertificateEntry("surface", leaf)
    }
    val trust = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm()).apply { init(store) }
    val verifier = trust.trustManagers.filterIsInstance<X509TrustManager>().single()
    val tls = SSLContext.getInstance("TLS").apply { init(null, arrayOf(verifier), null) }
    return OkHttpClient.Builder().proxy(Proxy.NO_PROXY).sslSocketFactory(tls.socketFactory, verifier).build()
}

internal class SurfaceLanStream private constructor(
    client: OkHttpClient, origin: String, url: String, private val offer: SurfaceLanOffer,
    private val ready: (Boolean) -> Unit,
) : AutoCloseable {
    private val challenge = UUID.randomUUID().toString()
    private var opened = false
    @Volatile private var selected = false
    private val frames = Channel<DecodedPeerPacket>(1)
    private val socket = client.newWebSocket(Request.Builder().url(url).header("Origin", origin).build(),
        object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                webSocket.send(JSONObject().put("type", "open").put("hostId", offer.host)
                    .put("surfaceId", offer.surface).put("ticket", offer.ticket).put("challenge", challenge).toString())
            }
            override fun onMessage(webSocket: WebSocket, text: String) {
                val reply = runCatching { JSONObject(text) }.getOrNull()
                if (opened && reply?.optString("type") == "selected" &&
                    reply.optString("hostId") == offer.host && reply.optString("surfaceId") == offer.surface &&
                    reply.optString("session") == offer.session) {
                    selected = true
                    return
                }
                if (opened || reply?.optString("type") != "ready" || reply.optString("challenge") != challenge ||
                    reply.optString("hostId") != offer.host || reply.optString("surfaceId") != offer.surface) {
                    webSocket.cancel()
                    return
                }
                opened = true
                ready(true)
            }
            override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                val decoded = runCatching { PeerPacketCodec.decode(0L, bytes.toByteArray()) }.getOrNull()
                if (!opened || decoded?.payload == null || frames.trySend(decoded).isFailure) webSocket.cancel()
            }
            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(code, reason)
                ended()
            }
            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = ended()
            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = ended()
        })

    private fun ended() {
        if (frames.close() && !opened) ready(false)
    }

    suspend fun next(viewport: JSONObject?): DecodedPeerPacket {
        check(socket.send(JSONObject().put("type", "next").put("viewport", viewport).toString()))
        return withTimeout(DeviceKernel.VIDEO_STALL_MS.toLong()) { frames.receive() }
    }

    fun sendInput(message: JSONObject): Boolean = selected && socket.queueSize() == 0L && socket.send(message.toString())

    override fun close() {
        frames.close()
        socket.cancel()
    }

    companion object {
        suspend fun open(offer: SurfaceLanOffer, origin: String): SurfaceLanStream {
            val client = pinnedClient(offer)
            val results = Channel<Pair<Int, Boolean>>(offer.endpoints.size)
            val attempts = offer.endpoints.mapIndexed { index, endpoint ->
                SurfaceLanStream(client, origin, endpoint, offer) { results.trySend(index to it) }
            }
            var winner: SurfaceLanStream? = null
            try {
                withTimeout(DeviceKernel.peerDialMs(DeviceKernel.DIRECT).toLong()) {
                    repeat(attempts.size) {
                        val (index, connected) = results.receive()
                        if (connected) {
                            winner = attempts[index]
                            return@withTimeout
                        }
                    }
                }
                return checkNotNull(winner) { "LAN unavailable" }
            } finally {
                results.close()
                attempts.filter { it !== winner }.forEach(SurfaceLanStream::close)
            }
        }
    }
}
