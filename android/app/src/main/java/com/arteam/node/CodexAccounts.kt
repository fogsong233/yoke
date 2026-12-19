package com.arteam.node

import android.os.Handler
import java.net.URI
import java.net.URLDecoder
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.concurrent.thread
import org.json.JSONArray
import org.json.JSONObject

internal data class CodexSelection(val model: String? = null, val effort: String? = null) {
    fun wire() = json("model" to model, "effort" to effort)

    companion object {
        fun parse(value: JSONObject?) = CodexSelection(value?.string("model"), value?.string("effort"))
    }
}

internal data class CodexAccount(val type: String, val email: String?, val plan: String?) {
    fun wire() = json("type" to type, "email" to email, "planType" to plan)

    companion object {
        fun parse(value: JSONObject?) = value?.string("type")?.let {
            CodexAccount(it, value.string("email")?.take(254), value.string("planType")?.take(64))
        }
    }
}

internal data class CodexModel(
    val name: String,
    val label: String,
    val default: Boolean,
    val efforts: List<String>,
    val defaultEffort: String?,
) {
    fun wire() = json(
        "model" to name, "displayName" to label, "isDefault" to default,
        "supportedReasoningEfforts" to jsonArray(efforts.map { json("reasoningEffort" to it) }),
        "defaultReasoningEffort" to defaultEffort,
    )

    companion object {
        fun parse(value: JSONObject): CodexModel? {
            val name = value.string("model")?.takeIf { it.isNotBlank() && it.length <= 128 } ?: return null
            if (value.optBoolean("hidden")) return null
            val efforts = value.optJSONArray("supportedReasoningEfforts").objects().mapNotNull {
                it.string("reasoningEffort")?.takeIf { effort -> effort.isNotBlank() && effort.length <= 64 }
            }.distinct()
            return CodexModel(name, value.string("displayName")?.take(128) ?: name, value.optBoolean("isDefault"),
                efforts, value.string("defaultReasoningEffort")?.takeIf { it in efforts })
        }
    }
}

private fun JSONArray?.objects(): List<JSONObject> =
    if (this == null) emptyList() else (0 until length()).mapNotNull(::optJSONObject)

internal data class CodexCatalog(val account: CodexAccount?, val models: List<CodexModel>) {
    fun defaultModel(): CodexModel? = models.firstOrNull { it.default }

    fun selectedModel(selection: CodexSelection): CodexModel? =
        models.firstOrNull { it.name == selection.model } ?: defaultModel()

    fun resolve(selection: CodexSelection): CodexSelection {
        val model = selectedModel(selection) ?: return if (models.isEmpty()) selection else CodexSelection()
        return CodexSelection(model.name, selection.effort?.takeIf { it in model.efforts } ?: model.defaultEffort)
    }
}

internal fun readCodexCatalog(rpc: (String, JSONObject) -> JSONObject): CodexCatalog {
    val account = rpc("account/read", json("refreshToken" to false)).optJSONObject("account")
    val models = runCatching {
        val catalog = linkedMapOf<String, CodexModel>()
        val seen = mutableSetOf<String>()
        var cursor: String? = null
        do {
            val page = rpc("model/list", json("limit" to 50, "includeHidden" to false).apply {
                cursor?.let { put("cursor", it) }
            })
            page.optJSONArray("data").objects().mapNotNull(CodexModel::parse).forEach { catalog[it.name] = it }
            cursor = page.string("nextCursor")
        } while (cursor != null && seen.add(cursor) && seen.size < 8)
        catalog.values.toList()
    }.getOrDefault(emptyList())
    return CodexCatalog(CodexAccount.parse(account), models)
}

internal enum class LoginMode(val wire: String) {
    CHATGPT("chatgpt"), DEVICE("device"), API_KEY("apiKey"), LOGOUT("logout");

    companion object {
        fun parse(value: String?) = entries.firstOrNull { it.wire == value }

        fun fromWeb(value: String?) = when (value) {
            "chatgpt" -> CHATGPT
            "device", "device-auth" -> DEVICE
            else -> null
        }
    }
}

internal data class LoginPrompt(val id: String, val mode: LoginMode, val url: String? = null, val code: String? = null) {
    fun wire() = json("id" to id, "mode" to mode.wire, "url" to url, "code" to code)

    companion object {
        fun parse(json: JSONObject?): LoginPrompt? {
            val mode = LoginMode.parse(json?.string("mode")) ?: return null
            return LoginPrompt(json!!.requiredString("id"), mode, json.string("url"), json.string("code"))
        }
    }
}

internal class AccountLoginFlow(id: String, mode: LoginMode) {
    var prompt = LoginPrompt(id, mode)
        private set
    var loginId: String? = null
        private set

