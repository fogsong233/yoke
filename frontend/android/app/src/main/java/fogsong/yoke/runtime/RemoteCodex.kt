package fogsong.yoke.runtime

import fogsong.yoke.control.AiToolAccess
import fogsong.yoke.control.ComputerUse
import fogsong.yoke.control.LocalMcpServer
import fogsong.yoke.control.ToolScope
import fogsong.yoke.core.DocumentScope
import fogsong.yoke.core.ScopedDocuments
import fogsong.yoke.core.json
import fogsong.yoke.core.requiredString
import fogsong.yoke.core.string

import java.io.File
import java.nio.file.Files
import java.nio.file.attribute.PosixFilePermissions
import java.util.Base64
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit
import org.json.JSONArray
import org.json.JSONObject

internal typealias ToolCall = (String, JSONObject, () -> Boolean) -> CompletableFuture<String>

// Keep in sync with wire/src/protocol/task-tools.ts.
private val taskTools = setOf(
    "find_files", "use_surface", "start_task", "list_tasks", "list_devices", "message_session", "stop_session", "archive_session",
    "report_progress", "finish_task", "current_task", "list_objectives", "read_objective", "write_objective",
    "add_items", "update_item", "delete_objective", "list_issues", "read_issue", "write_issues",
    "write_issue_group", "close_issues", "project_notes",
)

internal class PanelGrant(
    private val id: String,
    tools: JSONObject,
    task: Boolean,
    private val valid: () -> Boolean,
    private val call: ToolCall,
) {
    private val names = mutableSetOf<String>()
    private val grants = mutableMapOf<String, String>()
    val schema = JSONArray()
    val instructions = tools.string("instructions").orEmpty()

    init {
        val entries = tools.getJSONArray("tools")
        for (index in 0 until entries.length()) {
            val tool = entries.getJSONObject(index)
            val name = tool.requiredString("name")
            if (task && name !in taskTools) continue
            require(names.add(name))
            if (name == "use_surface") grants[name] = tool.requiredString("grantId")
            val inputSchema = JSONObject(tool.getJSONObject("schema").toString()).apply { remove("\$schema") }
            schema.put(json("name" to name, "description" to tool.string("description").orEmpty(), "inputSchema" to inputSchema))
        }
    }

    fun invoke(name: String, args: JSONObject): String {
        check(name in names && valid()) { "Panel permission expired" }
        val request = json("id" to id, "name" to name, "args" to args)
        grants[name]?.let { request.put("grantId", it) }
        val future = call(if (name in grants) "surface_tool" else "tool", request, valid)
        return try {
            val text = future.get(61, TimeUnit.SECONDS)
            check(valid()) { "Panel permission expired" }
            text
        } finally {
            future.cancel(false)
        }
    }
}

internal class TurnUploads(private val parent: File) {
    val files = java.util.concurrent.ConcurrentHashMap<String, File>()

