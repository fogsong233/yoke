package com.arteam.node.data.remote

import com.arteam.node.data.model.SharedFile
import com.arteam.node.data.model.FileDiff
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.media.ExifInterface
import android.graphics.Matrix
import okhttp3.RequestBody
import okio.BufferedSink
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
    private val hostedUploads: () -> Boolean = { false },
) {
    private val address: CenterAddress? get() = currentAddress()

    private fun exactJsonBody(json: String) =
        json.toByteArray(Charsets.UTF_8).toRequestBody("application/json".toMediaType())

    // --- Authenticated HTTP REST endpoints ---

    suspend fun uploadImage(context: Context, uri: Uri, displayName: String): Result<MessageImage> =
        withContext(Dispatchers.IO) {
            runCatching {
                val target = address ?: error("未配置 Center 地址")
                val hosted = hostedUploads()
                fun stream() = context.contentResolver.openInputStream(uri) ?: error("Cannot open image")
                // Probe content, not the filename. Count without buffering an entire camera photo.
                val maxOriginal = (if (hosted) 5 else 50) * 1024 * 1024
                val original = stream().buffered().use { input ->
                    val header = ByteArray(12)
                    java.io.DataInputStream(input).readFully(header)
                    val mime = detectImageMime(header) ?: return@use null
                    var size = header.size
                    val buffer = ByteArray(16384)
                    while (size <= maxOriginal) {
                        val count = input.read(buffer)
                        if (count < 0) break
                        size += count
                    }
                    if (size > maxOriginal) return@use null
                    object : RequestBody() {
                        override fun contentLength() = size.toLong()
                        override fun contentType() = mime.toMediaType()
                        override fun writeTo(sink: BufferedSink) {
                            stream().use { source ->
                                var remaining = size
                                while (remaining > 0) {
                                    val count = source.read(buffer, 0, minOf(remaining, buffer.size))
                                    if (count < 0) throw java.io.EOFException("Image changed during upload")
                                    sink.write(buffer, 0, count)
                                    remaining -= count
                                }
                            }
                        }
                    }
                }
                val name = displayName.substringAfterLast('/').substringAfterLast('\\')
                    .filterNot { it.isISOControl() }.takeIf { it.isNotBlank() && it.toByteArray().size <= 255 }
                    ?: "image.jpg"
                val filename = if (!hosted && name.all { it.code in 32..126 }) name
                    else URLEncoder.encode(name, "UTF-8").replace("+", "%20")
                val invalid = "Cannot read this image. Try a screenshot or export it as JPEG or PNG."
                fun send(payload: RequestBody): MessageImage? {
                    check(address?.origin == target.origin) { "Center changed" }
                    val req = Request.Builder()
                        .url(target.origin + "/upload")
                        .header("Origin", target.origin)
                        .header("X-Filename", filename)
                        .post(payload)
                        .build()
                    return httpClient().newCall(req).execute().use { resp ->
                        if (resp.code == 415) return@use null
                        val body = resp.body?.string().orEmpty()
                        if (!resp.isSuccessful) {
                            val err = runCatching { JSONObject(body).optString("error") }.getOrNull()
                            error(err?.takeIf { it.isNotBlank() } ?: "Upload failed (HTTP ${resp.code})")
                        }
                        MessageImage.parse(JSONObject(body)) ?: error("Invalid upload receipt")
                    }
                }
                if (original != null) {
                    send(original)?.let { return@runCatching it }
                }
                // Decode large camera images at a reduced resolution before the final scale.
                val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                stream().use { BitmapFactory.decodeStream(it, null, options) }
                val longest = maxOf(options.outWidth, options.outHeight)
                check(longest > 0) { invalid }
                options.inJustDecodeBounds = false
                while (longest / options.inSampleSize.coerceAtLeast(1) >= 3200) {
                    options.inSampleSize = options.inSampleSize.coerceAtLeast(1) * 2
                }
                val bitmap = stream().use { BitmapFactory.decodeStream(it, null, options) } ?: error(invalid)
                val orientation = try {
                    stream().use { ExifInterface(it).getAttributeInt(ExifInterface.TAG_ORIENTATION, 1) }
                } catch (_: java.io.IOException) {
                    ExifInterface.ORIENTATION_NORMAL
                }
                val ratio = minOf(1f, 1600f / maxOf(bitmap.width, bitmap.height))
                val transform = Matrix().apply {
                    when (orientation) {
                        ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> setScale(-1f, 1f)
                        ExifInterface.ORIENTATION_ROTATE_180 -> setRotate(180f)
                        ExifInterface.ORIENTATION_FLIP_VERTICAL -> setScale(1f, -1f)
                        ExifInterface.ORIENTATION_TRANSPOSE -> { setRotate(90f); postScale(-1f, 1f) }
                        ExifInterface.ORIENTATION_ROTATE_90 -> setRotate(90f)
                        ExifInterface.ORIENTATION_TRANSVERSE -> { setRotate(90f); postScale(1f, -1f) }
                        ExifInterface.ORIENTATION_ROTATE_270 -> setRotate(270f)
                    }
                    postScale(ratio, ratio)
                }
                val scaled = Bitmap.createBitmap(bitmap, 0, 0, bitmap.width, bitmap.height, transform, true)
                if (scaled !== bitmap) bitmap.recycle()
                val jpeg = ByteArrayOutputStream()
                try {
                    check(scaled.compress(Bitmap.CompressFormat.JPEG, 85, jpeg)) { invalid }
                } finally {
                    scaled.recycle()
                }
                send(jpeg.toByteArray().toRequestBody("image/jpeg".toMediaType())) ?: error(invalid)
            }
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

    // Scope cancellation to this read. Opening another path must not cancel the Center socket.
    private suspend fun <T> readFileResponse(req: Request, parse: (okhttp3.Response) -> T): T {
        val client = httpClient()
        val origin = req.header("Origin")
        suspend fun attempt(): T = kotlinx.coroutines.suspendCancellableCoroutine { pending ->
            val call = client.newCall(req)
            pending.invokeOnCancellation { call.cancel() }
            call.enqueue(object : okhttp3.Callback {
                override fun onFailure(call: okhttp3.Call, e: java.io.IOException) {
                    pending.resumeWith(Result.failure(e))
                }

                override fun onResponse(call: okhttp3.Call, response: okhttp3.Response) {
                    pending.resumeWith(runCatching { response.use(parse) })
                }
            })
        }
        try {
            return attempt()
        } catch (failure: java.io.IOException) {
            // A reused connection may close after headers, beyond OkHttp's automatic retry.
            if (failure is javax.net.ssl.SSLException || failure is java.io.InterruptedIOException ||
                failure is java.net.UnknownHostException) throw failure
            kotlinx.coroutines.delay(200)
            if (address?.origin != origin) throw failure
            return attempt()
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
                readFileResponse(req) { resp ->
                    val body = resp.body?.string().orEmpty()
                    if (!resp.isSuccessful) {
                        val err = runCatching { JSONObject(body).optString("error") }.getOrNull()
                        return@readFileResponse FileViewResult(path, kind = "error", isDirectory = false, error = err?.takeIf { it.isNotBlank() } ?: "HTTP ${resp.code}")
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
                readFileResponse(req) { resp ->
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
            readFileResponse(req) { resp ->
                val body = resp.body?.string().orEmpty()
                if (!resp.isSuccessful) {
                    val reason = runCatching { JSONObject(body).optString("error") }.getOrNull()
                    error(reason?.takeIf { it.isNotBlank() } ?: "HTTP ${resp.code}")
                }
                val json = JSONObject(body)
                GitChangesResult(
                    against = json.optString("against"),
                    top = json.optString("top"),
                    branch = json.optStringOrNull("branch"),
                    base = json.optStringOrNull("base"),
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
                readFileResponse(req) { resp ->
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
