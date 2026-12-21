package com.arteam.node.control

import com.arteam.node.surface.ScreenBounds
import com.arteam.node.surface.TextEdit
import com.arteam.node.surface.editText

import org.junit.Assert.*
import org.junit.Test

class AccessibleTreeTest {
    private data class Row(
        val text: String, val visible: Boolean = true, val password: Boolean = false, val children: List<Row> = emptyList(),
    )

    @Test fun emitsCompactVisibleNodesAndRedactsPasswords() {
        val tree = compactTree(
            Row("hello", children = listOf(Row("hidden", false), Row("secret", password = true))),
            ::describe, ::children,
        ).wire()
        val nodes = tree.getJSONArray("nodes")
        assertEquals(2, nodes.length())
        val root = nodes.getJSONObject(0)
        val password = nodes.getJSONObject(1)
        assertEquals("node:", root.getString("nodeId"))
        assertEquals("hello", root.getString("text"))
        assertEquals("android.widget.EditText", root.getString("className"))
        assertTrue(root.getBoolean("clickable"))
        assertTrue(root.getBoolean("editable"))
        assertEquals(120, root.getJSONObject("bounds").getInt("w"))
        assertEquals("node:1", password.getString("nodeId"))
        assertTrue(password.isNull("text"))
        assertTrue(password.isNull("description"))
        assertFalse(tree.getBoolean("truncated"))
    }

    @Test fun limitsWorkAndDisposesEveryFetchedNode() {
        val root = Row("root", children = List(32) { Row("child-$it") })
        val disposed = mutableListOf<Row>()
        val tree = compactTree(root, ::describe, ::children, disposed::add, limit = 4)
        assertTrue(tree.truncated)
        assertEquals(4, tree.nodes.size)
        assertEquals(5, disposed.size)

        val nested = Row("root", children = listOf(Row("child", children = listOf(Row("grandchild")))))
        val depth = compactTree(nested, ::describe, ::children, maxDepth = 1)
        assertTrue(depth.truncated)
        assertEquals(2, depth.nodes.size)
    }

    @Test fun humanTypingReplacesOnlySelectionAndKeepsEarlierKeystrokes() {
        assertEquals(TextEdit("ab", 2), editText("a", 1, 1, "b"))
        assertEquals(TextEdit("a新d", 2), editText("abcd", 3, 1, "新"))
        assertEquals(TextEdit("ab", 2), editText("a", -1, -1, "b"))
        assertEquals(TextEdit("ab", 1), editText("a😀b", 3, 3, "", deleteBackward = true))
        assertEquals(TextEdit("ab", 1), editText("a😀b", 1, 1, "", deleteBackward = false))
    }

    private fun describe(row: Row, path: String) = AccessibleNode(
        "node:$path", row.text, row.text, "android.widget.EditText",
        clickable = true, editable = true, enabled = true, visible = row.visible, password = row.password,
        bounds = ScreenBounds(1, 2, 120, 40),
    )

    private fun children(row: Row, limit: Int) = row.children.take(limit).mapIndexed { index, child -> index to child }
}
