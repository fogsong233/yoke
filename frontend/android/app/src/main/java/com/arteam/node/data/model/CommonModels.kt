package com.arteam.node.data.model

import org.json.JSONArray
import org.json.JSONObject

internal enum class RunState(val wire: String) {
    IDLE("idle"),
    WORKING("working"),
    WAITING("waiting"),
    SLEEPING("sleeping");

    companion object {
        fun parse(value: String?) = entries.firstOrNull { it.wire == value } ?: IDLE
    }
}

internal enum class NoticeLevel(val wire: String) {
    INFO("info"),
    NOTICE("notice"),
    WARNING("warning"),
    ERROR("error"),
    SCHEDULE("schedule"),
    WAKEUP("wakeup"),
    SKILL("skill");

    companion object {
        fun parse(value: String?) = entries.firstOrNull { it.wire == value } ?: INFO
    }
}

internal enum class MessageStatus(val wire: String) {
    STREAMING("streaming"),
    DONE("done"),
    ERROR("error"),
    QUEUED("queued");

    companion object {
        fun parse(value: String?) = entries.firstOrNull { it.wire == value } ?: DONE
    }
}


internal fun JSONObject.optStringOrNull(key: String): String? {
    if (!has(key) || isNull(key)) return null
    val value = opt(key)
    return if (value is String && value.isNotEmpty()) value else null
}

internal fun JSONObject.optLongOrNull(key: String): Long? {
    if (!has(key) || isNull(key)) return null
    val value = opt(key)
    return when (value) {
        is Number -> value.toLong()
        is String -> value.toLongOrNull()
        else -> null
    }
}

internal fun JSONObject.optIntOrNull(key: String): Int? {
    if (!has(key) || isNull(key)) return null
    val value = opt(key)
    return when (value) {
        is Number -> value.toInt()
        is String -> value.toIntOrNull()
        else -> null
    }
}

internal fun <T> JSONArray.toObjects(mapper: (JSONObject?) -> T?): List<T> {
    val result = ArrayList<T>(length())
    for (i in 0 until length()) {
        mapper(optJSONObject(i))?.let(result::add)
    }
    return result
}

internal fun JSONArray.toStrings(): List<String> {
    val result = ArrayList<String>(length())
    for (i in 0 until length()) {
        val value = opt(i)
        if (value is String && value.isNotEmpty()) result.add(value)
    }
    return result
}
