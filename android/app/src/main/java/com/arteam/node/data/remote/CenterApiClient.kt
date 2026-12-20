package com.arteam.node.data.remote

import com.arteam.node.data.model.SharedFile
import com.arteam.node.data.model.FileDiff
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import com.arteam.node.CenterAddress
import com.arteam.node.data.media.readBoundedBytes
import com.arteam.node.data.model.DirEntryItem
import com.arteam.node.data.model.FileViewResult
import com.arteam.node.data.model.GitChangedFile
import com.arteam.node.data.model.GitChangesResult
import com.arteam.node.data.model.IssuedNodeCredentials
import com.arteam.node.data.model.MessageImage
import com.arteam.node.data.model.RegisteredNode
import com.arteam.node.data.model.RemoteSettingsSnapshot
import com.arteam.node.data.model.optStringOrNull
import com.arteam.node.data.model.toObjects
import java.io.ByteArrayOutputStream
import java.net.URLEncoder
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject

/**
 * Authenticated HTTP REST client for paired Center endpoints.
 * Strictly enforces Origin headers, exact `application/json` Content-Type,
 * same-origin guards, and streaming byte limits.
 */
internal class CenterApiClient(
    private val httpClient: () -> OkHttpClient,
    private val currentAddress: () -> CenterAddress?,
) {
    private val address: CenterAddress? get() = currentAddress()

    private fun exactJsonBody(json: String) =
        json.toByteArray(Charsets.UTF_8).toRequestBody("application/json".toMediaType())

    // --- Authenticated HTTP REST endpoints ---

    suspend fun uploadImage(context: Context, uri: Uri, displayName: String): Result<MessageImage> =
        withContext(Dispatchers.IO) {
            runCatching {
                val target = address ?: error("未配置 Center 地址")
                val rawBytes = context.contentResolver.openInputStream(uri)?.use { it.readBytes() }
                    ?: error("无法读取图片")
                val (payload, mime) = prepareUploadImage(rawBytes)
                val req = Request.Builder()
                    .url(target.origin + "/upload")
                    .header("Origin", target.origin)
                    .header("Content-Type", mime)
                    .header("X-Filename", URLEncoder.encode(displayName, "UTF-8").replace("+", "%20"))
                    .post(payload.toRequestBody(mime.toMediaType()))
                    .build()
                httpClient().newCall(req).execute().use { resp ->
                    val body = resp.body?.string().orEmpty()
                    if (!resp.isSuccessful) {
                        val err = runCatching { JSONObject(body).optString("error") }.getOrNull()
                        error(err?.takeIf { it.isNotBlank() } ?: "上传失败 (HTTP ${resp.code})")
                    }
                    val json = JSONObject(body)
                    MessageImage(json.optString("name", displayName), json.getString("url"))
                }
            }
        }

    private fun prepareUploadImage(raw: ByteArray): Pair<ByteArray, String> {
        val detected = detectImageMime(raw)
        if (raw.size <= 4 * 1024 * 1024 && detected != null) return raw to detected
        val bmp = BitmapFactory.decodeByteArray(raw, 0, raw.size)
            ?: return raw to (detected ?: "application/octet-stream")
        val maxDim = 1600
        val w = bmp.width
        val h = bmp.height
        val scaled = if (maxOf(w, h) > maxDim) {
            val ratio = maxDim.toFloat() / maxOf(w, h)
            Bitmap.createScaledBitmap(bmp, (w * ratio).toInt().coerceAtLeast(1), (h * ratio).toInt().coerceAtLeast(1), true)
        } else bmp
        val out = ByteArrayOutputStream()
        scaled.compress(Bitmap.CompressFormat.JPEG, 85, out)
        if (scaled !== bmp) scaled.recycle()
        bmp.recycle()
        return out.toByteArray() to "image/jpeg"
    }

    private fun detectImageMime(bytes: ByteArray): String? {
        if (bytes.size < 12) return null
        return when {
            bytes[0] == 0x89.toByte() && bytes[1] == 0x50.toByte() && bytes[2] == 0x4E.toByte() && bytes[3] == 0x47.toByte() -> "image/png"
            bytes[0] == 0xFF.toByte() && bytes[1] == 0xD8.toByte() && bytes[2] == 0xFF.toByte() -> "image/jpeg"
            bytes[0] == 'G'.code.toByte() && bytes[1] == 'I'.code.toByte() && bytes[2] == 'F'.code.toByte() -> "image/gif"
            bytes[0] == 'R'.code.toByte() && bytes[1] == 'I'.code.toByte() && bytes[2] == 'F'.code.toByte() &&
                bytes[8] == 'W'.code.toByte() && bytes[9] == 'E'.code.toByte() && bytes[10] == 'B'.code.toByte() && bytes[11] == 'P'.code.toByte() -> "image/webp"
            else -> null
        }
    }

    suspend fun fetchFile(workspaceId: String, path: String, isProject: Boolean = false, shared: SharedFile? = null): FileViewResult =
        withContext(Dispatchers.IO) {
            val target = address ?: return@withContext FileViewResult(path, kind = "error", isDirectory = false, error = "未配置 Center 地址")
            val key = if (isProject) "project" else "ws"
            val encId = URLEncoder.encode(workspaceId, "UTF-8")
            val encPath = URLEncoder.encode(path, "UTF-8")
            val location = shared?.query() ?: "$key=$encId&path=$encPath"
            val url = "${target.origin}/api/file?$location"
            runCatching {
                val req = Request.Builder().url(url).header("Origin", target.origin).get().build()
                httpClient().newCall(req).execute().use { resp ->
                    val body = resp.body?.string().orEmpty()
                    if (!resp.isSuccessful) {
                        val err = runCatching { JSONObject(body).optString("error") }.getOrNull()
                        return@use FileViewResult(path, kind = "error", isDirectory = false, error = err ?: "HTTP ${resp.code}")
                    }
                    val json = JSONObject(body)
                    val entries = json.optJSONArray("entries")?.toObjects(DirEntryItem::parse)
                    val rawKind = json.optString("kind").takeIf { it.isNotBlank() }
                    val kind = rawKind ?: when {
                        entries != null || json.optString("type") == "directory" -> "dir"
                        json.optBoolean("image", false) -> "image"
                        json.optBoolean("binary", false) -> "binary"
                        else -> "text"
                    }
                    when (kind) {
                        "dir" -> FileViewResult(
                            path = json.optString("path", path),
                            isDirectory = true,
                            kind = "dir",
                            entries = entries.orEmpty(),
                            truncated = json.optBoolean("truncated"),
                        )
                        "image" -> FileViewResult(
                            path = json.optString("path", path),
                            isDirectory = false,
                            kind = "image",
                            isImage = true,
                            size = json.optLong("size", 0L),
                        )
                        "binary" -> FileViewResult(
                            path = json.optString("path", path),
                            isDirectory = false,
                            kind = "binary",
                            binary = true,
                            size = json.optLong("size", 0L),
                        )
                        else -> FileViewResult(
                            path = json.optString("path", path),
                            isDirectory = false,
                            kind = "text",
                            content = json.optStringOrNull("content"),
                            truncated = json.optBoolean("truncated", false),
                            size = json.optLong("size", 0L),
                            totalLines = json.optInt("totalLines", 0),
                        )
                    }
                }
            }.getOrElse { FileViewResult(path, kind = "error", isDirectory = false, error = it.message ?: "读取失败") }
        }

    fun rawFileUrl(workspaceId: String, path: String, isProject: Boolean = false, shared: SharedFile? = null): String? {
        val target = address ?: return null
        val key = if (isProject) "project" else "ws"
        val encId = URLEncoder.encode(workspaceId, "UTF-8")
        val encPath = URLEncoder.encode(path, "UTF-8")
        val location = shared?.query() ?: "$key=$encId&path=$encPath"
        return "${target.origin}/api/file/raw?$location"
    }

    suspend fun fetchRawBytes(url: String, maxBytes: Int = 24 * 1024 * 1024): Result<ByteArray> =
        withContext(Dispatchers.IO) {
            runCatching {
                val target = address ?: error("未配置 Center 地址")
                val parsed = CenterAddress.parse(url) ?: error("无效地址")
                require(parsed.origin == target.origin) { "仅允许读取当前 Center 同源资源" }
                val req = Request.Builder().url(url).header("Origin", target.origin).get().build()
                httpClient().newCall(req).execute().use { resp ->
                    if (!resp.isSuccessful) error("HTTP ${resp.code}")
                    val body = resp.body ?: error("空响应体")
                    val declared = body.contentLength()
                    require(declared <= maxBytes) { "文件过大，请直接下载查看" }
                    readBoundedBytes(body.byteStream(), maxBytes)
                }
            }
        }

    suspend fun fetchDiffList(workspaceId: String): Result<GitChangesResult> = withContext(Dispatchers.IO) {
        runCatching {
            val target = address ?: error("未配置 Center 地址")
            val url = "${target.origin}/api/diff?ws=${URLEncoder.encode(workspaceId, "UTF-8")}"
            val req = Request.Builder().url(url).header("Origin", target.origin).get().build()
            httpClient().newCall(req).execute().use { resp ->
                val body = resp.body?.string().orEmpty()
                if (!resp.isSuccessful) {
                    val reason = runCatching { JSONObject(body).optString("error") }.getOrNull()
                    error(reason?.takeIf { it.isNotBlank() } ?: "HTTP ${resp.code}")
                }
                val json = JSONObject(body)
                GitChangesResult(
                    against = json.optString("against"),
                    files = json.optJSONArray("files")?.toObjects(GitChangedFile::parse).orEmpty(),
                    truncated = json.optBoolean("truncated", false),
                )
            }
        }
    }

    suspend fun fetchFileDiff(workspaceId: String, file: GitChangedFile, against: String): Result<FileDiff> =
        withContext(Dispatchers.IO) {
            runCatching {
                val target = address ?: error("未配置 Center 地址")
                require(against.isNotBlank()) { "缺少 git diff 基线参数" }
                val url = buildString {
                    append("${target.origin}/api/diff/file")
                    append("?ws=${URLEncoder.encode(workspaceId, "UTF-8")}")
                    append("&path=${URLEncoder.encode(file.path, "UTF-8")}")
                    append("&against=${URLEncoder.encode(against, "UTF-8")}")
                    if (!file.oldPath.isNullOrBlank()) {
                        append("&old=${URLEncoder.encode(file.oldPath, "UTF-8")}")
                    }
                    if (file.isUntracked) {
                        append("&untracked=1")
                    }
                }
                val req = Request.Builder().url(url).header("Origin", target.origin).get().build()
                httpClient().newCall(req).execute().use { resp ->
                    val body = resp.body?.string().orEmpty()
                    if (!resp.isSuccessful) {
                        val err = runCatching { JSONObject(body).optString("error") }.getOrNull()
                        error(err?.takeIf { it.isNotBlank() } ?: "HTTP ${resp.code}")
                    }
                    val json = JSONObject(body)
                    FileDiff(json.optString("diff", body), json.optBoolean("truncated"))
                }
            }
        }

    suspend fun fetchRemoteSettings(hostId: String?): Result<RemoteSettingsSnapshot> = withContext(Dispatchers.IO) {
        runCatching {
            val target = address ?: error("未配置 Center 地址")
            val query = if (hostId.isNullOrBlank()) "" else "?host=${URLEncoder.encode(hostId, "UTF-8")}"
            val req = Request.Builder()
                .url("${target.origin}/api/settings$query")
                .header("Origin", target.origin)
                .header("X-Agent-Team", "settings")
                .get()
                .build()
            httpClient().newCall(req).execute().use { resp ->
                val body = resp.body?.string().orEmpty()
                if (!resp.isSuccessful) {
                    val err = runCatching { JSONObject(body).optString("error") }.getOrNull()
                    error(err?.takeIf { it.isNotBlank() } ?: "HTTP ${resp.code}")
                }
                RemoteSettingsSnapshot.parse(JSONObject(body))
            }
        }
    }

    suspend fun patchRemoteSettings(hostId: String?, version: String, changes: JSONArray): Result<RemoteSettingsSnapshot> =
        withContext(Dispatchers.IO) {
            runCatching {
                val target = address ?: error("未配置 Center 地址")
                val query = if (hostId.isNullOrBlank()) "" else "?host=${URLEncoder.encode(hostId, "UTF-8")}"
                val payload = JSONObject().put("version", version).put("changes", changes)
                val req = Request.Builder()
                    .url("${target.origin}/api/settings$query")
                    .header("Origin", target.origin)
                    .header("X-Agent-Team", "settings")
                    .patch(exactJsonBody(payload.toString()))
                    .build()
                httpClient().newCall(req).execute().use { resp ->
                    val body = resp.body?.string().orEmpty()
                    if (!resp.isSuccessful) {
                        val err = runCatching { JSONObject(body).optString("error") }.getOrNull()
                        error(err?.takeIf { it.isNotBlank() } ?: "HTTP ${resp.code}")
                    }
                    RemoteSettingsSnapshot.parse(JSONObject(body))
                }
            }
        }

    suspend fun listRegisteredNodes(): Result<List<RegisteredNode>?> = withContext(Dispatchers.IO) {
        runCatching {
            val target = address ?: error("未配置 Center 地址")
            val req = Request.Builder()
                .url("${target.origin}/api/registered-nodes")
                .header("Origin", target.origin)
                .get()
                .build()
            httpClient().newCall(req).execute().use { resp ->
                if (resp.code == 404) return@use null
                val body = resp.body?.string().orEmpty()
                if (!resp.isSuccessful) error("HTTP ${resp.code}")
                val json = JSONObject(body)
                if (!json.optBoolean("supported", false)) return@use null
                json.optJSONArray("nodes")?.toObjects(RegisteredNode::parse).orEmpty()
            }
        }
    }

    suspend fun registerNode(id: String, label: String?): Result<IssuedNodeCredentials> = withContext(Dispatchers.IO) {
        runCatching {
            val target = address ?: error("未配置 Center 地址")
            val payload = JSONObject().put("id", id).apply {
                if (!label.isNullOrBlank()) put("label", label.trim())
            }
            val req = Request.Builder()
                .url("${target.origin}/api/registered-nodes")
                .header("Origin", target.origin)
                .post(exactJsonBody(payload.toString()))
                .build()
            httpClient().newCall(req).execute().use { resp ->
                val body = resp.body?.string().orEmpty()
                if (!resp.isSuccessful) {
                    val err = runCatching { JSONObject(body).optString("error") }.getOrNull()
                    error(err?.takeIf { it.isNotBlank() } ?: "添加失败 (HTTP ${resp.code})")
                }
                val json = JSONObject(body)
                IssuedNodeCredentials(
                    id = json.getString("id"),
                    label = json.optStringOrNull("label"),
                    token = json.getString("token"),
                    createdAt = json.optLong("createdAt", System.currentTimeMillis()),
                )
            }
        }
    }

    suspend fun revokeNode(id: String): Result<Unit> = withContext(Dispatchers.IO) {
        runCatching {
            val target = address ?: error("未配置 Center 地址")
            val enc = URLEncoder.encode(id, "UTF-8").replace("+", "%20")
            val req = Request.Builder()
                .url("${target.origin}/api/registered-nodes/$enc")
                .header("Origin", target.origin)
                .delete()
                .build()
            httpClient().newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) {
                    val body = resp.body?.string().orEmpty()
                    val err = runCatching { JSONObject(body).optString("error") }.getOrNull()
                    error(err?.takeIf { it.isNotBlank() } ?: "吊销失败 (HTTP ${resp.code})")
                }
            }
        }
    }

}
