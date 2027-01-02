package fogsong.yoke.data.remote

import fogsong.yoke.core.UiText
import fogsong.yoke.data.model.SharedFile
import fogsong.yoke.data.model.FileDiff
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.media.ExifInterface
import android.graphics.Matrix
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.asRequestBody
import fogsong.yoke.data.media.withImageSnapshot
import fogsong.yoke.data.media.MAX_IMAGE_BYTES
import fogsong.yoke.core.CenterAddress
import fogsong.yoke.data.media.readBoundedBytes
import fogsong.yoke.data.model.DirEntryItem
import fogsong.yoke.data.model.FileViewResult
import fogsong.yoke.data.model.GitChangedFile
import fogsong.yoke.data.model.GitChangesResult
import fogsong.yoke.data.model.IssuedNodeCredentials
import fogsong.yoke.data.model.MessageImage
import fogsong.yoke.data.model.RegisteredNode
import fogsong.yoke.data.model.RemoteSettingsSnapshot
import fogsong.yoke.data.model.optStringOrNull
import fogsong.yoke.data.model.toObjects
import fogsong.yoke.data.model.toStrings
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
                val target = address ?: error(UiText.center_address_not_configured)
                val hosted = hostedUploads()
                val name = displayName.substringAfterLast('/').substringAfterLast('\\')
                    .filterNot { it.isISOControl() }.takeIf { it.isNotBlank() && it.toByteArray().size <= 255 }
                    ?: "image.jpg"
                val filename = if (!hosted && name.all { it.code in 32..126 }) name
                    else URLEncoder.encode(name, "UTF-8").replace("+", "%20")
                val invalid = UiText.invalidImage
                fun send(payload: RequestBody): MessageImage? {
                    check(address?.origin == target.origin) { UiText.centerChanged }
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
                            error(err?.takeIf { it.isNotBlank() } ?: UiText.uploadFailure(resp.code))
                        }
                        MessageImage.parse(JSONObject(body)) ?: error(UiText.invalidReceipt)
                    }
                }
                withImageSnapshot(context.cacheDir, {
                    context.contentResolver.openInputStream(uri) ?: error(UiText.cannotOpenImage)
                }) { file ->
                    val maxOriginal = if (hosted) 5 * 1024 * 1024 else MAX_IMAGE_BYTES
                    if (file.length() in 12L..maxOriginal.toLong()) {
                        val header = ByteArray(12)
                        file.inputStream().use { java.io.DataInputStream(it).readFully(header) }
                        val mime = detectImageMime(header)
                        if (mime != null) {
                            send(file.asRequestBody(mime.toMediaType()))?.let { return@withImageSnapshot it }
                        }
                    }
                    // Decode large camera images at a reduced resolution before the final scale.
                    val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                    BitmapFactory.decodeFile(file.path, options)
                    val longest = maxOf(options.outWidth, options.outHeight)
                    check(longest > 0) { invalid }
                    options.inJustDecodeBounds = false
                    while (longest / options.inSampleSize.coerceAtLeast(1) >= 3200) {
                        options.inSampleSize = options.inSampleSize.coerceAtLeast(1) * 2
                    }
                    val bitmap = BitmapFactory.decodeFile(file.path, options) ?: error(invalid)
                    val orientation = try {
                        ExifInterface(file.path).getAttributeInt(ExifInterface.TAG_ORIENTATION, 1)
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
            val target = address ?: return@withContext FileViewResult(path, kind = "error", isDirectory = false, error = UiText.center_address_not_configured)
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
                        val parsedErr = runCatching { JSONObject(body) }.getOrNull()
                        val err = parsedErr?.optString("error")
                        val candidates = parsedErr?.optJSONArray("candidates")?.toStrings().orEmpty()
                        return@readFileResponse FileViewResult(
                            path,
                            kind = "error",
                            isDirectory = false,
                            error = err?.takeIf { it.isNotBlank() } ?: "HTTP ${resp.code}",
                            candidates = candidates,
                        )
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
            }.getOrElse { FileViewResult(path, kind = "error", isDirectory = false, error = it.message ?: UiText.could_not_read) }
        }

    fun rawFileUrl(workspaceId: String, path: String, isProject: Boolean = false, shared: SharedFile? = null): String? {
        val target = address ?: return null
        val key = if (isProject) "project" else "ws"
        val encId = URLEncoder.encode(workspaceId, "UTF-8")
        val encPath = URLEncoder.encode(path, "UTF-8")
        val location = shared?.query() ?: "$key=$encId&path=$encPath"
        return "${target.origin}/api/file/raw?$location"
    }

    fun pdfChunkSession(url: String): Pair<OkHttpClient, CenterAddress>? {
        val target = address ?: return null
        val parsed = CenterAddress.parse(url) ?: return null
        if (parsed.origin != target.origin) return null
        return httpClient() to target
    }

    suspend fun fetchRawBytes(url: String, maxBytes: Int = 24 * 1024 * 1024): Result<ByteArray> =
        withContext(Dispatchers.IO) {
            runCatching {
                val target = address ?: error(UiText.center_address_not_configured)
                val parsed = CenterAddress.parse(url) ?: error(UiText.invalid_address)
                require(parsed.origin == target.origin) { UiText.only_resources_from_the_current_center_are }
                val req = Request.Builder().url(url).header("Origin", target.origin).get().build()
                readFileResponse(req) { resp ->
                    if (!resp.isSuccessful) error("HTTP ${resp.code}")
                    val body = resp.body ?: error(UiText.empty_response)
                    val declared = body.contentLength()
                    require(declared <= maxBytes) { UiText.file_too_large_download_to_view }
                    readBoundedBytes(body.byteStream(), maxBytes)
                }
            }
        }

    suspend fun fetchDiffList(workspaceId: String): Result<GitChangesResult> = withContext(Dispatchers.IO) {
        runCatching {
            val target = address ?: error(UiText.center_address_not_configured)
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
                val target = address ?: error(UiText.center_address_not_configured)
                require(against.isNotBlank()) { UiText.missing_git_diff_base }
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
            val target = address ?: error(UiText.center_address_not_configured)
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
        patchSettings(hostId, JSONObject().put("version", version).put("changes", changes))

    suspend fun patchSettings(hostId: String?, payload: JSONObject): Result<RemoteSettingsSnapshot> =
        withContext(Dispatchers.IO) {
            runCatching {
                val target = address ?: error(UiText.center_address_not_configured)
                val query = if (hostId.isNullOrBlank()) "" else "?host=${URLEncoder.encode(hostId, "UTF-8")}"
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
            val target = address ?: error(UiText.center_address_not_configured)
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
            val target = address ?: error(UiText.center_address_not_configured)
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
                    error(err?.takeIf { it.isNotBlank() } ?: UiText.could_not_add_http(resp.code))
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
            val target = address ?: error(UiText.center_address_not_configured)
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
                    error(err?.takeIf { it.isNotBlank() } ?: UiText.could_not_revoke_http(resp.code))
                }
            }
        }
    }

}
