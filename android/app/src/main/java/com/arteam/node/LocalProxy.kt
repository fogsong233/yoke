package com.arteam.node

import java.io.BufferedInputStream
import java.io.Closeable
import java.io.IOException
import java.net.IDN
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Socket
import java.net.URI
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException

internal fun loopbackSecret(): String =
    ByteArray(32).apply { SecureRandom().nextBytes(this) }.let {
        Base64.getUrlEncoder().withoutPadding().encodeToString(it)
    }

internal fun matchesSecret(received: String?, expected: String): Boolean =
    received != null && MessageDigest.isEqual(received.toByteArray(), expected.toByteArray())

internal class LocalProxy(
    domains: Set<String>,
    private val audit: (String) -> Unit,
    private val dial: (String, Int) -> Socket = ::dialPublicAddress,
) : Closeable {
    private val hosts = domains.map(::dnsName).toSet()
    private val password = loopbackSecret()
    private val credentials = "Basic " + Base64.getEncoder().encodeToString("codex:$password".toByteArray())
    private val relays = Executors.newFixedThreadPool(CONNECTIONS)
    private val upstreams = ConcurrentHashMap.newKeySet<Socket>()
    private val closed = java.util.concurrent.atomic.AtomicBoolean()
    private val listener = LoopbackListener(CONNECTIONS, ::handle)
    val url = "http://codex:$password@${listener.address}"

    init {
        listener.start("codex-proxy")
    }

    private fun handle(client: Socket) {
        val output = client.getOutputStream()
        val input = BufferedInputStream(client.getInputStream())
        client.soTimeout = 10_000
        val request = try {
            input.readHead() ?: return
        } catch (_: IllegalArgumentException) {
            output.http("400 Bad Request")
            return
        } catch (_: IOException) {
            return
        }
        if (!matchesSecret(request.headers["proxy-authorization"], credentials)) {
            audit("proxy ${request.method} unauthenticated")
            output.http("407 Proxy Authentication Required", headers = "Proxy-Authenticate: Basic realm=\"Arteam\"\r\n")
            return
        }
        val target = try {
            ProxyTarget.parse(request)
        } catch (_: IllegalArgumentException) {
            output.http("400 Bad Request")
            return
        }
        val event = "proxy ${request.method} ${target.host}:${target.port}"
        if (target.host !in hosts) {
            audit("$event denied")
            output.http("403 Forbidden")
            return
        }
        val upstream = try {
            dial(target.host, target.port)
        } catch (_: IOException) {
            audit("$event unavailable")
            output.http("502 Bad Gateway")
            return
        }
        upstreams.add(upstream)
        audit("$event connected")
        try {
            upstream.use {
                if (closed.get()) return
                client.soTimeout = 300_000
                upstream.soTimeout = 300_000
                if (request.method == "CONNECT") {
                    output.write("HTTP/1.1 200 Connection Established\r\n\r\n".toByteArray())
                    output.flush()
                    val down = relays.submit { pipe(upstream.getInputStream(), client, upstream) }
                    pipe(input, upstream, client)
                    down.get()
                } else {
                    val remote = upstream.getOutputStream()
                    remote.write(target.forward(request).toByteArray(Charsets.ISO_8859_1))
                    input.copyExactly(remote, target.contentLength)
                    remote.flush()
                    upstream.getInputStream().copyTo(output)
                    output.flush()
                }
            }
        } catch (_: IOException) {
            audit("$event closed")
        } catch (_: RejectedExecutionException) {
            audit("$event closed")
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
        } finally {
            upstreams.remove(upstream)
        }
    }

    private fun pipe(input: java.io.InputStream, output: Socket, peer: Socket) {
        try {
            input.copyTo(output.getOutputStream())
            output.shutdownOutput()
        } catch (_: IOException) {
            runCatching { output.close() }
            runCatching { peer.close() }
        }
    }

    override fun close() {
        if (!closed.compareAndSet(false, true)) return
        listener.close()
        upstreams.forEach { runCatching { it.close() } }
        relays.shutdownNow()
    }

    companion object {
        private const val CONNECTIONS = 8
        val OPENAI_DOMAINS = setOf("api.openai.com", "auth.openai.com", "chatgpt.com", "chat.openai.com")
    }
}

private fun dnsName(host: String): String {
    val name = IDN.toASCII(host.removeSuffix("."), IDN.USE_STD3_ASCII_RULES).lowercase(Locale.ROOT)
    require(name.length <= 253 && name.contains('.') && name.any { it in 'a'..'z' })
    return name
}

internal data class ProxyTarget(val host: String, val port: Int, val path: String, val contentLength: Int) {
    fun forward(request: HttpHead): String {
        val hop = setOf(
            "connection", "host", "proxy-connection", "proxy-authorization", "proxy-authenticate",
            "keep-alive", "upgrade", "te", "trailer", "transfer-encoding", "content-length",
        ) + request.headers["connection"].orEmpty().split(',').map { it.trim().lowercase(Locale.ROOT) }
        return buildString {
            append("${request.method} $path HTTP/1.1\r\nHost: $host\r\nConnection: close\r\n")
            request.headers.filterKeys { it !in hop }.forEach { (name, value) -> append("$name: $value\r\n") }
            if ("content-length" in request.headers) append("Content-Length: $contentLength\r\n")
            append("\r\n")
        }
    }

    companion object {
        fun parse(request: HttpHead): ProxyTarget {
            val length = request.length(8 * 1024 * 1024)
            require("expect" !in request.headers && "upgrade" !in request.headers)
            val tunnel = request.method == "CONNECT"
            val uri = URI.create(if (tunnel) "https://${request.target}" else request.target)
            require(uri.rawUserInfo == null && uri.rawFragment == null)
            val host = dnsName(requireNotNull(uri.host))
            if (tunnel) {
                require(uri.port == 443 && uri.rawPath.isEmpty() && uri.rawQuery == null && length == 0)
                return ProxyTarget(host, 443, "", 0)
            }
            require(request.method in setOf("GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"))
            require(uri.scheme.equals("http", ignoreCase = true) && uri.port in listOf(-1, 80))
            val path = uri.rawPath.ifEmpty { "/" } + (uri.rawQuery?.let { "?$it" } ?: "")
            return ProxyTarget(host, 80, path, length)
        }
    }
}

internal fun publicAddress(address: InetAddress): Boolean {
    val bytes = address.address.map { it.toInt() and 255 }
    if (bytes.size == 16) {
        return bytes[0] and 0xe0 == 0x20 && bytes.take(4) != listOf(0x20, 0x01, 0x0d, 0xb8)
    }
    val (a, b, c) = bytes
    return a in 1..223 && a !in setOf(10, 127) &&
        !(a == 100 && b in 64..127) && !(a == 169 && b == 254) && !(a == 172 && b in 16..31) &&
        !(a == 192 && (b == 168 || b == 0 || b == 2 || (b == 88 && c == 99))) &&
        !(a == 198 && (b in 18..19 || (b == 51 && c == 100))) && !(a == 203 && b == 0 && c == 113)
}

private fun dialPublicAddress(host: String, port: Int): Socket {
    val addresses = InetAddress.getAllByName(host).filter(::publicAddress)
    for (address in addresses.take(4)) {
        val socket = Socket()
        try {
            socket.connect(InetSocketAddress(address, port), 8_000)
            return socket
        } catch (_: IOException) {
            socket.close()
        }
    }
    throw IOException("No reachable public address")
}
