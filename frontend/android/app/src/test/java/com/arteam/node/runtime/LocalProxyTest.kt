package com.arteam.node.runtime

import java.io.BufferedInputStream
import java.io.IOException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.ServerSocket
import java.net.Socket
import java.net.URI
import java.util.Base64
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread
import org.junit.Assert.*
import org.junit.Test

class LocalProxyTest {
    @Test fun fakeDnsUsesOnlyVpnForKnownCodexHttpsHosts() {
        fun open(host: String, port: Int, ip: String, vpn: ((InetAddress, Int) -> Socket)?) =
            dialUpstream(host, port, resolve = { arrayOf(InetAddress.getByName(ip)) },
                proxies = { _, _, _ -> emptyList() }, vpnSocket = vpn,
                connectDirect = { _, _ -> error("Never dial a non-public IP directly") })
        val dial: (InetAddress, Int) -> Socket = { address, port ->
            assertEquals("198.18.0.33", address.hostAddress)
            assertEquals(443, port)
            Socket()
        }
        open("chatgpt.com", 443, "198.18.0.33", dial).close()
        assertThrows(IOException::class.java) { open("chatgpt.com", 443, "198.18.0.33", null) }
        assertThrows(IOException::class.java) { open("outside.example", 443, "198.18.0.33", dial) }
        assertThrows(IOException::class.java) { open("chatgpt.com", 80, "198.18.0.33", dial) }
        for (ip in listOf("127.0.0.1", "10.0.0.1", "169.254.169.254", "192.168.0.2", "::1")) {
            assertThrows(IOException::class.java) { open("chatgpt.com", 443, ip, dial) }
        }
    }

    @Test fun rejectsUnauthenticatedOffListAndInvalidPortWithoutDialing() {
        val attempts = AtomicInteger()
        val audit = CopyOnWriteArrayList<String>()
        LocalProxy(setOf("api.example.com"), audit::add) { _, _ ->
            attempts.incrementAndGet()
            error("The proxy must reject this request")
        }.use { proxy ->
            assertTrue(exchange(proxy, "CONNECT api.example.com:443 HTTP/1.1\r\n\r\n").contains("407"))
            assertTrue(exchange(proxy, connect("api.example.com.other.test:443", proxy)).contains("403"))
            assertTrue(exchange(proxy, connect("api.example.com:22", proxy)).contains("400"))
            assertTrue(exchange(proxy, connect("127.0.0.1:443", proxy)).contains("400"))
            assertTrue(exchange(proxy, connect("api.example.com:443/path", proxy)).contains("400"))
            assertEquals(0, attempts.get())
            assertTrue(audit.any { it.contains("api.example.com.other.test:443 denied") })
            assertFalse(audit.any { it.contains(URI(proxy.url).userInfo) })
        }
    }

    @Test fun forwardsHttpWithoutLeakingProxyCredentialsOrHopHeaders() {
        server { upstream ->
            upstream.getInputStream().buffered().let { input ->
                val head = requireNotNull(input.readHead())
                assertEquals("POST", head.method)
                assertEquals("/submit?id=3", head.target)
                assertEquals("api.example.com", head.headers["host"])
                assertEquals("close", head.headers["connection"])
                assertFalse(head.headers.containsKey("proxy-authorization"))
                assertFalse(head.headers.containsKey("x-hop"))
                assertEquals("hello", input.readNBytes(head.length(200)).toString(Charsets.UTF_8))
                upstream.getOutputStream().http("200 OK", "accepted".toByteArray())
            }
        }.use { (server, done) ->
            LocalProxy(setOf("api.example.com"), {}) { host, port ->
                assertEquals("api.example.com", host)
                assertEquals(80, port)
                Socket("127.0.0.1", server.localPort)
            }.use { proxy ->
                val result = exchange(proxy, "POST http://api.example.com/submit?id=3 HTTP/1.1\r\n" +
                    "Host: different.test\r\n${auth(proxy)}Connection: X-Hop\r\nX-Hop: yes\r\nContent-Length: 5\r\n\r\nhello")
                assertTrue(result.startsWith("HTTP/1.1 200 OK"))
                assertTrue(result.endsWith("accepted"))
            }
            done.get()
        }
    }

    @Test fun tunnelRelaysBothWaysAndPreservesHalfClose() {
        server { upstream ->
            val request = upstream.getInputStream().readBytes().toString(Charsets.UTF_8)
            assertEquals("application data", request)
            upstream.getOutputStream().write("reply".toByteArray())
            upstream.shutdownOutput()
        }.use { (server, done) ->
            LocalProxy(setOf("api.example.com"), {}) { host, port ->
                assertEquals("api.example.com", host)
                assertEquals(443, port)
                Socket("127.0.0.1", server.localPort)
            }.use { proxy ->
                socket(proxy).use { socket ->
                    val input = BufferedInputStream(socket.getInputStream())
                    socket.getOutputStream().write(connect("api.example.com:443", proxy).toByteArray())
                    assertEquals("HTTP/1.1 200 Connection Established", input.line(256))
                    assertEquals("", input.line(256))
                    socket.getOutputStream().write("application data".toByteArray())
                    socket.shutdownOutput()
                    assertEquals("reply", input.readBytes().toString(Charsets.UTF_8))
                }
            }
            done.get()
        }
    }

