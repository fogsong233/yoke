package com.arteam.node

import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.Closeable
import java.io.EOFException
import java.io.InputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.Semaphore
import kotlin.concurrent.thread

internal class LoopbackListener(
    limit: Int,
    private val handler: (Socket) -> Unit,
) : Closeable {
    private val server = ServerSocket().apply {
        bind(InetSocketAddress(InetAddress.getByAddress(byteArrayOf(127, 0, 0, 1)), 0), limit)
    }
    private val workers = Executors.newFixedThreadPool(limit)
    private val slots = Semaphore(limit)
    private val connections = ConcurrentHashMap.newKeySet<Socket>()
    val address = "127.0.0.1:${server.localPort}"

    fun start(name: String) {
        thread(name = name, isDaemon = true) {
            while (!server.isClosed) {
                val client = runCatching { server.accept() }.getOrNull() ?: break
                if (!slots.tryAcquire()) {
                    client.close()
                    continue
                }
                connections.add(client)
                try {
                    workers.execute {
                        try {
                            client.use { if (!server.isClosed) handler(it) }
                        } finally {
                            connections.remove(client)
                            slots.release()
                        }
                    }
                } catch (_: RejectedExecutionException) {
                    connections.remove(client)
                    client.close()
                    slots.release()
                }
            }
        }
    }

    override fun close() {
        server.close()
        connections.forEach { runCatching { it.close() } }
        workers.shutdownNow()
    }
}

internal fun InputStream.line(limit: Int): String? {
    val buffer = ByteArrayOutputStream()
    while (buffer.size() <= limit) {
        when (val byte = read()) {
            -1 -> if (buffer.size() == 0) return null else throw EOFException("Incomplete line")
            10 -> {
                val bytes = buffer.toByteArray()
                val length = bytes.size - if (bytes.lastOrNull() == 13.toByte()) 1 else 0
                return String(bytes, 0, length, Charsets.ISO_8859_1)
            }
            else -> buffer.write(byte)
        }
    }
    throw IllegalArgumentException("Line exceeds limit")
}

internal data class HttpHead(
    val method: String,
    val target: String,
    val headers: Map<String, String>,
) {
    fun length(maximum: Int): Int {
        require("transfer-encoding" !in headers) { "Unsupported transfer encoding" }
        val header = headers["content-length"] ?: return 0
        require(header.isNotEmpty() && header.all { it in '0'..'9' }) { "Invalid content length" }
        return requireNotNull(header.toIntOrNull()?.takeIf { it in 0..maximum }) { "Invalid content length" }
    }
}

private val headerName = Regex("[!#$%&'*+.^_`|~0-9A-Za-z-]+")

internal fun BufferedInputStream.readHead(): HttpHead? {
    val request = line(4_096)?.split(" ") ?: return null
    require(request.size == 3 && request[2] in listOf("HTTP/1.0", "HTTP/1.1"))
    require(request[0].matches(Regex("[A-Z]{1,12}")) && request[1].all { it.code in 33..126 })
    val headers = mutableMapOf<String, String>()
    var remaining = 16_384
    repeat(65) {
        val raw = requireNotNull(line(minOf(remaining, 4_096))) { "Incomplete headers" }
        if (raw.isEmpty()) return HttpHead(request[0], request[1], headers)
        remaining -= raw.length + 2
        require(remaining > 0)
        val delimiter = raw.indexOf(':')
        require(delimiter > 0)
        val name = raw.substring(0, delimiter).lowercase(Locale.ROOT)
        val value = raw.substring(delimiter + 1).trim(' ', '\t')
        require(name.matches(headerName) && name !in headers)
        require(value.all { it == '\t' || (it.code >= 32 && it.code != 127) })
        headers[name] = value
    }
    throw IllegalArgumentException("Too many headers")
}

internal fun OutputStream.http(
    status: String,
    body: ByteArray = byteArrayOf(),
    headers: String = "",
) {
    write("HTTP/1.1 $status\r\nContent-Length: ${body.size}\r\nConnection: close\r\n$headers\r\n".toByteArray())
    write(body)
    flush()
}

internal fun InputStream.copyExactly(output: OutputStream, length: Int) {
    val buffer = ByteArray(8_192)
    var remaining = length
    while (remaining > 0) {
        val count = read(buffer, 0, minOf(remaining, buffer.size))
        if (count == -1) throw EOFException("Incomplete body")
        output.write(buffer, 0, count)
        remaining -= count
    }
}