    fun oauth(reply: JSONObject) {
        check(prompt.mode == LoginMode.CHATGPT && reply.string("type") == "chatgpt")
        loginId = reply.requiredString("loginId", 128)
        val url = reply.requiredString("authUrl", 8_192)
        val address = URI(url)
        require(address.scheme == "https" && address.host == "auth.openai.com" &&
            address.port in setOf(-1, 443) && address.userInfo == null && address.path == "/oauth/authorize")
        val redirect = address.rawQuery.orEmpty().split('&').firstOrNull { it.startsWith("redirect_uri=") }
            ?.substringAfter('=')?.let { URLDecoder.decode(it, "UTF-8") }
        require(redirect == "http://127.0.0.1:1455/auth/callback" ||
            redirect == "http://localhost:1455/auth/callback")
        prompt = prompt.copy(url = url)
    }

    fun device(url: String, code: String) {
        check(prompt.mode == LoginMode.DEVICE && url == DeviceAuthOutput.VERIFICATION_URL)
        prompt = prompt.copy(url = url, code = code)
    }

    fun completion(notification: RpcFrame.Notification): Boolean? {
        if (prompt.mode != LoginMode.CHATGPT || loginId == null ||
            notification.method != "account/login/completed" || notification.params.string("loginId") != loginId
        ) return null
        return notification.params.opt("success") as? Boolean
    }
}

internal class DeviceAuthOutput {
    private var linkSeen = false
    private var code: String? = null
    private var emitted = false

    fun read(line: String): Pair<String, String>? {
        val text = line.replace(ANSI, "").trim()
        if (text == VERIFICATION_URL) linkSeen = true
        if (text.matches(CODE)) code = text
        val value = code ?: return null
        if (!linkSeen || emitted) return null
        emitted = true
        return VERIFICATION_URL to value
    }

    companion object {
        const val VERIFICATION_URL = "https://auth.openai.com/codex/device"
        private val ANSI = Regex("\u001b\\[[0-?]*[ -/]*[@-~]")
        private val CODE = Regex("[A-Z0-9]{4}-[A-Z0-9]{4,5}")
    }
}

internal data class CodexStatus(
    val checked: Boolean = false,
    val catalog: CodexCatalog = CodexCatalog(null, emptyList()),
    val login: LoginPrompt? = null,
    val error: String? = null,
) {
    fun wire(includeAccountDetails: Boolean) = json(
        "checked" to checked,
        "signedIn" to (catalog.account != null),
        "type" to catalog.account?.type,
        "plan" to catalog.account?.plan,
        "defaultModel" to catalog.defaultModel()?.name,
        "signingIn" to (login != null),
    ).apply {
        if (includeAccountDetails) {
            put("account", catalog.account?.wire() ?: JSONObject.NULL)
            put("models", jsonArray(catalog.models.map(CodexModel::wire)))
            put("login", login?.wire() ?: JSONObject.NULL)
            put("error", error ?: JSONObject.NULL)
        }
    }

    companion object {
        fun parse(value: JSONObject) = CodexStatus(
            value.optBoolean("checked"),
            CodexCatalog(CodexAccount.parse(value.optJSONObject("account")),
                value.optJSONArray("models").objects().mapNotNull(CodexModel::parse)),
            LoginPrompt.parse(value.optJSONObject("login")), value.string("error"),
        )
    }
}