    @Test fun blocksPrivateFakeIpAndLoopbackAddresses() {
        for (allowed in listOf("8.8.8.8", "2606:4700::1111")) {
            assertTrue("Must allow public address $allowed", allowedUpstreamAddress(InetAddress.getByName(allowed)))
        }
        for (blocked in listOf("10.0.0.1", "100.64.0.1", "172.16.0.1", "192.168.1.1", "fd00::2",
            "169.254.169.254", "198.18.0.1", "fe80::1", "127.0.0.1", "127.1.2.3", "0.0.0.0", "::1", "::", "224.0.0.1")) {
            assertFalse("Must block loopback/unspecified/multicast $blocked", allowedUpstreamAddress(InetAddress.getByName(blocked)))
        }
        LocalProxy(setOf("api.example.com"), {}) { _, _ -> error("A malformed request must never dial") }.use { proxy ->
            val start = "POST http://api.example.com/ HTTP/1.1\r\n${auth(proxy)}"
            assertTrue(exchange(proxy, start + "Content-Length: 0\r\nContent-Length: 2\r\n\r\n").contains("400"))
            assertTrue(exchange(proxy, start + "Transfer-Encoding: chunked\r\n\r\n").contains("400"))
        }
    }

    @Test fun dialUpstreamAllowsFakeIpAndRejectsLoopbackResolution() {
        val dialed = CopyOnWriteArrayList<InetAddress>()
        server { upstream ->
            upstream.getOutputStream().write("ok".toByteArray())
            upstream.shutdownOutput()
        }.use { (server, done) ->
            val socket = dialUpstream(
                host = "auth.openai.com",
                port = 443,
                resolve = { arrayOf(InetAddress.getByName("8.8.8.8")) },
                proxies = { _, _, _ -> emptyList() },
                connectDirect = { addr, _ ->
                    dialed.add(addr)
                    Socket("127.0.0.1", server.localPort)
                },
            )
            socket.use { assertEquals("ok", it.getInputStream().readBytes().toString(Charsets.UTF_8)) }
            assertEquals(listOf("8.8.8.8"), dialed.map { it.hostAddress })
            done.get()
        }

        val err = assertThrows(IOException::class.java) {
            dialUpstream(
                host = "auth.openai.com",
                port = 443,
                resolve = { arrayOf(InetAddress.getByName("127.0.0.1"), InetAddress.getByName("::1")) },
                proxies = { _, _, _ -> emptyList() },
            )
        }
        assertTrue(err.message.orEmpty().contains("loopback"))
    }

    @Test fun dialUpstreamUsesSystemHttpProxyWhenConfigured() {
        // Coalesce the CONNECT response and early TLS/tunnel payload into a single TCP write
        // to prove connectViaHttpProxy never swallows early tunnel bytes via buffered pre-reading.
        server { proxyConn ->
            val input = BufferedInputStream(proxyConn.getInputStream())
            val head = requireNotNull(input.readHead())
            assertEquals("CONNECT", head.method)
            assertEquals("auth.openai.com:443", head.target)
            val coalesced = "HTTP/1.1 200 Connection Established\r\nProxy-Agent: test\r\n\r\nvia-proxy-early-bytes"
            proxyConn.getOutputStream().write(coalesced.toByteArray(Charsets.ISO_8859_1))
            proxyConn.getOutputStream().flush()
            proxyConn.shutdownOutput()
        }.use { (proxyServer, done) ->
            val systemProxy = Proxy(Proxy.Type.HTTP, InetSocketAddress("127.0.0.1", proxyServer.localPort))
            val audit = CopyOnWriteArrayList<String>()
            val socket = dialUpstream(
                host = "auth.openai.com",
                port = 443,
                audit = audit::add,
                resolve = { error("Must not resolve directly when system proxy succeeds") },
                proxies = { _, _, _ -> listOf(systemProxy) },
            )
            socket.use {
                assertEquals("via-proxy-early-bytes", it.getInputStream().readBytes().toString(Charsets.UTF_8))
            }
            assertTrue(audit.any { it.contains("via HTTP") })
            done.get()
        }
    }

    @Test fun auditsSanitizedFailureReasonOn502WithoutLeakingSecrets() {
        val audit = CopyOnWriteArrayList<String>()
        LocalProxy(setOf("auth.openai.com"), audit::add) { _, _ ->
            throw IOException("upstream failed with Bearer secret-token-123")
        }.use { proxy ->
            assertTrue(exchange(proxy, connect("auth.openai.com:443", proxy)).contains("502"))
            val failureLine = audit.first { it.contains("unavailable:") }
            assertTrue(failureLine.contains("[REDACTED]"))
            assertFalse(failureLine.contains("secret-token-123"))
            assertFalse(failureLine.contains(URI(proxy.url).userInfo))
        }
    }

    private fun connect(host: String, proxy: LocalProxy) = "CONNECT $host HTTP/1.1\r\n${auth(proxy)}\r\n"

    private fun auth(proxy: LocalProxy) =
        "Proxy-Authorization: Basic " + Base64.getEncoder().encodeToString(URI(proxy.url).userInfo.toByteArray()) + "\r\n"

    private fun socket(proxy: LocalProxy) = Socket("127.0.0.1", URI(proxy.url).port).apply { soTimeout = 3_000 }

    private fun exchange(proxy: LocalProxy, request: String) = socket(proxy).use {
        it.getOutputStream().write(request.toByteArray())
        it.getInputStream().readBytes().toString(Charsets.UTF_8)
    }

    private class Fixture(
        val server: ServerSocket,
        val done: java.util.concurrent.CompletableFuture<Unit>,
    ) : AutoCloseable {
        operator fun component1() = server
        operator fun component2() = done
        override fun close() = server.close()
    }

    private fun server(handle: (Socket) -> Unit): Fixture {
        val server = ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"))
        val done = java.util.concurrent.CompletableFuture<Unit>()
        thread(isDaemon = true) {
            runCatching { server.accept().use { it.soTimeout = 3_000; handle(it) } }
                .fold({ done.complete(it) }, { done.completeExceptionally(it) })
        }
        return Fixture(server, done)
    }
}
