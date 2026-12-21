package com.arteam.node.runtime

import com.arteam.node.core.DiagnosticLog
import com.arteam.node.core.UiText
import com.arteam.node.core.decodeUtf8
import com.arteam.node.core.json
import com.arteam.node.core.jsonArray
import com.arteam.node.core.requiredString
import com.arteam.node.core.sanitizeDiagnostic
import com.arteam.node.core.string
import com.arteam.node.core.stripAnsi

import android.os.Handler
import java.io.ByteArrayOutputStream
import java.io.InputStream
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
    // The Center's long-context variant shares its provider model and reasoning levels.
    val baseModel: String? get() = model?.removeSuffix("[1m]")

    fun wire() = json("model" to model, "effort" to effort)

    // DeviceSettings uses optional strings. A JSON null makes RemoteHost reject registration.
    fun projects() = JSONObject().also { values ->
        model?.let { values.put("model", it) }
        effort?.let { values.put("effort", it) }
    }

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

private fun JSONArray?.strings(): List<String> =
    if (this == null) emptyList() else (0 until length()).mapNotNull { opt(it) as? String }

internal data class CodexCatalog(val account: CodexAccount?, val models: List<CodexModel>) {
    fun defaultModel(): CodexModel? = models.firstOrNull { it.default }

    fun selectedModel(selection: CodexSelection): CodexModel? =
        models.firstOrNull { it.name == selection.baseModel } ?: defaultModel()

    fun resolve(selection: CodexSelection): CodexSelection {
        val model = selectedModel(selection) ?: return if (models.isEmpty()) selection else CodexSelection()
        val name = if (selection.baseModel == model.name) selection.model else model.name
        return CodexSelection(name, selection.effort?.takeIf { it in model.efforts } ?: model.defaultEffort)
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

    fun completion(notification: RpcFrame.Notification): Pair<Boolean, String?>? {
        if (prompt.mode != LoginMode.CHATGPT || loginId == null ||
            notification.method != "account/login/completed" || notification.params.string("loginId") != loginId
        ) return null
        val success = notification.params.opt("success") as? Boolean ?: return null
        val detail = notification.params.string("error")
        return success to detail
    }
}

internal class DeviceAuthOutput {
    private var linkSeen = false
    private var code: String? = null
    private var emitted = false

    fun read(line: String): Pair<String, String>? {
        val text = stripAnsi(line).trim()
        if (text.isEmpty()) return null
        if (text.contains(VERIFICATION_URL)) linkSeen = true
        val withoutUrls = URL_PATTERN.replace(text, " ")
        val matchedCode = CODE.find(withoutUrls)?.groupValues?.get(1)
        if (matchedCode != null) code = matchedCode
        val value = code ?: return null
        if (!linkSeen || emitted) return null
        emitted = true
        return VERIFICATION_URL to value
    }

    companion object {
        const val VERIFICATION_URL = "https://auth.openai.com/codex/device"
        private val URL_PATTERN = Regex("""https?://\S+""", RegexOption.IGNORE_CASE)
        private val CODE = Regex("""(?<![A-Za-z0-9-])([A-Z0-9]{4,5}-[A-Z0-9]{4,5})(?![A-Za-z0-9-])""")
    }
}

internal data class CodexStatus(
    val checked: Boolean = false,
    val catalog: CodexCatalog = CodexCatalog(null, emptyList()),
    val login: LoginPrompt? = null,
    val error: String? = null,
    val diagnostics: List<String> = emptyList(),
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
            put("diagnostics", jsonArray(diagnostics))
        }
    }

    companion object {
        fun parse(value: JSONObject) = CodexStatus(
            value.optBoolean("checked"),
            CodexCatalog(CodexAccount.parse(value.optJSONObject("account")),
                value.optJSONArray("models").objects().mapNotNull(CodexModel::parse)),
            LoginPrompt.parse(value.optJSONObject("login")),
            value.string("error"),
            value.optJSONArray("diagnostics").strings(),
        )
    }
}

internal fun readDeviceAuthLines(stream: InputStream, limit: Int = 8_192, onLine: (String) -> Unit) {
    val buffer = ByteArrayOutputStream()
    fun flush() {
        if (buffer.size() == 0) return
        val bytes = buffer.toByteArray()
        buffer.reset()
        val text = runCatching { bytes.decodeUtf8() }.getOrElse { String(bytes, Charsets.UTF_8) }
        onLine(text)
    }
    while (true) {
        val byte = stream.read()
        if (byte == -1) {
            flush()
            return
        }
        if (byte == 10 || byte == 13) {
            flush()
        } else if (buffer.size() < limit) {
            buffer.write(byte)
        }
    }
}

