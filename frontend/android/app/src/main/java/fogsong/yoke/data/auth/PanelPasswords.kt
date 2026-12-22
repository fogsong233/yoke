package fogsong.yoke.data.auth

import android.content.Context
import org.json.JSONObject

/** Last successful login per canonical Center origin. Independent of session expiry and sign-out. */
internal class PanelPasswords(
    context: Context,
    val origin: String,
    private val cipher: SessionCipher = AndroidKeystoreCipher,
) {
    class Login(val username: String?, val password: String)

    private val prefs = context.applicationContext.getSharedPreferences("yoke_panel_logins", Context.MODE_PRIVATE)
    private val disabledKey = "disabled:$origin"
    val enabled get() = !prefs.getBoolean(disabledKey, false)

    fun forget() {
        prefs.edit().remove(origin).putBoolean(disabledKey, true).apply()
    }

    fun read(): Login? {
        if (!enabled) return null
        val data = prefs.getString(origin, null) ?: return null
        return runCatching {
            val entry = JSONObject(cipher.decrypt(data) ?: return null)
            if (entry.getString("panel") != origin) return null
            Login(entry.optString("user").takeIf { it.isNotBlank() }, entry.getString("password"))
        }.getOrNull()
    }

    fun save(username: String?, password: String): Boolean = runCatching {
        val entry = JSONObject().put("panel", origin).put("user", username.orEmpty().trim()).put("password", password)
        val encrypted = cipher.encrypt(entry.toString())
        if (encrypted.isEmpty()) return false
        prefs.edit().putString(origin, encrypted).remove(disabledKey).commit()
    }.getOrDefault(false)
}
