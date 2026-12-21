package com.arteam.node.data.media

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.LruCache
import com.arteam.node.core.CenterAddress
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.net.InetAddress
import java.net.URI
import java.security.MessageDigest
import java.util.Locale
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.CookieJar
import okhttp3.OkHttpClient
import okhttp3.Request

private class ImageSizeExceeded(limit: Int) : IOException("Response exceeds limit ($limit bytes)")

internal const val MAX_IMAGE_BYTES = 50 * 1024 * 1024

private fun copyBounded(input: InputStream, output: java.io.OutputStream, maxBytes: Int) {
    val buffer = ByteArray(16 * 1024)
    var remaining = maxBytes
    while (remaining > 0) {
        val count = input.read(buffer, 0, minOf(remaining, buffer.size))
        if (count < 0) return
        output.write(buffer, 0, count)
        remaining -= count
    }
    if (input.read() != -1) throw ImageSizeExceeded(maxBytes)
}

internal fun readBoundedBytes(stream: InputStream, maxBytes: Int): ByteArray =
    ByteArrayOutputStream().also { copyBounded(stream, it, maxBytes) }.toByteArray()

// Open the provider only once, then release it before any decoding, retries or upload.
internal fun <T> withImageSnapshot(directory: File, source: () -> InputStream, useSnapshot: (File) -> T): T {
    val temp = File.createTempFile("image-", ".part", directory)
    try {
        source().use { input ->
            temp.outputStream().use { output -> copyBounded(input, output, MAX_IMAGE_BYTES) }
        }
        return useSnapshot(temp)
    } finally {
        temp.delete()
    }
}

internal fun isLoopbackOrPrivateHost(host: String, resolve: (String) -> Array<InetAddress> = InetAddress::getAllByName): Boolean {
    val lower = host.lowercase(Locale.ROOT).trimEnd('.')
    if (lower.isEmpty() || lower == "localhost" || lower.endsWith(".localhost") || lower.endsWith(".local")) {
        return true
    }
    val literal = parseIpLiteralOrNull(lower)
    if (literal != null) return isNonPublicAddress(literal)
    // Reject unresolvable hosts cleanly when validating public external URLs
    val resolved = runCatching { resolve(lower) }.getOrNull() ?: return true
    if (resolved.isEmpty()) return true
    return resolved.any(::isNonPublicAddress)
}

private fun parseIpLiteralOrNull(host: String): InetAddress? {
    val unbracketed = host.removePrefix("[").removeSuffix("]")
    val ipv4 = Regex("""^(\d{1,3}\.){3}\d{1,3}$""").matches(unbracketed)
    val ipv6 = ':' in unbracketed && Regex("""^[0-9a-f:.%]+$""", RegexOption.IGNORE_CASE).matches(unbracketed)
    if (!ipv4 && !ipv6) return null
    return runCatching { InetAddress.getByName(unbracketed) }.getOrNull()
}

internal fun isNonPublicAddress(addr: InetAddress): Boolean {
    if (addr.isAnyLocalAddress || addr.isLoopbackAddress || addr.isLinkLocalAddress ||
        addr.isSiteLocalAddress || addr.isMulticastAddress
    ) return true
    val b = addr.address
    if (b.size == 4) {
        val o0 = b[0].toInt() and 0xFF
        val o1 = b[1].toInt() and 0xFF
        if (o0 == 0 || o0 == 10 || o0 == 127) return true
        if (o0 == 100 && o1 in 64..127) return true // CGNAT 100.64.0.0/10
        if (o0 == 169 && o1 == 254) return true
        if (o0 == 172 && o1 in 16..31) return true
        if (o0 == 192 && o1 == 168) return true
        if (o0 == 198 && (o1 == 18 || o1 == 19)) return true // benchmark / fake-ip
        if (o0 >= 224) return true
    } else if (b.size == 16) {
        val o0 = b[0].toInt() and 0xFF
        if ((o0 and 0xFE) == 0xFC) return true // fc00::/7 ULA
        // IPv4-mapped ::ffff:a.b.c.d
        val v4Mapped = (0 until 10).all { b[it].toInt() == 0 } && (b[10].toInt() and 0xFF) == 0xFF && (b[11].toInt() and 0xFF) == 0xFF
        if (v4Mapped) {
            val v4 = InetAddress.getByAddress(b.copyOfRange(12, 16))
            return isNonPublicAddress(v4)
        }
    }
    return false
}

/**
 * Classifies an image URL:
 * - Same origin as paired Center: allowed with authenticated client + Origin header.
 * - Any external URL: allowed only if HTTPS and strictly public (no loopback/private/link-local SSRF), fetched cookie-free.
 * - Everything else (http loopback on any port, plain http, file URIs, private IPs): blocked.
 */
internal enum class ImageFetchPolicy { BLOCKED, CENTER_AUTH, PUBLIC_NO_COOKIE }

internal fun classifyImageUrl(
    url: String,
    centerOrigin: String?,
    resolve: (String) -> Array<InetAddress> = InetAddress::getAllByName,
): ImageFetchPolicy {
    val parsed = CenterAddress.parse(url) ?: return ImageFetchPolicy.BLOCKED
    if (centerOrigin != null && parsed.origin == centerOrigin) return ImageFetchPolicy.CENTER_AUTH
    val uri = runCatching { URI(url) }.getOrNull() ?: return ImageFetchPolicy.BLOCKED
    if (!uri.scheme.equals("https", ignoreCase = true)) return ImageFetchPolicy.BLOCKED
    val host = uri.host ?: return ImageFetchPolicy.BLOCKED
    return if (isLoopbackOrPrivateHost(host, resolve)) ImageFetchPolicy.BLOCKED else ImageFetchPolicy.PUBLIC_NO_COOKIE
}

