package fogsong.yoke.ui

import fogsong.yoke.data.model.AccessAction
import fogsong.yoke.data.model.AccessEntry
import fogsong.yoke.ui.screens.permissions.PermissionPrompts
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PermissionPromptsTest {
    @Test fun aQueuedDecisionReturnsOnConnectionResetOrServerRejectionButLaterStaysSuppressed() {
        val prompts = PermissionPrompts()
        val request = AccessEntry("r1", "ws", "a", "Alice", "host", AccessAction.VIEW, "Desktop", 100L)
        val later = request.copy(id = "r2")
        val pending = listOf(later, request)
        prompts.defer("a", later)
        prompts.submit("a", request, 1)
        assertNull(prompts.next("a", pending, 10L))
        prompts.sync("a", generation = 1, rejected = true)
        assertEquals(request, prompts.next("a", pending, 10L))
        prompts.submit("a", request, 1)
        prompts.sync("a", generation = 1, rejected = false)
        assertNull(prompts.next("a", pending, 10L))
        prompts.sync("a", generation = 2, rejected = false)
        assertEquals(request, prompts.next("a", pending, 10L))
        assertNull(prompts.next("a", listOf(later), 10L))
    }

    @Test fun laterOnlySuppressesThatRequestUntilExpiryAndSurvivesAReconnect() {
        val prompts = PermissionPrompts()
        val first = AccessEntry("r1", "ws", "a", "Alice", "host", AccessAction.VIEW, "Desktop", 100L)
        val second = first.copy(id = "r2", expiresAt = 120L)
        val pending = listOf(first, second)
        assertEquals(first, prompts.next("a", pending, 0L))
        prompts.defer("a", first)
        assertEquals(second, prompts.next("a", pending, 10L))
        assertNull(prompts.next("a", emptyList(), 11L))
        assertEquals(second, prompts.next("a", pending, 12L))
        assertEquals(first, prompts.next("b", pending, 12L))
        prompts.defer("a", second)
        assertNull(prompts.next("a", pending, 15L))
        assertNull(prompts.next("b", pending, 120L))
        prompts.prune(120L)
        val replacement = first.copy(expiresAt = 200L)
        assertEquals(replacement, prompts.next("a", pending + replacement, 125L))
    }
}
