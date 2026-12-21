package com.arteam.node.control

import com.arteam.node.core.json
import com.arteam.node.core.jsonArray
import com.arteam.node.surface.ScreenBounds

import java.util.ArrayDeque
import org.json.JSONObject

internal data class AccessibleNode(
    val nodeId: String,
    val text: String?,
    val description: String?,
    val className: String?,
    val clickable: Boolean,
    val editable: Boolean,
    val enabled: Boolean,
    val visible: Boolean,
    val password: Boolean,
    val bounds: ScreenBounds,
    val longClickable: Boolean = false,
    val scrollable: Boolean = false,
) {
    fun wire() = json(
        "nodeId" to nodeId,
        "text" to if (password) null else text?.take(MAX_TEXT),
        "description" to if (password) null else description?.take(MAX_TEXT),
        "className" to className?.take(120),
        "clickable" to clickable,
        "editable" to editable,
        "longClickable" to longClickable,
        "scrollable" to scrollable,
        "enabled" to enabled,
        "bounds" to bounds.wire(),
    )

    companion object {
        private const val MAX_TEXT = 240
    }
}

internal data class AccessibleTree(val nodes: List<JSONObject>, val truncated: Boolean) {
    fun wire() = json("nodes" to jsonArray(nodes), "truncated" to truncated)
}

internal fun <T> compactTree(
    root: T,
    describe: (T, String) -> AccessibleNode,
    children: (T, Int) -> List<Pair<Int, T>>,
    dispose: (T) -> Unit = {},
    limit: Int = 180,
    maxDepth: Int = 20,
): AccessibleTree {
    data class Entry<T>(val item: T, val path: String, val depth: Int)
    val waiting = ArrayDeque<Entry<T>>()
    waiting.add(Entry(root, "", 0))
    val rows = ArrayList<JSONObject>()
    var count = 0
    var truncated = false
    try {
        while (waiting.isNotEmpty() && count < limit) {
            val (item, path, depth) = waiting.removeFirst()
            try {
                count++
                val node = describe(item, path)
                if (node.visible) rows.add(node.wire())
                val capacity = limit - count - waiting.size
                val next = children(item, if (depth < maxDepth) capacity + 1 else 1)
                val accepted = if (depth < maxDepth) next.take(capacity) else emptyList()
                for ((index, child) in accepted) {
                    val childPath = if (path.isEmpty()) "$index" else "$path.$index"
                    waiting.add(Entry(child, childPath, depth + 1))
                }
                next.drop(accepted.size).forEach { dispose(it.second) }
                truncated = truncated || next.size != accepted.size
            } finally {
                dispose(item)
            }
        }
    } finally {
        waiting.forEach { dispose(it.item) }
    }
    return AccessibleTree(rows, truncated || waiting.isNotEmpty())
}