/**
 * Lightweight OkHttp bitmap loader with memory LRU + disk cache, streaming byte caps,
 * strict SSRF protection, and cookie isolation for non-Center images.
 */
internal class ImageLoader(
    context: Context,
    private val httpClient: () -> OkHttpClient,
    private val centerOrigin: () -> String?,
    private val publicHttpClient: () -> OkHttpClient = {
        OkHttpClient.Builder()
            .cookieJar(CookieJar.NO_COOKIES)
            .followRedirects(false)
            .followSslRedirects(false)
            .build()
    },
    private val resolver: (String) -> Array<InetAddress> = InetAddress::getAllByName,
) {
    private val diskDir = File(context.applicationContext.cacheDir, "arteam_images").apply {
        if (!isDirectory) mkdirs()
    }
    private val memoryCache = object : LruCache<String, Bitmap>(24 * 1024 * 1024) {
        override fun sizeOf(key: String, value: Bitmap): Int = value.byteCount
    }
    private val cacheGeneration = AtomicInteger(0)

    fun resolveUrl(raw: String): String {
        if (raw.startsWith("http://", ignoreCase = true) || raw.startsWith("https://", ignoreCase = true)) {
            return raw
        }
        val origin = centerOrigin() ?: return raw
        return when {
            raw.startsWith("/") -> origin + raw
            else -> "$origin/$raw"
        }
    }

    suspend fun load(rawUrl: String, maxDimPx: Int = 1440): Bitmap? {
        val url = resolveUrl(rawUrl)
        val policy = classifyImageUrl(url, centerOrigin(), resolver)
        if (policy == ImageFetchPolicy.BLOCKED) return null
        val cacheKey = "${hash(url)}_$maxDimPx"
        memoryCache.get(cacheKey)?.let { return it }
        val gen = cacheGeneration.get()
        return withContext(Dispatchers.IO) {
            val diskFile = File(diskDir, hash(url))
            val cached = if (diskFile.isFile && diskFile.length() in 1..MAX_IMAGE_BYTES.toLong()) {
                decodeDownsampled(diskFile, maxDimPx)
            } else null
            val bitmap = cached ?: fetchAndCache(url, policy, diskFile, gen, maxDimPx)
            if (cacheGeneration.get() != gen) return@withContext null
            bitmap?.also { memoryCache.put(cacheKey, it) }
        }
    }

    private suspend fun fetchAndCache(
        url: String, policy: ImageFetchPolicy, diskFile: File, gen: Int, maxDimPx: Int,
    ): Bitmap? {
        val origin = centerOrigin()
        val authenticated = policy == ImageFetchPolicy.CENTER_AUTH
        if (authenticated && CenterAddress.parse(url)?.origin != origin) return null
        val client = if (authenticated) httpClient() else publicHttpClient()
        val req = Request.Builder().url(url).get().apply {
            if (authenticated && origin != null) header("Origin", origin)
        }.build()
        repeat(2) { attempt ->
            if (attempt != 0) kotlinx.coroutines.delay(200)
            if (cacheGeneration.get() != gen || (authenticated && origin != centerOrigin())) return null
            val bitmap = try {
                client.newCall(req).execute().use { resp ->
                    if (!resp.isSuccessful) return null
                    val body = resp.body ?: return null
                    if (body.contentLength() > MAX_IMAGE_BYTES) return null
                    withImageSnapshot(diskDir, body::byteStream) { file ->
                        val decoded = decodeDownsampled(file, maxDimPx) ?: return@withImageSnapshot null
                        if (cacheGeneration.get() != gen) return@withImageSnapshot null
                        // Publish only complete, decodable responses. A failed rename just skips caching.
                        file.renameTo(diskFile)
                        decoded
                    }
                }
            } catch (failure: IOException) {
                if (failure is javax.net.ssl.SSLException || failure is java.net.UnknownHostException ||
                    failure is java.io.InterruptedIOException || failure is ImageSizeExceeded) return null
                return@repeat
            }
            // A prematurely terminated chunked response may decode to null without an IO error.
            if (bitmap != null) return bitmap
        }
        return null
    }

    private fun decodeDownsampled(file: File, maxDimPx: Int): Bitmap? = runCatching {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(file.path, bounds)
        var sample = 1
        val largest = maxOf(bounds.outWidth, bounds.outHeight)
        if (largest <= 0 || maxDimPx <= 0) return null
        while (largest.toLong() > maxDimPx.toLong() * sample) sample *= 2
        val opts = BitmapFactory.Options().apply {
            inSampleSize = sample
            inPreferredConfig = Bitmap.Config.ARGB_8888
        }
        BitmapFactory.decodeFile(file.path, opts)
    }.getOrNull()

    fun clearCache() {
        cacheGeneration.incrementAndGet()
        memoryCache.evictAll()
        diskDir.listFiles()?.forEach { runCatching { it.delete() } }
    }

    private fun hash(input: String): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(input.toByteArray(Charsets.UTF_8))
        return digest.joinToString("") { "%02x".format(it) }.take(32)
    }
}
