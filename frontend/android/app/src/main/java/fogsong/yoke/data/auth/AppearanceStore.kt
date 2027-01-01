package fogsong.yoke.data.auth

import fogsong.yoke.core.UiText
import android.content.Context
import android.content.SharedPreferences
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

internal enum class BloomTone(val index: Int, val label: String, val swatchHex: Long) {
    IRIS(0, "Iris", 0xFF5351DC),
    JADE(1, "Jade", 0xFF007865),
    ROSE(2, "Rose", 0xFFAE3A78),
    AMBER(3, "Amber", 0xFFAA5411),
    MONO(4, "Mono", 0xFF151515);

    companion object {
        fun fromIndex(index: Int) = entries.firstOrNull { it.index == index } ?: IRIS
    }
}

internal enum class ThemeMode(val wire: String, private val display: () -> String) {
    SYSTEM("system", { UiText.system }),
    LIGHT("light", { UiText.light }),
    DARK("dark", { UiText.dark });

    companion object {
        fun parse(value: String?) = entries.firstOrNull { it.wire == value } ?: DARK
    }

    val label get() = display()
}

internal data class AppearancePrefs(
    val tone: BloomTone = BloomTone.IRIS,
    val themeMode: ThemeMode = ThemeMode.DARK,
    val dynamicColor: Boolean = false,
    val readingSizeSp: Float = 15f,
    val compactMode: Boolean = false,
    val autoScroll: Boolean = true,
    val webFont: Boolean = true,
    val autoTakeoverRemote: Boolean = true,
)

internal class AppearanceStore(private val prefs: SharedPreferences) {
    private val mutableState = MutableStateFlow(load())
    val state: StateFlow<AppearancePrefs> = mutableState.asStateFlow()

    private fun load(): AppearancePrefs = AppearancePrefs(
        tone = BloomTone.fromIndex(prefs.getInt(KEY_TONE, 0)),
        themeMode = ThemeMode.parse(prefs.getString(KEY_THEME_MODE, ThemeMode.DARK.wire)),
        dynamicColor = prefs.getBoolean(KEY_DYNAMIC_COLOR, false),
        readingSizeSp = prefs.getFloat(KEY_READING_SIZE, 15f).coerceIn(13f, 18f),
        compactMode = prefs.getBoolean(KEY_COMPACT_MODE, false),
        webFont = prefs.getBoolean("web_font", true),
        autoScroll = prefs.getBoolean(KEY_AUTO_SCROLL, true),
        autoTakeoverRemote = prefs.getBoolean(KEY_AUTO_TAKEOVER_REMOTE, true),
    )

    fun reload() {
        mutableState.value = load()
    }

    fun update(transform: (AppearancePrefs) -> AppearancePrefs) {
        val next = transform(mutableState.value).copy(
            readingSizeSp = transform(mutableState.value).readingSizeSp.coerceIn(13f, 18f),
        )
        mutableState.value = next
        prefs.edit()
            .putInt(KEY_TONE, next.tone.index)
            .putString(KEY_THEME_MODE, next.themeMode.wire)
            .putBoolean(KEY_DYNAMIC_COLOR, next.dynamicColor)
            .putFloat(KEY_READING_SIZE, next.readingSizeSp)
            .putBoolean(KEY_COMPACT_MODE, next.compactMode)
            .putBoolean("web_font", next.webFont)
            .putBoolean(KEY_AUTO_SCROLL, next.autoScroll)
            .putBoolean(KEY_AUTO_TAKEOVER_REMOTE, next.autoTakeoverRemote)
            .apply()
    }

    var activeWorkspaceId: String?
        get() = prefs.getString(KEY_ACTIVE_WS, null)?.takeIf { it.isNotBlank() }
        set(value) {
            prefs.edit().apply {
                if (value.isNullOrBlank()) remove(KEY_ACTIVE_WS) else putString(KEY_ACTIVE_WS, value)
            }.apply()
        }

    // Hide the submitted values in this process until the encrypted outbox owns them.
    // Editing either key immediately invalidates that handoff, even for identical text.
    private val handoffs = mutableMapOf<String, String>()

    fun beginHandoff(workspaceId: String, messageId: String, text: String, recipient: String?) {
        val draftKey = DRAFT_PREFIX + workspaceId
        val recipientKey = "recipient_$workspaceId"
        if (prefs.getString(draftKey, null) == text.take(32_000)) handoffs[draftKey] = messageId
        if (recipient != null && prefs.getString(recipientKey, null) == recipient) handoffs[recipientKey] = messageId
    }

    fun finishHandoff(workspaceId: String, messageId: String) {
        val editor = prefs.edit()
        for (key in listOf(DRAFT_PREFIX + workspaceId, "recipient_$workspaceId")) {
            if (handoffs.remove(key, messageId)) editor.remove(key)
        }
        editor.apply()
    }

    fun recipient(workspaceId: String): String? =
        if ("recipient_$workspaceId" in handoffs) null else prefs.getString("recipient_$workspaceId", null)

    fun saveRecipient(workspaceId: String, id: String?) {
        handoffs.remove("recipient_$workspaceId")
        prefs.edit().putString("recipient_$workspaceId", id).apply()
    }

    fun draft(workspaceId: String): String =
        if (DRAFT_PREFIX + workspaceId in handoffs) "" else prefs.getString(DRAFT_PREFIX + workspaceId, "").orEmpty()

    fun saveDraft(workspaceId: String, text: String) {
        handoffs.remove(DRAFT_PREFIX + workspaceId)
        prefs.edit().apply {
            if (text.isEmpty()) remove(DRAFT_PREFIX + workspaceId)
            else putString(DRAFT_PREFIX + workspaceId, text.take(32_000))
        }.apply()
    }

    companion object {
        const val PREFS_NAME = "arteam_appearance"
        private const val KEY_TONE = "bloom_tone"
        private const val KEY_THEME_MODE = "theme_mode"
        private const val KEY_DYNAMIC_COLOR = "dynamic_color"
        private const val KEY_READING_SIZE = "reading_size_sp"
        private const val KEY_COMPACT_MODE = "compact_mode"
        private const val KEY_AUTO_SCROLL = "auto_scroll"
        private const val KEY_AUTO_TAKEOVER_REMOTE = "auto_takeover_remote"
        private const val KEY_ACTIVE_WS = "active_ws_id"
        private const val DRAFT_PREFIX = "draft_"

        fun create(context: Context): AppearanceStore =
            AppearanceStore(context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE))
    }
}
