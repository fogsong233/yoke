package com.arteam.node.logic

import android.os.Handler

// Center echoes only the key. Serialize active requests per key and consume
// replies in send order for that key, including late replies after timeouts.
internal class LookupQueue<K : Any>(
    private val main: Handler,
    private val send: (K) -> Boolean,
    private val failed: (String) -> Unit,
) {
    private class Slot<K>(val key: K, val generation: Long) {
        var timeout: Runnable? = null // null after timeout: keep the FIFO position only
    }

    private val pending = mutableListOf<Slot<K>>()
    private var generation = 0L
    private var latest: K? = null

    fun request(key: K): Boolean {
        latest = key
        generation++
        // Coalesce queued duplicates. Only the newest generation can affect the UI.
        return pending.any { it.key == key && it.timeout != null } || dispatch(key)
    }

    private fun dispatch(key: K): Boolean {
        if (!send(key)) {
            latest = null
            failed("Disconnected. Request was not sent.")
            return false
        }
        val slot = Slot(key, generation)
        val timeout = Runnable {
            slot.timeout = null
            if (latest == key) {
                if (slot.generation != generation) {
                    dispatch(key)
                } else {
                    latest = null
                    failed("Request timed out. Try again.")
                }
            }
        }
        slot.timeout = timeout
        pending.add(slot)
        main.postDelayed(timeout, 15_000L)
        return true
    }

    fun consume(matches: (K) -> Boolean): Boolean {
        val index = pending.indexOfFirst { matches(it.key) }
        if (index < 0) return false
        val slot = pending.removeAt(index)
        val timeout = slot.timeout ?: return false
        main.removeCallbacks(timeout)
        if (slot.key != latest) return false
        if (slot.generation != generation) {
            dispatch(slot.key)
            return false
        }
        latest = null
        return true
    }

    fun reset(reason: String) {
        pending.forEach { slot -> slot.timeout?.let { main.removeCallbacks(it) } }
        pending.clear()
        val active = latest != null
        latest = null
        if (active) failed(reason)
    }
}
