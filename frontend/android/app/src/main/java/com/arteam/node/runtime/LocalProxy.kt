package com.arteam.node.runtime

import com.arteam.node.core.sanitizeDiagnostic

import java.io.BufferedInputStream
import java.io.Closeable
import java.io.IOException
import java.net.IDN
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.ProxySelector
import java.net.Socket
import java.net.URI
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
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
    private val publicWeb: Boolean = false,
    private val vpnSocket: ((InetAddress, Int) -> Socket)? = null,
    private val dial: ((String, Int) -> Socket)? = null,
) : Closeable {
    private val hosts = domains.map(::dnsName).toSet()
    private val password = loopbackSecret()
    private val credentials = "Basic " + Base64.getEncoder().encodeToString("codex:$password".toByteArray())
    private val relays = idleThreadPool(CONNECTIONS)
    private val upstreams = ConcurrentHashMap.newKeySet<Socket>()
    private val closed = java.util.concurrent.atomic.AtomicBoolean()
    private val listener = LoopbackListener(CONNECTIONS, ::handle)
    val url = "http://codex:$password@${listener.address}"
    private val selfPort = listener.address.substringAfterLast(':').toInt()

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
        if (!publicWeb && target.host !in hosts) {
            audit("$event denied (not in allowlist)")
            output.http("403 Forbidden")
            return
        }
        val upstream = try {
            val dialer = dial
            if (dialer != null) dialer(target.host, target.port)
            else if (publicWeb) {
                // Pin the validated address. An upstream proxy could resolve the hostname again.
                dialUpstream(target.host, target.port, selfPort, audit, proxies = { _, _, _ -> emptyList() },
                    vpnSocket = vpnSocket)
            } else dialUpstream(target.host, target.port, selfPort, audit)
        } catch (error: IOException) {
            val detail = sanitizeDiagnostic(error.message ?: error.javaClass.simpleName)
            audit("$event unavailable: $detail")
            output.http("502 Bad Gateway")
            return
        }
        upstreams.add(upstream)
        try {
            upstream.use {
                if (closed.get()) return
                audit("$event connected")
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
        } catch (error: IOException) {
            audit("$event closed: ${sanitizeDiagnostic(error.message ?: error.javaClass.simpleName)}")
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
        private const val CONNECTIONS = 16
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

internal fun allowedUpstreamAddress(address: InetAddress): Boolean {
    if (address.isLoopbackAddress || address.isAnyLocalAddress || address.isMulticastAddress ||
        address.isSiteLocalAddress || address.isLinkLocalAddress) return false
    val b = address.address.map { it.toInt() and 255 }
    if (b.size == 4) {
        val (a, second, third) = b
        return a in 1..223 && a != 127 && a != 10 &&
            !(a == 100 && second in 64..127) && !(a == 172 && second in 16..31) &&
            !(a == 192 && (second == 0 || second == 168 || second == 88 && third == 99)) &&
            !(a == 198 && (second in 18..19 || second == 51 && third == 100)) &&
            !(a == 203 && second == 0 && third == 113)
    }
    // Global unicast, excluding transition and documentation prefixes.
    return b.size == 16 && b[0] in 0x20..0x3f &&
        !(b[0] == 0x20 && (b[1] == 2 || b[1] == 1 && (b[2] < 2 || b[2] == 13 && b[3] == 184)))
}

internal fun systemProxies(host: String, port: Int, selfPort: Int): List<Proxy> {
    val result = mutableListOf<Proxy>()
    val scheme = if (port == 443) "https" else "http"
    runCatching {
        ProxySelector.getDefault()?.select(URI("$scheme://$host:$port"))
    }.getOrNull()?.forEach { proxy ->
        if (proxy.type() != Proxy.Type.DIRECT && !isSelfProxy(proxy, selfPort)) result.add(proxy)
    }
    if (result.isEmpty()) {
        val propHost = System.getProperty("$scheme.proxyHost")?.trim()?.takeIf { it.isNotEmpty() }
            ?: System.getProperty("http.proxyHost")?.trim()?.takeIf { it.isNotEmpty() }
        val propPort = (System.getProperty("$scheme.proxyPort") ?: System.getProperty("http.proxyPort"))
            ?.trim()?.toIntOrNull()?.takeIf { it in 1..65535 }
        if (propHost != null && propPort != null) {
            val proxy = Proxy(Proxy.Type.HTTP, InetSocketAddress.createUnresolved(propHost, propPort))
            if (!isSelfProxy(proxy, selfPort)) result.add(proxy)
        }
    }
    return result
}

private fun isSelfProxy(proxy: Proxy, selfPort: Int): Boolean {
    val addr = proxy.address() as? InetSocketAddress ?: return false
    if (addr.port != selfPort) return false
    val host = addr.hostString.lowercase(Locale.ROOT)
    return host == "127.0.0.1" || host == "localhost" || host == "::1"
}

internal fun connectViaHttpProxy(proxyAddress: InetSocketAddress, host: String, port: Int, timeoutMs: Int = 8_000): Socket {
    val resolved = if (proxyAddress.isUnresolved) {
        InetSocketAddress(InetAddress.getByName(proxyAddress.hostString), proxyAddress.port)
    } else proxyAddress
    val socket = Socket()
    try {
        socket.connect(resolved, timeoutMs)
        socket.soTimeout = timeoutMs
        val out = socket.getOutputStream()
        out.write("CONNECT $host:$port HTTP/1.1\r\nHost: $host:$port\r\nProxy-Connection: keep-alive\r\n\r\n".toByteArray(Charsets.ISO_8859_1))
        out.flush()
        // Read directly from the raw socket stream so buffered pre-read never swallows early tunnel bytes.
        val input = socket.getInputStream()
        val status = input.line(4_096) ?: throw IOException("System HTTP proxy closed connection")
        val code = status.split(' ').getOrNull(1)?.toIntOrNull()
        while (true) {
            val header = input.line(4_096) ?: throw IOException("System HTTP proxy truncated headers")
            if (header.isEmpty()) break
        }
        if (code == null || code !in 200..299) {
            throw IOException("System HTTP proxy rejected tunnel ($status)")
        }
        return socket
    } catch (error: Exception) {
        runCatching { socket.close() }
        if (error is IOException) throw error
        throw IOException(error.message ?: "System HTTP proxy tunnel failed", error)
    }
}

internal fun dialUpstream(
    host: String,
    port: Int,
    selfPort: Int = -1,
    audit: (String) -> Unit = {},
    resolve: (String) -> Array<InetAddress> = InetAddress::getAllByName,
    proxies: (String, Int, Int) -> List<Proxy> = ::systemProxies,
    vpnSocket: ((InetAddress, Int) -> Socket)? = null,
    connectDirect: (InetAddress, Int) -> Socket = { address, targetPort ->
        Socket().apply {
            try {
                connect(InetSocketAddress(address, targetPort), 8_000)
            } catch (error: IOException) {
                runCatching { close() }
                throw error
            }
        }
    },
): Socket {
    val errors = mutableListOf<String>()
    for (proxy in proxies(host, port, selfPort)) {
        val addr = proxy.address() as? InetSocketAddress ?: continue
        try {
            val socket = when (proxy.type()) {
                Proxy.Type.HTTP -> connectViaHttpProxy(addr, host, port)
                Proxy.Type.SOCKS -> Socket(proxy).apply {
                    try {
                        connect(InetSocketAddress.createUnresolved(host, port), 8_000)
                    } catch (error: IOException) {
                        runCatching { close() }
                        throw error
                    }
                }
                else -> continue
            }
            audit("proxy upstream via ${proxy.type()} ${addr.hostString}:${addr.port}")
            return socket
        } catch (error: IOException) {
            errors.add("system-proxy(${addr.hostString}:${addr.port}): ${error.message ?: error.javaClass.simpleName}")
        }
    }

    val resolved = try {
        resolve(host)
    } catch (error: IOException) {
        val extra = if (errors.isEmpty()) "" else "; ${errors.joinToString("; ")}"
        throw IOException("DNS resolution failed for $host: ${error.message ?: error.javaClass.simpleName}$extra", error)
    }

    val allowed = resolved.filter(::allowedUpstreamAddress)
    if (allowed.isEmpty()) {
        // Fake DNS entries are meaningful only on the currently active VPN.
        // Never pass them to the general web dialer, including after VPN loss.
        if (vpnSocket != null && port == 443 && host in LocalProxy.OPENAI_DOMAINS) {
            val fake = resolved.firstOrNull {
                val b = it.address
                b.size == 4 && (b[0].toInt() and 255) == 198 && b[1].toInt() in 18..19
            }
            if (fake != null) return vpnSocket(fake, port)
        }
        val blocked = resolved.joinToString(",") { it.hostAddress ?: "?" }
        throw IOException("Resolved address blocked by loopback guard ($blocked)")
    }

    for (address in allowed.take(4)) {
        try {
            return connectDirect(address, port)
        } catch (error: IOException) {
            errors.add("${address.hostAddress}:$port -> ${error.message ?: error.javaClass.simpleName}")
        }
    }
    throw IOException("Unable to reach $host:$port (${errors.joinToString("; ")})")
}
