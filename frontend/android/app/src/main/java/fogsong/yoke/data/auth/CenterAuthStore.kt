package fogsong.yoke.data.auth

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import java.security.GeneralSecurityException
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
 * Self-heals when a keystore key is permanently invalidated or corrupted.
 */
internal interface SessionCipher {
    fun encrypt(plain: String): String
    fun decrypt(encoded: String): String?
}

internal object AndroidKeystoreCipher : SessionCipher {
    private const val KEY_ALIAS = "arteam_center_session_v1"
    private const val PROVIDER = "AndroidKeyStore"
    private const val TRANSFORM = "AES/GCM/NoPadding"

    private fun openStore(): KeyStore = KeyStore.getInstance(PROVIDER).apply { load(null) }

    private fun createKey(): SecretKey = KeyGenerator.getInstance(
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

    private fun deleteKey() {
        runCatching {
            val store = openStore()
            if (store.containsAlias(KEY_ALIAS)) store.deleteEntry(KEY_ALIAS)
        }
    }

    private fun keyOrCreate(forceRecreate: Boolean = false): SecretKey? = runCatching {
        if (forceRecreate) deleteKey()
        val store = openStore()
        (store.getKey(KEY_ALIAS, null) as? SecretKey) ?: createKey()
    }.getOrNull()

    override fun encrypt(plain: String): String {
        val bytes = plain.toByteArray(Charsets.UTF_8)
        for (attempt in 0..1) {
            val key = keyOrCreate(forceRecreate = attempt == 1) ?: return ""
            try {
                val cipher = Cipher.getInstance(TRANSFORM)
                cipher.init(Cipher.ENCRYPT_MODE, key)
                val iv = cipher.iv
                val encrypted = cipher.doFinal(bytes)
                val enc = Base64.getEncoder()
                return "${enc.encodeToString(iv)}:${enc.encodeToString(encrypted)}"
            } catch (_: KeyPermanentlyInvalidatedException) {
                deleteKey()
            } catch (_: GeneralSecurityException) {
                deleteKey()
            }
        }
        return ""
    }

    override fun decrypt(encoded: String): String? {
        if (':' !in encoded) return null
        val key = keyOrCreate() ?: return null
        return try {
            val (ivB64, dataB64) = encoded.split(':', limit = 2)
            val dec = Base64.getDecoder()
            val iv = dec.decode(ivB64)
            val data = dec.decode(dataB64)
            val cipher = Cipher.getInstance(TRANSFORM)
            cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, iv))
            String(cipher.doFinal(data), Charsets.UTF_8)
        } catch (_: KeyPermanentlyInvalidatedException) {
            deleteKey()
            null
        } catch (_: GeneralSecurityException) {
            null
        } catch (_: IllegalArgumentException) {
            null
        }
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
            if (!cookie.matches(url)) continue
            if (cookie.name.startsWith("__Host-") && (!url.isHttps || !cookie.secure || !cookie.hostOnly || cookie.path != "/")) continue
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

    /** Scope local recovery data to this login without exposing a credential to the UI. */
    @Synchronized
    fun outboxSession(origin: String): String? {
        val url = origin.toHttpUrlOrNull() ?: return null
        val sessions = loadForRequest(url).filter { isSessionCookieName(it.name) }.sortedBy { it.name }
        if (sessions.isEmpty()) return null
        val digest = java.security.MessageDigest.getInstance("SHA-256")
        sessions.forEach {
            digest.update(it.name.toByteArray())
            digest.update(0)
            digest.update(it.value.toByteArray())
            digest.update(0)
        }
        return java.util.Base64.getEncoder().encodeToString(digest.digest())
    }

    @Synchronized
    fun hasSessionCookie(origin: String): Boolean {
        val url = origin.toHttpUrlOrNull() ?: return false
        return loadForRequest(url).any { isSessionCookieName(it.name) }
    }

    @Synchronized
    fun clearOrigin(origin: String) {
        val url = origin.toHttpUrlOrNull() ?: return
        if (store.remove(originKeyOf(url)) != null) persist()
    }

    @Synchronized
    fun clearSessionCookies(origin: String) {
        val url = origin.toHttpUrlOrNull() ?: return
        val originKey = originKeyOf(url)
        val bucket = store[originKey] ?: return
        val removed = bucket.entries.removeAll { isSessionCookieName(it.key) }
        if (bucket.isEmpty()) store.remove(originKey)
        if (removed) persist()
    }

    @Synchronized
    fun clearAll() {
        store.clear()
        saveRaw(null)
    }

    private fun isSessionCookieName(name: String): Boolean =
        name == "__Host-agent_team_session" ||
            name == "agent_team_local" ||
            name == "agent_team_session"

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
        val plain = cipher.decrypt(encoded)
        if (plain == null) {
            // Purge corrupted or permanently invalidated ciphertext so future startups stay clean.
            saveRaw(null)
            return
        }
        val now = clock()
        var droppedAny = false
        val parsed = runCatching {
            val root = JSONObject(plain)
            val keys = root.keys()
            while (keys.hasNext()) {
                val origin = keys.next()
                val originUrl = origin.toHttpUrlOrNull()
                if (originUrl == null || originKeyOf(originUrl) != origin) {
                    droppedAny = true
                    continue
                }
                val arr = root.optJSONArray(origin)
                if (arr == null) {
                    droppedAny = true
                    continue
                }
                val bucket = LinkedHashMap<String, Cookie>()
                for (i in 0 until arr.length()) {
                    val obj = arr.optJSONObject(i) ?: continue
                    val expires = obj.optLong("expiresAt", 0L)
                    if (expires <= now) {
                        droppedAny = true
                        continue
                    }
                    val cookie = runCatching {
                        val name = obj.getString("name")
                        val builder = Cookie.Builder()
                            .name(name)
                            .value(obj.getString("value"))
                            .path(obj.optString("path", "/"))
                            .expiresAt(expires)
                        val domain = obj.getString("domain")
                        val hostOnly = obj.optBoolean("hostOnly", true)
                        if (hostOnly) builder.hostOnlyDomain(domain) else builder.domain(domain)
                        val secure = obj.optBoolean("secure", false)
                        if (secure) builder.secure()
                        if (obj.optBoolean("httpOnly", false)) builder.httpOnly()
                        val built = builder.build()
                        if (!built.matches(originUrl)) return@runCatching null
                        if (name.startsWith("__Host-") && (!originUrl.isHttps || !secure || !hostOnly || built.path != "/")) {
                            return@runCatching null
                        }
                        built
                    }.getOrNull()
                    if (cookie == null) {
                        droppedAny = true
                        continue
                    }
                    bucket[cookie.name] = cookie
                }
                if (bucket.isNotEmpty()) store[origin] = bucket
            }
        }
        if (parsed.isFailure) {
            store.clear()
            saveRaw(null)
        } else if (droppedAny) {
            persist()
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
