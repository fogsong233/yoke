package com.arteam.node

import java.io.BufferedInputStream
import java.net.InetAddress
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

    @Test fun disallowsPrivateRoutesAndAmbiguousHttpFraming() {
        for (host in listOf("127.0.0.1", "10.0.0.1", "100.64.0.1", "169.254.169.254", "192.168.0.1", "::1", "fe80::1", "fd00::2")) {
            assertFalse(host, publicAddress(InetAddress.getByName(host)))
        }
        assertTrue(publicAddress(InetAddress.getByName("8.8.8.8")))
        assertTrue(publicAddress(InetAddress.getByName("2606:4700::1111")))
        LocalProxy(setOf("api.example.com"), {}) { _, _ -> error("A malformed request must never dial") }.use { proxy ->
            val start = "POST http://api.example.com/ HTTP/1.1\r\n${auth(proxy)}"
            assertTrue(exchange(proxy, start + "Content-Length: 0\r\nContent-Length: 2\r\n\r\n").contains("400"))
            assertTrue(exchange(proxy, start + "Transfer-Encoding: chunked\r\n\r\n").contains("400"))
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
