package com.arteam.node.core

import org.json.JSONArray
import org.json.JSONObject
import java.nio.charset.CodingErrorAction

internal fun json(vararg fields: Pair<String, Any?>) =
    JSONObject().apply { fields.forEach { (name, value) -> put(name, value ?: JSONObject.NULL) } }

internal fun JSONObject.string(name: String): String? = opt(name) as? String

internal fun JSONObject.requiredString(name: String, max: Int = 256): String =
    requireNotNull(string(name)?.takeIf { it.isNotBlank() && it.length <= max }) { "Invalid $name" }

internal fun JSONObject.number(name: String): Double? =
    (opt(name) as? Number)?.toDouble()?.takeIf(Double::isFinite)

internal fun JSONObject.integer(name: String): Long? =
    (opt(name) as? Number)?.toLong()?.takeIf { it.toDouble() == number(name) }

internal fun jsonArray(items: Iterable<Any>) = JSONArray().apply { items.forEach { put(it) } }

internal fun ByteArray.decodeUtf8(): String =
    Charsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT)
        .onUnmappableCharacter(CodingErrorAction.REPORT)
        .decode(java.nio.ByteBuffer.wrap(this)).toString()
