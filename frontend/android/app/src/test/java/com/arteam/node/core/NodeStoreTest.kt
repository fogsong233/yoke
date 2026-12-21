package com.arteam.node.core

import com.arteam.node.control.AiControlScope
import com.arteam.node.runtime.AndroidWorkspaces
import com.arteam.node.runtime.CodexSelection

import android.app.Application
import java.io.File
import java.util.concurrent.Callable
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], manifest = Config.NONE)
class NodeStoreTest {
    private val app: Application get() = RuntimeEnvironment.getApplication()

    @Test fun aiScopeDefaultsToTheCurrentTurnAndPersistsExplicitChoices() {
        val name = "ai-control.db"
        NodeStore(app, name).use { store ->
            assertEquals(AiControlScope.THIS_TURN, store.aiControlScope())
        }
        for (scope in AiControlScope.entries.reversed()) {
            NodeStore(app, name).use { it.setAiControlScope(scope) }
            NodeStore(app, name).use { assertEquals(scope, it.aiControlScope()) }
        }
    }

    @Test fun messageThreadAndOutboxRecoverWithoutResubmittingInterruptedTurn() {
        val name = "recover.db"
        val original = NodeStore(app, name)
        val host: String
        val prompt: NodeMessage
        val assistant: NodeMessage
        original.use {
            host = it.hostId()
            val (message, created) = it.beginTurn("alpha", "prompt-id", "hello")
            assertTrue(created)
            prompt = message
            assertEquals(message to false, it.beginTurn("alpha", "prompt-id", "hello"))
            assertThrows(IllegalArgumentException::class.java) { it.beginTurn("alpha", "prompt-id", "changed") }
            it.setThreadId("alpha", "codex-thread")
            assistant = it.assistant("alpha", "codex-item", "world").single()
            assertEquals(assistant, it.assistant("alpha", "codex-item", "world").single())
            assertTrue(assistant.seq > prompt.seq)
            assertFalse(it.acknowledge(prompt.seq, assistant.msgId))
            assertTrue(it.acknowledge(prompt.seq, prompt.msgId))
        }
        NodeStore(app, name).use {
            assertEquals(host, it.hostId())
            assertEquals("codex-thread", it.threadId("alpha"))
            val interrupted = it.recoverInterrupted().single()
            assertEquals("system", interrupted.role)
            assertTrue(interrupted.seq > assistant.seq)
            assertEquals(emptyList<NodeMessage>(), it.recoverInterrupted())
            assertEquals(listOf(prompt, assistant, interrupted), it.history("alpha", 0L))
            assertEquals(listOf(assistant, interrupted), it.pendingSync())
            assertEquals(listOf(interrupted), it.pendingSync(assistant.seq))
            assertEquals(prompt to false, it.beginTurn("alpha", "prompt-id", "hello"))
            assertFalse(it.acknowledge(prompt.seq, prompt.msgId))
        }
    }

    @Test fun concurrentDuplicatesConvergeAndSequenceIsGlobalAcrossWorkspaces() {
        NodeStore(app, "sequence.db").use { store ->
            val executor = Executors.newFixedThreadPool(4)
            try {
                val jobs = List(8) { Callable { store.beginTurn("a", "same-key", "one") } }
                val results = executor.invokeAll(jobs).map { it.get(5, TimeUnit.SECONDS) }
                assertEquals(1, results.count { it.second })
                val one = results.first().first
                assertTrue(results.all { it.first == one })
                assertEquals(one, store.existingPrompt("a", "same-key", "one"))
                assertNull(store.finishTurn(one))
                val other = store.beginTurn("b", "same-key", "two").first
                assertNotEquals(one.msgId, other.msgId)
                assertTrue(other.seq > one.seq)
                assertEquals(listOf(other), store.history("b", 0L))
                assertEquals(listOf(one, other), store.pendingSync())
            } finally {
                executor.shutdownNow()
            }
        }
    }

    @Test fun aConflictingThreadIdDoesNotRemoveAnotherWorkspaceMapping() {
        NodeStore(app, "threads.db").use { store ->
            store.setThreadId("a", "first")
            store.setThreadId("b", "second")
            assertThrows(android.database.sqlite.SQLiteConstraintException::class.java) { store.setThreadId("b", "first") }
            assertEquals("first", store.threadId("a"))
            assertEquals("second", store.threadId("b"))
        }
    }

    @Test fun aDeviceWithoutSharedStorageCanResolveProjectsAndStartPrivateTasks() {
        NodeStore(app, "private-project.db").use { store ->
            assertFalse(hasAllFilesAccess(app))
            val node = AndroidWorkspaces(app, store)
            val path = node.call("resolve", json("cwd" to "~/Demo", "createIfMissing" to true)) as JSONObject
            assertEquals(File(app.filesDir, "workspaces/Demo").canonicalFile, File(path.getString("cwd")))
            assertEquals(File(node.privateTaskDir("a"), "workspace"), node.taskCwd("a"))
        }
    }

    @Test fun projectSettingsPatchPersistsAndDetectsAnInterveningNativeEdit() {
        val name = "project-settings.db"
        NodeStore(app, name).use { store ->
            val node = AndroidWorkspaces(app, store)
            val initial = node.call("settings", json()) as JSONObject
            fun patch(version: String) = node.call("settings", json("body" to json(
                "version" to version,
                "changes" to jsonArray(listOf(json(
                    "section" to "projects", "values" to json("model" to "gpt-6.3-astra", "effort" to "high"),
                ))),
            )))
            store.setCodexSelection(CodexSelection("gpt-6.2-sol", "medium"))
            assertThrows(IllegalArgumentException::class.java) { patch(initial.getString("version")) }
            assertEquals("gpt-6.2-sol", store.codexSelection().model)
            val latest = node.call("settings", json()) as JSONObject
            patch(latest.getString("version"))
        }
        NodeStore(app, name).use { store ->
            assertEquals(CodexSelection("gpt-6.3-astra", "high"), store.codexSelection())
        }
    }
}