internal class CodexAccounts(
    private val main: Handler,
    private val worker: ScheduledExecutorService,
    private val paths: RuntimePaths,
    private val stopTurnRuntime: () -> Unit,
    private val proxy: () -> LocalProxy,
    private val changed: (CodexStatus) -> Unit,
) : AutoCloseable {
    private class Operation(val flow: AccountLoginFlow) {
        var rpc: CodexRuntime? = null
        var device: Process? = null
        var proxy: LocalProxy? = null
        var timeout: ScheduledFuture<*>? = null
    }

    private val closed = AtomicBoolean()
    private var active: Operation? = null
    private var refreshing = false
    var status = CodexStatus()
        private set

    fun refresh(force: Boolean = false) {
        if (refreshing || status.login != null || (status.checked && !force)) return
        refreshing = true
        launch {
            val result = runCatching {
                stopTurnRuntime()
                readAccount()
            }
            main.post {
                refreshing = false
                if (!closed.get() && status.login == null) readResult(result)
            }
        }
    }

    fun start(id: String, mode: LoginMode, key: String?) {
        check(status.login == null) { "请先完成或取消当前登录" }
        val operation = Operation(AccountLoginFlow(id, mode))
        update(status.copy(login = operation.flow.prompt, error = null))
        launch {
            active = operation
            try {
                stopTurnRuntime()
                when (mode) {
                    LoginMode.DEVICE -> deviceLogin(operation)
                    LoginMode.CHATGPT -> oauthLogin(operation)
                    LoginMode.API_KEY, LoginMode.LOGOUT -> {
                        withRpc { rpc ->
                            if (mode == LoginMode.LOGOUT) rpc.request("account/logout", json())
                            else check(rpc.request("account/login/start",
                                json("type" to "apiKey", "apiKey" to requireNotNull(key))).string("type") == "apiKey")
                        }
                        finish(operation)
                    }
                }
                if (active === operation) operation.timeout = worker.schedule({
                    finish(operation, "登录已超时，请重新开始")
                }, 15, TimeUnit.MINUTES)
            } catch (_: Exception) {
                finish(operation, failure(mode))
            }
        }
    }

    private fun oauthLogin(operation: Operation) {
        val rpc = CodexRuntime(paths, proxy(), null, { event ->
            launch {
                operation.flow.completion(event)?.let { success ->
                    finish(operation, if (success) null else failure(LoginMode.CHATGPT))
                }
            }
        }, { launch { finish(operation, failure(LoginMode.CHATGPT)) } })
        operation.rpc = rpc
        rpc.initialize()
        operation.flow.oauth(rpc.request("account/login/start", json("type" to "chatgpt")))
        prompt(operation)
    }

    private fun deviceLogin(operation: Operation) {
        val proxy = proxy().also { operation.proxy = it }
        val process = paths.startDeviceLogin(proxy).also { operation.device = it }
        process.outputStream.close()
        thread(name = "codex-device-auth", isDaemon = true) {
            val output = DeviceAuthOutput()
            val success = runCatching {
                process.inputStream.buffered().use { stream ->
                    while (true) {
                        val raw = stream.line(8_192) ?: break
                        val (url, code) = output.read(raw.toByteArray(Charsets.ISO_8859_1).decodeUtf8()) ?: continue
                        launch {
                            if (active === operation) {
                                operation.flow.device(url, code)
                                prompt(operation)
                            }
                        }
                    }
                }
                process.waitFor() == 0
            }.getOrDefault(false)
            launch { finish(operation, if (success) null else failure(LoginMode.DEVICE)) }
        }
    }

    private fun prompt(operation: Operation) {
        val next = operation.flow.prompt
        main.post {
            if (!closed.get() && status.login?.id == next.id) update(status.copy(login = next))
        }
    }

    fun cancel() {
        val login = status.login ?: return
        launch {
            val operation = active?.takeIf { it.flow.prompt.id == login.id } ?: return@launch
            val id = operation.flow.loginId
            if (id != null) runCatching { operation.rpc?.request("account/login/cancel", json("loginId" to id), 3) }
            finish(operation, canceled = true)
        }
    }

    private fun finish(operation: Operation, error: String? = null, canceled: Boolean = false) {
        if (active !== operation) return
        active = null
        val stop = runCatching { stop(operation) }
        val result = runCatching {
            stop.getOrThrow()
            val data = readAccount()
            if (!canceled && error == null) {
                val verified = when (operation.flow.prompt.mode) {
                    LoginMode.CHATGPT, LoginMode.DEVICE -> data.account?.type == "chatgpt"
                    LoginMode.API_KEY -> data.account?.type == "apiKey"
                    LoginMode.LOGOUT -> data.account == null
                }
                check(verified)
            }
            data
        }
        val message = error ?: if (result.isFailure) failure(operation.flow.prompt.mode) else null
        main.post {
            if (!closed.get() && status.login?.id == operation.flow.prompt.id) {
                val data = result.getOrNull()
                update(status.copy(checked = status.checked || data != null, catalog = data ?: status.catalog,
                    login = null, error = message))
            }
        }
    }

    private fun readAccount(): CodexCatalog = withRpc { readCodexCatalog(it::request) }

    private fun <T> withRpc(action: (CodexRuntime) -> T): T {
        val rpc = CodexRuntime(paths, proxy(), null, {}, {})
        return try {
            rpc.initialize()
            action(rpc)
        } finally {
            rpc.close()
            rpc.awaitStop()
        }
    }

    private fun readResult(result: Result<CodexCatalog>) {
        val data = result.getOrNull()
        update(status.copy(checked = true, catalog = data ?: status.catalog,
            error = if (data == null) "无法读取 Codex 状态，请检查运行时和网络后重试" else null))
    }

    private fun failure(mode: LoginMode): String {
        if (!paths.binary.isFile || !paths.binary.canExecute()) return "本机缺少可执行的 Codex ARM64 运行时"
        return when (mode) {
            LoginMode.DEVICE -> "设备码登录未完成。请确认 ChatGPT 账号已开启设备码登录后重试。"
            LoginMode.CHATGPT -> "ChatGPT 浏览器登录未完成。请重试或使用设备码登录。"
            LoginMode.API_KEY -> "API Key 登录失败"
            LoginMode.LOGOUT -> "退出 Codex 登录失败"
        }
    }

    private fun update(next: CodexStatus) {
        status = next
        changed(next)
    }

    private fun stop(operation: Operation) {
        operation.timeout?.cancel(false)
        operation.rpc?.close()
        operation.proxy?.close()
        operation.device?.let {
            if (it.isAlive) it.destroyForcibly()
            check(it.waitFor(2, TimeUnit.SECONDS)) { "Device login is still stopping" }
        }
        operation.rpc?.awaitStop()
    }

    private fun launch(task: () -> Unit) {
        if (closed.get()) return
        try {
            worker.execute { if (!closed.get()) task() }
        } catch (_: RejectedExecutionException) {
            check(closed.get())
        }
    }

    override fun close() {
        if (!closed.compareAndSet(false, true)) return
        worker.execute {
            active?.let { runCatching { stop(it) } }
            active = null
        }
    }
}
