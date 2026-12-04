package com.tangzhuo.zcode.data

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull

/**
 * ZCode 的数据都是 JSON。第一版数据层不给每个类型写死数据类，而是用 JsonObject 加上这些取值函数：
 * ZCode 的协议字段很多、且随版本增加，按需取字段可以对未知字段天然免疫。
 */

/** 用给定的键值构造对象；值为 null 的键被省略（对应 JS 里不传这个字段）。 */
fun jsonObj(vararg pairs: Pair<String, Any?>): JsonObject {
    val map = LinkedHashMap<String, JsonElement>()
    for ((key, value) in pairs) {
        if (value == null) continue
        map[key] = value.toJsonElement()
    }
    return JsonObject(map)
}

fun Any?.toJsonElement(): JsonElement = when (this) {
    null -> JsonNull
    is JsonElement -> this
    is String -> JsonPrimitive(this)
    is Boolean -> JsonPrimitive(this)
    is Int -> JsonPrimitive(this)
    is Long -> JsonPrimitive(this)
    is Double -> JsonPrimitive(this)
    is List<*> -> JsonArray(map { it.toJsonElement() })
    else -> JsonPrimitive(this.toString())
}

fun JsonObject.sub(key: String): JsonObject? = this[key] as? JsonObject

fun JsonObject.arr(key: String): JsonArray = this[key] as? JsonArray ?: JsonArray(emptyList())

fun JsonObject.objects(key: String): List<JsonObject> = arr(key).mapNotNull { it as? JsonObject }

fun JsonObject.strings(key: String): List<String> = arr(key).mapNotNull { (it as? JsonPrimitive)?.contentOrNull }

fun JsonElement?.strOrNull(): String? = (this as? JsonPrimitive)?.takeIf { it !is JsonNull }?.contentOrNull

fun JsonObject.str(key: String): String? = this[key].strOrNull()

fun JsonObject.str(key: String, default: String): String = str(key) ?: default

fun JsonElement?.longOrNull(): Long? = (this as? JsonPrimitive)?.contentOrNull?.toLongOrNull()

fun JsonObject.long(key: String): Long? = this[key].longOrNull()

fun JsonObject.long(key: String, default: Long): Long = long(key) ?: default

fun JsonObject.int(key: String): Int? = (this[key] as? JsonPrimitive)?.contentOrNull?.toIntOrNull()

fun JsonObject.bool(key: String): Boolean? = (this[key] as? JsonPrimitive)?.booleanOrNull

fun JsonObject.bool(key: String, default: Boolean): Boolean = bool(key) ?: default

/** 深取：a.b.c，中途缺任何一层就返回 null。 */
fun JsonObject.path(vararg keys: String): JsonElement? {
    var current: JsonElement = this
    for (key in keys) {
        current = (current as? JsonObject)?.get(key) ?: return null
    }
    return current
}

fun JsonObject.pathStr(vararg keys: String): String? = path(*keys).strOrNull()

fun JsonObject.pathLong(vararg keys: String): Long? = path(*keys).longOrNull()

fun JsonObject.pathObj(vararg keys: String): JsonObject? = path(*keys) as? JsonObject

fun JsonObject.pathStrings(vararg keys: String): List<String> = (path(*keys) as? JsonArray)?.mapNotNull { it.strOrNull() } ?: emptyList()
