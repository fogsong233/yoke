package com.arteam.node.client

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.LruCache
import com.arteam.node.CenterAddress
import java.io.File
import java.security.MessageDigest
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request

/**
 * Lightweight authenticated OkHttp bitmap loader with memory LRU + disk cache.
 * Zero extra third-party image dependencies required.
 */
internal class ImageLoader(
    context: Context,
    private val httpClient: () -> OkHttpClient,
    private val centerOrigin: () -> String?,
) {
    private val diskDir = File(context.applicationContext.cacheDir, "arteam_images").apply {
        if (!isDirectory) mkdirs()
    }
    private val memoryCache = object : LruCache<String, Bitmap>(24 * 1024 * 1024) {
        override fun sizeOf(key: String, value: Bitmap): Int = value.byteCount
    }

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
        val cacheKey = "${hash(url)}_$maxDimPx"
        memoryCache.get(cacheKey)?.let { return it }
        return withContext(Dispatchers.IO) {
            val diskFile = File(diskDir, hash(url))
            val bytes = if (diskFile.isFile && diskFile.length() > 0L) {
                runCatching { diskFile.readBytes() }.getOrNull()
            } else {
                fetchAndCache(url, diskFile)
            } ?: return@withContext null
            decodeDownsampled(bytes, maxDimPx)?.also { memoryCache.put(cacheKey, it) }
        }
    }

    private fun fetchAndCache(url: String, diskFile: File): ByteArray? {
        val origin = centerOrigin()
        val parsed = CenterAddress.parse(url) ?: return null
        val req = Request.Builder().url(url).get().apply {
            if (origin != null && parsed.origin == origin) header("Origin", origin)
        }.build()
        return runCatching {
            httpClient().newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) return@use null
                val bytes = resp.body?.bytes() ?: return@use null
                if (bytes.size in 1..(16 * 1024 * 1024)) {
                    runCatching { diskFile.writeBytes(bytes) }
                }
                bytes
            }
        }.getOrNull()
    }

    private fun decodeDownsampled(bytes: ByteArray, maxDimPx: Int): Bitmap? = runCatching {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        var sample = 1
        val largest = maxOf(bounds.outWidth, bounds.outHeight)
        while (largest / sample > maxDimPx) sample *= 2
        val opts = BitmapFactory.Options().apply {
            inSampleSize = sample
            inPreferredConfig = Bitmap.Config.ARGB_8888
        }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts)
    }.getOrNull()

    fun clearCache() {
        memoryCache.evictAll()
        diskDir.listFiles()?.forEach { runCatching { it.delete() } }
    }

    private fun hash(input: String): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(input.toByteArray(Charsets.UTF_8))
        return digest.joinToString("") { "%02x".format(it) }.take(32)
    }
}