internal class CodexAccounts(
    private val main: Handler,
    private val worker: ScheduledExecutorService,
    private val paths: RuntimePaths,
    private val stopTurnRuntime: () -> Unit,
    private val proxy: ((String) -> Unit) -> LocalProxy,
    private val changed: (CodexStatus) -> Unit,
) : AutoCloseable {
    private class Operation(val flow: AccountLoginFlow, val log: DiagnosticLog) {
        var rpc: CodexRuntime? = null
        var device: Process? = null
        var proxy: LocalProxy? = null
        var timeout: ScheduledFuture<*>? = null
    }

    private val closed = AtomicBoolean()
    private val lastDiagnostics = DiagnosticLog(40)
    private var active: Operation? = null
    private var refreshing = false
    var status = CodexStatus()
        private set

    fun refresh(force: Boolean = false) {
        if (refreshing || status.login != null || (status.checked && !force)) return
        refreshing = true
        launch {
            val log = DiagnosticLog(30)
            val result = runCatching {
                stopTurnRuntime()
                readAccount(log)
            }
            if (result.isFailure) {
                val err = result.exceptionOrNull()
                log.record("error", "${err?.javaClass?.simpleName}: ${err?.message ?: "unknown"}")
            }
            val diag = log.snapshot()
            main.post {
                refreshing = false
                if (!closed.get() && status.login == null) readResult(result, diag)
            }
        }
    }

    fun start(id: String, mode: LoginMode, key: String?) {
        check(status.login == null) { UiText.finish_or_cancel_the_current_sign_in }
        lastDiagnostics.clear()
        val operation = Operation(AccountLoginFlow(id, mode), lastDiagnostics)
        update(status.copy(login = operation.flow.prompt, error = null, diagnostics = emptyList()))
        launch {
            active = operation
            try {
                stopTurnRuntime()
                when (mode) {
                    LoginMode.DEVICE -> deviceLogin(operation)
                    LoginMode.CHATGPT -> oauthLogin(operation)
                    LoginMode.API_KEY, LoginMode.LOGOUT -> {
                        withRpc(operation.log) { rpc ->
                            if (mode == LoginMode.LOGOUT) rpc.request("account/logout", json())
                            else check(rpc.request("account/login/start",
                                json("type" to "apiKey", "apiKey" to requireNotNull(key))).string("type") == "apiKey")
                        }
                        finish(operation)
                    }
                }
                if (active === operation) operation.timeout = worker.schedule({
                    operation.log.record("login", "timeout after 15 minutes")
                    finish(operation, UiText.sign_in_timed_out_start_again)
                }, 15, TimeUnit.MINUTES)
            } catch (error: Exception) {
                val detail = sanitizeDiagnostic(error.message ?: error.javaClass.simpleName)
                operation.log.record("error", "${error.javaClass.simpleName}: $detail")
                finish(operation, failure(mode, detail, operation.log.snapshot()))
            }
        }
    }

    private fun oauthLogin(operation: Operation) {
        val localProxy = proxy { operation.log.record("proxy", it) }
        val rpc = CodexRuntime(paths, localProxy, null, { event ->
            launch {
                operation.flow.completion(event)?.let { (success, detail) ->
                    if (!success && !detail.isNullOrBlank()) {
                        operation.log.record("oauth", detail)
                    }
                    finish(operation, if (success) null else failure(LoginMode.CHATGPT, detail, operation.log.snapshot()))
                }
            }
        }, {
            launch {
                operation.log.record("codex", "app-server exited during OAuth login")
                finish(operation, failure(LoginMode.CHATGPT, UiText.codex_exited_early, operation.log.snapshot()))
            }
        }, { line ->
            operation.log.record("stderr", line)
        })
        operation.rpc = rpc
        rpc.initialize()
        operation.flow.oauth(rpc.request("account/login/start", json("type" to "chatgpt")))
        prompt(operation)
    }

    private fun deviceLogin(operation: Operation) {
        val localProxy = proxy { operation.log.record("proxy", it) }.also { operation.proxy = it }
        val process = paths.startDeviceLogin(localProxy).also { operation.device = it }
        process.outputStream.close()
        thread(name = "codex-device-auth", isDaemon = true) {
            val output = DeviceAuthOutput()
            var exitCode = -1
            var lastMeaningfulLine: String? = null
            val caught = runCatching {
                process.inputStream.buffered().use { stream ->
                    readDeviceAuthLines(stream, 8_192) { raw ->
                        val cleaned = sanitizeDiagnostic(raw)
                        if (cleaned.isNotEmpty()) {
                            operation.log.record("device", cleaned)
                            lastMeaningfulLine = cleaned
                        }
                        val (url, code) = output.read(raw) ?: return@readDeviceAuthLines
                        launch {
                            if (active === operation) {
                                operation.flow.device(url, code)
                                prompt(operation)
                            }
                        }
                    }
                }
                exitCode = process.waitFor()
                exitCode == 0
            }
            val success = caught.getOrDefault(false)
            if (!success) {
                caught.exceptionOrNull()?.let { err ->
                    operation.log.record("error", "${err.javaClass.simpleName}: ${err.message ?: "unknown"}")
                }
                operation.log.record("device", "codex login --device-auth exited with code $exitCode")
            }
            val detail = when {
                success -> null
                caught.isFailure -> sanitizeDiagnostic(caught.exceptionOrNull()?.message ?: UiText.error_reading_process_output)
                else -> lastMeaningfulLine ?: UiText.exit_code(exitCode)
            }
            launch {
                finish(operation, if (success) null else failure(LoginMode.DEVICE, detail, operation.log.snapshot()))
            }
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
            val data = readAccount(operation.log)
            if (!canceled && error == null) {
                val verified = when (operation.flow.prompt.mode) {
                    LoginMode.CHATGPT, LoginMode.DEVICE -> data.account?.type == "chatgpt"
                    LoginMode.API_KEY -> data.account?.type == "apiKey"
                    LoginMode.LOGOUT -> data.account == null
                }
                check(verified) { UiText.signed_in_but_account_status_did_not }
            }
            data
        }
        if (result.isFailure) {
            val err = result.exceptionOrNull()
            operation.log.record("verify", "${err?.javaClass?.simpleName}: ${err?.message ?: "unknown"}")
        }
        val diagnostics = operation.log.snapshot()
        val message = error ?: if (result.isFailure) {
            val detail = sanitizeDiagnostic(result.exceptionOrNull()?.message ?: "")
            failure(operation.flow.prompt.mode, detail, diagnostics)
        } else null
        main.post {
            if (!closed.get() && status.login?.id == operation.flow.prompt.id) {
                val data = result.getOrNull()
                update(status.copy(
                    checked = status.checked || data != null,
                    catalog = data ?: status.catalog,
                    login = null,
                    error = message,
                    diagnostics = if (message != null) diagnostics else emptyList(),
                ))
            }
        }
    }

    private fun readAccount(log: DiagnosticLog): CodexCatalog = withRpc(log) { readCodexCatalog(it::request) }

    private fun <T> withRpc(log: DiagnosticLog, action: (CodexRuntime) -> T): T {
        val localProxy = proxy { log.record("proxy", it) }
        val rpc = CodexRuntime(paths, localProxy, null, {}, {}, { line -> log.record("stderr", line) })
        return try {
            rpc.initialize()
            action(rpc)
        } finally {
            rpc.close()
            rpc.awaitStop()
        }
    }

    private fun readResult(result: Result<CodexCatalog>, diagnostics: List<String>) {
        val data = result.getOrNull()
        val error = if (data == null) {
            val cause = sanitizeDiagnostic(result.exceptionOrNull()?.message ?: "")
            val hint = summarizeCause(cause, diagnostics)
            if (hint.isNotEmpty()) UiText.could_not_read_codex_status(hint)
            else UiText.check_the_runtime_and_network_then_retry
        } else null
        update(status.copy(
            checked = true,
            catalog = data ?: status.catalog,
            error = error,
            diagnostics = if (error != null) diagnostics else emptyList(),
        ))
    }

    private fun failure(mode: LoginMode, detail: String?, diagnostics: List<String>): String {
        if (!paths.binary.isFile || !paths.binary.canExecute()) return UiText.the_executable_codex_arm64_runtime_is_missing
        val base = when (mode) {
            LoginMode.DEVICE -> UiText.device_code_sign_in_failed
            LoginMode.CHATGPT -> UiText.chatgpt_subscription_sign_in_failed
            LoginMode.API_KEY -> UiText.api_key_sign_in_failed
            LoginMode.LOGOUT -> UiText.could_not_sign_out_of_codex
        }
        val hint = summarizeCause(detail, diagnostics)
        return if (hint.isNotEmpty()) "$base：$hint" else UiText.expand_diagnostics_for_details(base)
    }

    private fun summarizeCause(detail: String?, diagnostics: List<String>): String {
        val proxyUnavailable = diagnostics.lastOrNull { "unavailable:" in it || "denied (" in it }
        if (proxyUnavailable != null) {
            return proxyUnavailable.substringAfter("] ").take(180)
        }
        val cleaned = detail?.let(::sanitizeDiagnostic)?.takeIf { it.isNotEmpty() }
        if (cleaned != null) return cleaned.take(180)
        val stderr = diagnostics.lastOrNull { "[stderr]" in it || "[device]" in it || "[error]" in it }
        return stderr?.substringAfter("] ")?.take(180).orEmpty()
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