    @Synchronized fun prompt(text: String, data: JSONObject?): String {
        if (data == null || data.length() == 0) return text
        require(files.size + data.length() <= 32) { "Too many attachments" }
        check(parent.isDirectory || parent.mkdirs())
        val dir = Files.createTempDirectory(parent.toPath(), "turn-").toFile()
        var prompt = text
        try {
            for (source in data.keys()) {
                val name = source.substringAfterLast('/').substringAfterLast('\\')
                require(Regex("""\d+-[a-z0-9]+\.[\w-]+""").matches(name) && name.length <= 180 &&
                    source.length <= 4096 && source.none(Char::isISOControl)) { "Invalid upload" }
                val file = File(dir, name)
                val bytes = Base64.getDecoder().decode(requireNotNull(data.string(source)))
                require(bytes.size <= 10 * 1024 * 1024)
                if (File.separatorChar == '/') {
                    Files.createFile(file.toPath(), PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rw-------")))
                } else check(file.createNewFile())
                files[file.absolutePath] = file
                file.writeBytes(bytes)
                prompt = prompt.replace(source, file.absolutePath)
            }
            return prompt
        } finally {
            dir.delete() // Only an empty directory can be removed here.
        }
    }

    @Synchronized fun clear() {
        for (file in files.values) {
            file.delete()
            file.parentFile?.delete()
        }
        files.clear()
    }
}

internal data class RemoteLaunch(
    val directory: File,
    val taskHome: File?,
    val scope: ToolScope,
    val panel: PanelGrant?,
    val uploads: TurnUploads,
    val notify: (RpcFrame.Notification) -> Unit,
    val exited: () -> Unit,
)

internal fun verifyPrivateConfig(config: JSONObject, panel: McpEndpoint?, android: McpEndpoint? = null) {
    val servers = config.optJSONObject("mcp_servers") ?: json()
    val expected = mapOf("panel" to panel, "android" to android).filterValues { it != null }
    check(config.string("cli_auth_credentials_store") == "ephemeral" &&
        config.string("model_provider") in listOf(null, "openai") &&
        servers.length() == expected.size && expected.all { (name, endpoint) ->
            val actual = servers.optJSONObject(name)
            val token = if (name == "panel") "ARTEAM_PANEL_TOKEN" else "ARTEAM_MCP_TOKEN"
            actual != null && actual.string("url") == endpoint?.url &&
                actual.string("bearer_token_env_var") == token && actual.optBoolean("required")
        }) { "Unexpected temporary conversation configuration" }
}

// Only a short-lived login client opens the device's Codex home. It never starts a thread.
private class TaskLogin(
    private val paths: RuntimePaths, private val proxy: () -> LocalProxy, private val scope: ToolScope,
) {
    @Volatile private var login: CodexRuntime? = null
    @Volatile private var initialAccount: String? = null

    fun close() { login?.close() }

    @Synchronized fun read(refresh: Boolean = false, previous: String? = null): JSONObject {
        check(scope.active())
        try {
            CodexRuntime(paths, proxy(), null, {}, {}).use { reader ->
                login = reader
                check(scope.active())
                reader.initialize()
                val status = reader.request("getAuthStatus", json("includeToken" to true, "refreshToken" to refresh), 15)
                val token = checkNotNull(status.string("authToken")) { "Sign in to Codex on Android" }
                if (!refresh && status.string("authMethod") == "apikey") return json("type" to "apiKey", "apiKey" to token)
                check(status.string("authMethod") in listOf("chatgpt", "chatgptAuthTokens")) { "Sign in to Codex on Android" }
                val account = reader.request("account/read", json("refreshToken" to false), 15)
                val id = account.getJSONObject("workspaceRouting").requiredString("chatgptAccountId")
                check(scope.active())
                if (refresh) check(initialAccount == id && (previous == null || previous == id)) else initialAccount = id
                return json("accessToken" to token, "chatgptAccountId" to id,
                    "chatgptPlanType" to account.optJSONObject("account")?.string("planType")).apply {
                    if (!refresh) put("type", "chatgptAuthTokens")
                }
            }
        } finally {
            login = null
        }
    }
}

internal class RemoteCodex(
    private val paths: RuntimePaths,
    private val proxy: () -> LocalProxy,
    private val driver: ComputerUse,
    private val documents: ScopedDocuments,
    private val projectDocuments: (File) -> ScopedDocuments,
    private val aiControl: AiToolAccess,
) {
    fun open(launch: RemoteLaunch): RemoteRuntime {
        val task = launch.taskHome
        val runtimePaths = if (task == null) paths else paths.copy(home = task, codexHome = task, temp = File(task, "tmp"))
        val endpoint = proxy()
        var android: LocalMcpServer? = null
        var panel: LocalMcpServer? = null
        try {
            val files = if (task != null && File(task, "workspace") == launch.directory) {
                ScopedDocuments(DocumentScope(launch.directory) { launch.scope.active() })
            } else projectDocuments(launch.directory)
            android = LocalMcpServer(driver, files, launch.scope,
                uploads = launch.uploads.files, control = aiControl,
                shell = AndroidShell(launch.directory, runtimePaths, endpoint))
            if (launch.panel != null) panel = LocalMcpServer(driver, documents, launch.scope, panel = launch.panel)
            val login = if (task != null) TaskLogin(paths, proxy, launch.scope) else null
            val server = CodexRuntime(runtimePaths, endpoint, android, launch.notify, launch.exited,
                panel = panel, ephemeralLogin = task != null, remote = true,
                refreshLogin = login?.let { client -> { previous -> client.read(refresh = true, previous) } })
            if (login == null) return server
            return object : RemoteRuntime by server {
                override fun initialize() {
                    server.initialize()
                    val config = server.request("config/read", json("cwd" to launch.directory.absolutePath)).getJSONObject("config")
                    verifyPrivateConfig(config, panel?.endpoint, android.endpoint)
                    val credentials = login.read()
                    check(launch.scope.active())
                    check(server.request("account/login/start", credentials).string("type") == credentials.string("type"))
                }

                override fun close() {
                    login.close()
                    server.close()
                }
            }
        } catch (e: Exception) {
            android?.close()
            panel?.close()
            endpoint.close()
            throw e
        }
    }
}
