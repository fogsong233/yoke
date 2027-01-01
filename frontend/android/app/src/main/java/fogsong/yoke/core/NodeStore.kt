package fogsong.yoke.core

import fogsong.yoke.control.AiControlScope
import fogsong.yoke.runtime.CodexSelection

import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import java.util.UUID
import org.json.JSONObject

internal data class NodeMessage(
    val seq: Long,
    val msgId: String,
    val workspaceId: String,
    val role: String,
    val text: String,
    val timestamp: Long,
) {
    fun wire() = json(
        "seq" to seq, "msgId" to msgId, "workspaceId" to workspaceId,
        "role" to role, "text" to text, "timestamp" to timestamp,
    )
}

internal class NodeStore(context: Context, name: String = "node.db") :
    SQLiteOpenHelper(context, name, null, 1) {

    init {
        setWriteAheadLoggingEnabled(true)
    }

    override fun onConfigure(db: SQLiteDatabase) {
        db.setForeignKeyConstraintsEnabled(true)
    }

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE settings (name TEXT PRIMARY KEY, value TEXT NOT NULL)")
        db.execSQL("CREATE TABLE threads (workspace_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL UNIQUE)")
        db.execSQL(
            """CREATE TABLE messages (
                seq INTEGER PRIMARY KEY AUTOINCREMENT, msg_id TEXT NOT NULL UNIQUE,
                workspace_id TEXT NOT NULL, role TEXT NOT NULL, dedupe_key TEXT NOT NULL,
                body TEXT NOT NULL, timestamp INTEGER NOT NULL,
                UNIQUE(workspace_id, role, dedupe_key)
            )""",
        )
        db.execSQL("CREATE INDEX workspace_history ON messages(workspace_id, seq)")
        db.execSQL("CREATE TABLE outbox (seq INTEGER PRIMARY KEY REFERENCES messages(seq))")
        db.execSQL("CREATE TABLE running (seq INTEGER PRIMARY KEY REFERENCES messages(seq))")
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        error("Unsupported Node database upgrade $oldVersion → $newVersion")
    }

    fun hostId(): String = setting(readableDatabase, "host_id") ?: transaction { db ->
        setting(db, "host_id") ?: "android-${UUID.randomUUID()}".also { setSetting(db, "host_id", it) }
    }

    fun centerConfig(): CenterConfig? = setting(readableDatabase, "center")?.let {
        CenterConfig.parse(JSONObject(it))
    }

    fun setCenterConfig(config: CenterConfig) {
        transaction { setSetting(it, "center", config.wire().toString()) }
    }

    fun codexSelection(): CodexSelection = codexSelection(readableDatabase)

    private fun codexSelection(db: SQLiteDatabase) = CodexSelection.parse(
        setting(db, "codex_selection")?.let(::JSONObject),
    )

    fun setCodexSelection(selection: CodexSelection) {
        transaction { setSetting(it, "codex_selection", selection.wire().toString()) }
    }

    fun trustCenterControl(): Boolean = setting(writableDatabase, "trust_center_control") == "true"

    fun setTrustCenterControl(enabled: Boolean) {
        transaction { setSetting(it, "trust_center_control", enabled.toString()) }
    }

    fun aiControlScope(): AiControlScope =
        AiControlScope.parse(setting(readableDatabase, "ai_control_scope")) ?: AiControlScope.THIS_TURN

    fun setAiControlScope(scope: AiControlScope) {
        transaction { setSetting(it, "ai_control_scope", scope.name) }
    }

    fun shareSystemAudio(): Boolean = setting(writableDatabase, "share_system_audio") == "true"

    fun setShareSystemAudio(enabled: Boolean) {
        transaction { setSetting(it, "share_system_audio", enabled.toString()) }
    }

    fun allowAgentControlSelf(): Boolean = setting(readableDatabase, "allow_agent_control_self") == "true"

    fun setAllowAgentControlSelf(enabled: Boolean) {
        transaction { setSetting(it, "allow_agent_control_self", enabled.toString()) }
    }

    fun shizukuKeepAlive(): Boolean = setting(readableDatabase, "shizuku_keep_alive") == "true"

    fun setShizukuKeepAlive(enabled: Boolean) {
        transaction { setSetting(it, "shizuku_keep_alive", enabled.toString()) }
    }

    // Check the Center snapshot version and commit the patch under one writer lock.
    fun updateCodexSelection(change: (CodexSelection) -> CodexSelection): CodexSelection = transaction { db ->
        change(codexSelection(db)).also { setSetting(db, "codex_selection", it.wire().toString()) }
    }

    fun threadId(workspaceId: String): String? = threadId(readableDatabase, workspaceId)

    private fun threadId(db: SQLiteDatabase, workspaceId: String): String? = db.rawQuery(
        "SELECT thread_id FROM threads WHERE workspace_id = ?", arrayOf(workspaceId),
    ).use { if (it.moveToFirst()) it.getString(0) else null }

    fun setThreadId(workspaceId: String, threadId: String) {
        transaction { db ->
            val previous = threadId(db, workspaceId)
            if (previous == threadId) return@transaction
            val values = ContentValues().apply { put("thread_id", threadId) }
            if (previous == null) {
                values.put("workspace_id", workspaceId)
                db.insertOrThrow("threads", null, values)
            } else {
                db.update("threads", values, "workspace_id = ?", arrayOf(workspaceId))
            }
        }
    }

    fun existingPrompt(workspaceId: String, requestId: String, text: String): NodeMessage? =
        byKey(readableDatabase, workspaceId, "user", requestId)?.also {
            require(it.text == text) { "Request ID already belongs to another prompt" }
        }

    fun beginTurn(workspaceId: String, requestId: String, text: String): Pair<NodeMessage, Boolean> =
        transaction { db ->
            require(text.isNotBlank() && text.length <= TEXT_LIMIT) { "Invalid prompt" }
            val old = byKey(db, workspaceId, "user", requestId)
            if (old != null) {
                require(old.text == text) { "Request ID already belongs to another prompt" }
                old to false
            } else {
                val message = insert(db, workspaceId, "user", requestId, text)
                db.execSQL("INSERT INTO running(seq) VALUES (?)", arrayOf(message.seq))
                message to true
            }
        }

    fun interjection(workspaceId: String, key: String, text: String): NodeMessage =
        transaction { db -> insert(db, workspaceId, "user", key, text) }

    fun assistant(workspaceId: String, itemId: String, text: String): List<NodeMessage> =
        transaction { db ->
            val result = mutableListOf<NodeMessage>()
            var lo = 0
            while (lo < text.length) {
                var hi = minOf(lo + TEXT_LIMIT, text.length)
                if (hi < text.length && Character.isHighSurrogate(text[hi - 1])) hi--
                val key = "$itemId:$lo"
                val chunk = text.substring(lo, hi)
                result.add(byKey(db, workspaceId, "assistant", key)
                    ?: insert(db, workspaceId, "assistant", key, chunk))
                lo = hi
            }
            result
        }

    fun finishTurn(prompt: NodeMessage, error: String? = null): NodeMessage? = transaction { db ->
        finish(db, prompt, error)
    }

    fun reportMissingRollout(prompt: NodeMessage): NodeMessage = transaction { db ->
        val key = "missing-rollout:${prompt.msgId}"
        byKey(db, prompt.workspaceId, "system", key)
            ?: insert(db, prompt.workspaceId, "system", key,
                "Codex could not find its previous rollout. A new thread will start; local messages are still available.")
    }

    fun recoverInterrupted(): List<NodeMessage> = transaction { db ->
        val pending = query(db, "JOIN running USING(seq) ORDER BY seq", emptyArray())
        pending.mapNotNull { finish(db, it, "Node stopped before the turn finished.") }
    }

    fun history(workspaceId: String, after: Long): List<NodeMessage> = query(
        readableDatabase, "WHERE workspace_id = ? AND seq > ? ORDER BY seq LIMIT $PAGE_SIZE",
        arrayOf(workspaceId, after.toString()),
    )

    fun pendingSync(after: Long = 0): List<NodeMessage> = query(
        readableDatabase, "JOIN outbox USING(seq) WHERE seq > ? ORDER BY seq LIMIT $PAGE_SIZE",
        arrayOf(after.toString()),
    )

    fun acknowledge(seq: Long, msgId: String): Boolean = writableDatabase.delete(
        "outbox", "seq = ? AND seq IN (SELECT seq FROM messages WHERE msg_id = ?)",
        arrayOf(seq.toString(), msgId),
    ) == 1

    private fun byKey(db: SQLiteDatabase, workspaceId: String, role: String, key: String) =
        query(db, "WHERE workspace_id = ? AND role = ? AND dedupe_key = ?", arrayOf(workspaceId, role, key))
            .singleOrNull()

    private fun query(db: SQLiteDatabase, filter: String, params: Array<String>): List<NodeMessage> =
        db.rawQuery("SELECT seq, msg_id, workspace_id, role, body, timestamp FROM messages $filter", params)
            .use { cursor -> buildList { while (cursor.moveToNext()) add(cursor.message()) } }

    private fun Cursor.message() =
        NodeMessage(getLong(0), getString(1), getString(2), getString(3), getString(4), getLong(5))

    private fun insert(db: SQLiteDatabase, workspaceId: String, role: String, key: String, text: String): NodeMessage {
        val id = UUID.randomUUID().toString()
        val now = System.currentTimeMillis()
        val seq = db.insertOrThrow("messages", null, ContentValues().apply {
            put("msg_id", id)
            put("workspace_id", workspaceId)
            put("role", role)
            put("dedupe_key", key)
            put("body", text)
            put("timestamp", now)
        })
        db.execSQL("INSERT INTO outbox(seq) VALUES (?)", arrayOf(seq))
        return NodeMessage(seq, id, workspaceId, role, text, now)
    }

    private fun finish(db: SQLiteDatabase, prompt: NodeMessage, error: String?): NodeMessage? {
        if (db.delete("running", "seq = ?", arrayOf(prompt.seq.toString())) == 0) return null
        return error?.let { insert(db, prompt.workspaceId, "system", prompt.msgId, it.take(TEXT_LIMIT)) }
    }

    private fun setting(db: SQLiteDatabase, key: String): String? =
        db.rawQuery("SELECT value FROM settings WHERE name = ?", arrayOf(key))
            .use { if (it.moveToFirst()) it.getString(0) else null }

    private fun setSetting(db: SQLiteDatabase, key: String, value: String) {
        if (setting(db, key) == value) return
        val changed = db.insertWithOnConflict("settings", null, ContentValues().apply {
            put("name", key)
            put("value", value)
        }, SQLiteDatabase.CONFLICT_REPLACE)
        check(changed != -1L)
    }

    private fun <T> transaction(block: (SQLiteDatabase) -> T): T {
        val db = writableDatabase
        db.beginTransactionNonExclusive()
        try {
            return block(db).also { db.setTransactionSuccessful() }
        } finally {
            db.endTransaction()
        }
    }

    companion object {
        const val TEXT_LIMIT = 8_192
        private const val PAGE_SIZE = 6
    }
}
