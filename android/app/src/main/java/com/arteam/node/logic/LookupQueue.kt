package com.arteam.node.logic

import android.os.Handler

// Center echoes only the key. Different keys can finish in any order, but two
// requests for the same key must never be on the wire at the same time.
internal class LookupQueue<K : Any>(
    private val main: Handler,
    private val send: (K) -> Boolean,
    private val failed: (String) -> Unit,
) {
    private class Slot(val generation: Long, val timeout: Runnable)
    private val pending = linkedMapOf<K, Slot>()
    private var generation = 0L
    private var latest: K? = null

    fun request(key: K): Boolean {
        latest = key
        generation++
        // Coalesce queued duplicates. Only the newest generation can affect the UI.
        return key in pending || dispatch(key)
    }

    private fun dispatch(key: K): Boolean {
        if (!send(key)) {
            latest = null
            failed("Disconnected. Request was not sent.")
            return false
        }
        val timeout = Runnable {
            pending.remove(key)
            if (latest == key) {
                latest = null
                failed("Request timed out. Try again.")
            }
        }
        pending[key] = Slot(generation, timeout)
        main.postDelayed(timeout, 15_000L)
        return true
    }

    fun consume(matches: (K) -> Boolean): Boolean {
        val key = pending.keys.firstOrNull(matches) ?: return false
        val slot = pending.remove(key) ?: return false
        main.removeCallbacks(slot.timeout)
        if (key != latest) return false
        if (slot.generation != generation) {
            dispatch(key)
            return false
        }
        latest = null
        return true
    }

    fun cancel(reason: String) {
        pending.values.forEach { main.removeCallbacks(it.timeout) }
        pending.clear()
        val active = latest != null
        latest = null
        if (active) failed(reason)
    }
}
