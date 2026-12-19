package com.arteam.node.client

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.KeyStore
import java.util.Base64
import java.util.concurrent.ConcurrentHashMap
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import okhttp3.Cookie
import okhttp3.CookieJar
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import org.json.JSONArray
import org.json.JSONObject

/**
 * Encrypts sensitive session cookies using Android Keystore AES-256-GCM.
 * Falls back cleanly to in-memory storage inside unit tests where the Android Keystore is absent.
 */
internal interface SessionCipher {
    fun encrypt(plain: String): String
    fun decrypt(encoded: String): String?
}

internal object AndroidKeystoreCipher : SessionCipher {
    private const val KEY_ALIAS = "arteam_center_session_v1"
    private const val PROVIDER = "AndroidKeyStore"
    private const val TRANSFORM = "AES/GCM/NoPadding"

    private fun keyOrCreate(): SecretKey? = runCatching {
        val store = KeyStore.getInstance(PROVIDER).apply { load(null) }
        (store.getKey(KEY_ALIAS, null) as? SecretKey) ?: KeyGenerator.getInstance(
            KeyProperties.KEY_ALGORITHM_AES,
            PROVIDER,
        ).apply {
            init(
                KeyGenParameterSpec.Builder(
                    KEY_ALIAS,
                    KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
                )
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setKeySize(256)
                    .build(),
            )
        }.generateKey()
    }.getOrNull()

    override fun encrypt(plain: String): String {
        val key = keyOrCreate() ?: return ""
        return runCatching {
            val cipher = Cipher.getInstance(TRANSFORM)
            cipher.init(Cipher.ENCRYPT_MODE, key)
            val iv = cipher.iv
            val bytes = cipher.doFinal(plain.toByteArray(Charsets.UTF_8))
            val enc = Base64.getEncoder()
            "${enc.encodeToString(iv)}:${enc.encodeToString(bytes)}"
        }.getOrDefault("")
    }

    override fun decrypt(encoded: String): String? {
        if (':' !in encoded) return null
        val key = keyOrCreate() ?: return null
        return runCatching {
            val (ivB64, dataB64) = encoded.split(':', limit = 2)
            val dec = Base64.getDecoder()
            val iv = dec.decode(ivB64)
            val data = dec.decode(dataB64)
            val cipher = Cipher.getInstance(TRANSFORM)
            cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, iv))
            String(cipher.doFinal(data), Charsets.UTF_8)
        }.getOrNull()
    }
}

internal class CenterCookieJar(
    private val loadRaw: () -> String?,
    private val saveRaw: (String?) -> Unit,
    private val cipher: SessionCipher = AndroidKeystoreCipher,
    private val clock: () -> Long = System::currentTimeMillis,
) : CookieJar {
    private val store = ConcurrentHashMap<String, MutableMap<String, Cookie>>()

    init {
        restore()
    }

    @Synchronized
    override fun saveFromResponse(url: HttpUrl, cookies: List<Cookie>) {
        if (cookies.isEmpty()) return
        val originKey = originKeyOf(url)
        val bucket = store.getOrPut(originKey) { LinkedHashMap() }
        val now = clock()
        var changed = false
        for (cookie in cookies) {
            if (cookie.expiresAt <= now) {
                if (bucket.remove(cookie.name) != null) changed = true
            } else {
                bucket[cookie.name] = cookie
                changed = true
            }
        }
        if (bucket.isEmpty()) store.remove(originKey)
        if (changed) persist()
    }

    @Synchronized
    override fun loadForRequest(url: HttpUrl): List<Cookie> {
        val originKey = originKeyOf(url)
        val bucket = store[originKey] ?: return emptyList()
        val now = clock()
        val expired = bucket.entries.filter { it.value.expiresAt <= now }.map { it.key }
        if (expired.isNotEmpty()) {
            expired.forEach(bucket::remove)
            if (bucket.isEmpty()) store.remove(originKey)
            persist()
        }
        return bucket.values.filter { it.matches(url) }
    }

    @Synchronized
    fun cookieHeader(origin: String): String? {
        val url = origin.toHttpUrlOrNull() ?: return null
        val cookies = loadForRequest(url)
        if (cookies.isEmpty()) return null
        return cookies.joinToString("; ") { "${it.name}=${it.value}" }
    }

    @Synchronized
    fun hasSessionCookie(origin: String): Boolean {
        val url = origin.toHttpUrlOrNull() ?: return false
        return loadForRequest(url).any {
            it.name == "__Host-agent_team_session" ||
                it.name == "agent_team_local" ||
                it.name == "agent_team_session"
        }
    }

    @Synchronized
    fun clearOrigin(origin: String) {
        val url = origin.toHttpUrlOrNull() ?: return
        if (store.remove(originKeyOf(url)) != null) persist()
    }

    @Synchronized
    fun clearAll() {
        store.clear()
        saveRaw(null)
    }

    private fun originKeyOf(url: HttpUrl): String {
        val defaultPort = if (url.scheme == "https") 443 else 80
        val portPart = if (url.port == defaultPort) "" else ":${url.port}"
        return "${url.scheme}://${url.host.lowercase()}$portPart"
    }

    private fun persist() {
        val root = JSONObject()
        for ((origin, bucket) in store) {
            val arr = JSONArray()
            for (cookie in bucket.values) {
                arr.put(
                    JSONObject()
                        .put("name", cookie.name)
                        .put("value", cookie.value)
                        .put("domain", cookie.domain)
                        .put("path", cookie.path)
                        .put("expiresAt", cookie.expiresAt)
                        .put("secure", cookie.secure)
                        .put("httpOnly", cookie.httpOnly)
                        .put("hostOnly", cookie.hostOnly),
                )
            }
            root.put(origin, arr)
        }
        val plain = root.toString()
        val encrypted = cipher.encrypt(plain)
        saveRaw(encrypted.ifEmpty { null })
    }

    private fun restore() {
        val encoded = loadRaw() ?: return
        val plain = cipher.decrypt(encoded) ?: return
        val now = clock()
        runCatching {
            val root = JSONObject(plain)
            val keys = root.keys()
            while (keys.hasNext()) {
                val origin = keys.next()
                val arr = root.optJSONArray(origin) ?: continue
                val bucket = LinkedHashMap<String, Cookie>()
                for (i in 0 until arr.length()) {
                    val obj = arr.optJSONObject(i) ?: continue
                    val expires = obj.optLong("expiresAt", 0L)
                    if (expires <= now) continue
                    val builder = Cookie.Builder()
                        .name(obj.getString("name"))
                        .value(obj.getString("value"))
                        .path(obj.optString("path", "/"))
                        .expiresAt(expires)
                    val domain = obj.getString("domain")
                    if (obj.optBoolean("hostOnly", true)) builder.hostOnlyDomain(domain)
                    else builder.domain(domain)
                    if (obj.optBoolean("secure", false)) builder.secure()
                    if (obj.optBoolean("httpOnly", false)) builder.httpOnly()
                    val cookie = builder.build()
                    bucket[cookie.name] = cookie
                }
                if (bucket.isNotEmpty()) store[origin] = bucket
            }
        }
    }

    companion object {
        private const val PREFS_NAME = "arteam_center_auth"
        private const val KEY_COOKIES = "cookies_enc"

        fun create(context: Context): CenterCookieJar {
            val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            return CenterCookieJar(
                loadRaw = { prefs.getString(KEY_COOKIES, null) },
                saveRaw = { value ->
                    val edit = prefs.edit()
                    if (value == null) edit.remove(KEY_COOKIES) else edit.putString(KEY_COOKIES, value)
                    edit.apply()
                },
            )
        }
    }
}
