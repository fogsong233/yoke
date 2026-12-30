package fogsong.yoke.data.model

import org.json.JSONArray
import org.json.JSONObject

internal enum class HarnessMode(val wire: String) {
    AUTO("auto"), SYSTEM("system"), MANAGED("managed"), CUSTOM("custom");
}

internal enum class HarnessSource(val wire: String) {
    CONFIGURED("configured"), SYSTEM("system"), MANAGED("managed"), ENVIRONMENT("environment"), PACKAGE("package");
}

internal enum class HarnessIssue(val wire: String) {
    DISABLED("disabled"), MISSING_EXECUTABLE("missing_executable"), MISSING_SDK("missing_sdk"),
    MISSING_MANAGED("missing_managed"), UNSUPPORTED_MANAGED("unsupported_managed"),
    INVALID_INSTALLATION("invalid_installation"), PROBE_FAILED("probe_failed");
}

internal enum class HarnessInstall(val wire: String) {
    IDLE("idle"), INSTALLING("installing"), FAILED("failed");
}

internal data class HarnessEntry(
    val id: String,
    val mode: HarnessMode,
    val available: Boolean,
    val source: HarnessSource?,
    val issue: HarnessIssue?,
    val executable: String?,
    val version: String?,
    val canInstall: Boolean,
    val install: HarnessInstall,
    val config: HarnessConfiguration,
    val envKeys: List<String>,
) {
    companion object {
        fun parse(obj: JSONObject?): HarnessEntry? {
            val status = obj?.optJSONObject("status") ?: return null
            val id = status.optStringOrNull("id") ?: return null
            val mode = HarnessMode.entries.find { it.wire == status.optString("mode") } ?: return null
            val config = obj.optJSONObject("config") ?: JSONObject()
            val proxy = when (config.opt("proxy")) {
                false -> HarnessProxy.DIRECT
                true, is String -> HarnessProxy.URL
                else -> HarnessProxy.INHERIT
            }
            val keys = obj.optJSONArray("envKeys") ?: JSONArray()
            return HarnessEntry(
                id, mode, status.optBoolean("available"), HarnessSource.entries.find { it.wire == status.optString("source") },
                HarnessIssue.entries.find { it.wire == status.optString("code") },
                status.optStringOrNull("executable"), status.optStringOrNull("version"), status.optBoolean("canInstall"),
                HarnessInstall.entries.find { it.wire == status.optString("installState") } ?: HarnessInstall.IDLE,
                HarnessConfiguration(
                    acp = config.optString("driver") == "acp",
                    label = config.optStringOrNull("label").orEmpty(),
                    enabled = config.optBoolean("enabled", true),
                    autoUpdate = config.optBoolean("auto_update"),
                    executable = config.optStringOrNull("executable").orEmpty(),
                    args = config.optJSONArray("args")?.toString() ?: "[]",
                    models = config.optJSONArray("models")?.toString() ?: "[]",
                    proxy = proxy,
                    proxyUrl = (config.opt("proxy") as? String).orEmpty(),
                    configured = config.keys().hasNext() || keys.length() > 0,
                ),
                (0 until keys.length()).mapNotNull { keys.opt(it) as? String },
            )
        }
    }
}

internal enum class HarnessProxy { INHERIT, DIRECT, URL }

internal data class HarnessConfiguration(
    val acp: Boolean = false,
    val label: String = "",
    val enabled: Boolean = true,
    val autoUpdate: Boolean = false,
    val executable: String = "",
    val args: String = "[]",
    val models: String = "[]",
    val proxy: HarnessProxy = HarnessProxy.INHERIT,
    val proxyUrl: String = "",
    val configured: Boolean = false,
)

internal data class HarnessSettings(val editable: Boolean, val entries: List<HarnessEntry>) {
    companion object {
        fun parse(obj: JSONObject) = HarnessSettings(
            obj.optBoolean("editable"), obj.optJSONArray("entries")?.toObjects(HarnessEntry::parse).orEmpty(),
        )
    }
}

internal sealed interface HarnessEdit {
    val id: String

    data class Save(override val id: String, val mode: HarnessMode, val config: HarnessConfiguration, val environment: String) : HarnessEdit
    data class Remove(override val id: String) : HarnessEdit
    data class Install(override val id: String) : HarnessEdit

    fun payload(version: String): JSONObject {
        val edit = JSONObject().put("id", id).put("version", version)
        when (this) {
            is Save -> {
                val values = JSONObject().put("enabled", config.enabled).put("mode", mode.wire).put("auto_update", config.autoUpdate)
                if (config.label.isNotBlank()) values.put("label", config.label.trim())
                if (id != "cursor") {
                    if (mode != HarnessMode.MANAGED && config.executable.isNotBlank()) values.put("executable", config.executable.trim())
                    values.put("args", JSONArray(config.args.ifBlank { "[]" }))
                }
                if (config.acp) values.put("driver", "acp").put("models", JSONArray(config.models.ifBlank { "[]" }))
                when (config.proxy) {
                    HarnessProxy.DIRECT -> values.put("proxy", false)
                    HarnessProxy.URL -> if (config.proxyUrl.isNotBlank()) values.put("proxy", config.proxyUrl.trim())
                    HarnessProxy.INHERIT -> edit.put("clearProxy", true)
                }
                if (environment.isNotBlank()) edit.put("env", JSONObject(environment))
                edit.put("action", "save").put("config", values)
            }
            is Remove -> edit.put("action", "remove")
            is Install -> edit.put("action", "install")
        }
        return JSONObject().put("harness", edit)
    }
}
