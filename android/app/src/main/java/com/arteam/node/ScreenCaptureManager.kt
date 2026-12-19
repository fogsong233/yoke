package com.arteam.node

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.Image
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Handler
import android.os.HandlerThread
import android.os.SystemClock
import android.util.DisplayMetrics
import android.view.Surface
import android.view.WindowManager
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.util.concurrent.CompletableFuture
import java.util.concurrent.atomic.AtomicLong
import java.util.zip.CRC32
import kotlin.math.roundToInt

@Suppress("DEPRECATION")
internal fun displayMetrics(context: Context): DisplayMetrics = DisplayMetrics().apply {
    context.getSystemService(WindowManager::class.java).defaultDisplay.getRealMetrics(this)
}

internal open class ScreenCaptureManager(
    private val context: Context,
    private val frame: (Long, ScreenFrame) -> Unit,
    private val permissionChanged: (Long, Boolean) -> Unit,
) : AutoCloseable {
    private val thread = HandlerThread("android-surface-capture").apply { start() }
    private val worker = Handler(thread.looper)
    private val pacer = FramePacer()
    private val epoch = AtomicLong()
    private var activeGeneration = 0L
    private var captureSeq = 0L
    private var geometryEpoch = 1L
    private var sourceWidth = 0
    private var sourceHeight = 0
    private val pending = mutableListOf<SnapshotRequest>()
    private var projection: MediaProjection? = null
    private var display: VirtualDisplay? = null
    private var reader: ImageReader? = null
    private var latestImage: Image? = null
    private var latestTimestamp = 0L
    private var scratch = ByteBuffer.allocate(0)
    private var callback: MediaProjection.Callback? = null
    private var videoSurface: Surface? = null
    private var videoProfile: PeerVideoProfile? = null
    private var onVideoSize: ((Int, Int) -> Unit)? = null
    private var onProjectionCallback: ((MediaProjection?) -> Unit)? = null
    private var activeVideoWidth = 0
    private var activeVideoHeight = 0
    private var displayOnVideo = false
    private val endBurst = Runnable { updateDemand() }
    private val flushFrame = Runnable { flushAvailableFrame() }

    private data class SnapshotRequest(
        val tier: SurfaceTier,
        val allowed: () -> Boolean,
        val future: CompletableFuture<ScreenFrame?>,
    )

    open fun authorize(data: Intent) {
        val generation = epoch.incrementAndGet()
        worker.post {
            if (!isCurrent(generation)) return@post
            clearProjection()
            activeGeneration = generation
            try {
                val manager = context.getSystemService(MediaProjectionManager::class.java)
                val next = requireNotNull(manager.getMediaProjection(Activity.RESULT_OK, data))
                projection = next
                val listener = object : MediaProjection.Callback() {
                    override fun onStop() {
                        if (projection === next) invalidateProjection()
                    }

                    override fun onCapturedContentResize(width: Int, height: Int) {
                        if (projection === next) updateDemand()
                    }
                }
                callback = listener
                next.registerCallback(listener, worker)
                pacer.refresh()
                onProjectionCallback?.invoke(next)
                permissionChanged(generation, true)
                updateDemand()
            } catch (_: Exception) {
                invalidateProjection()
            }
        }
    }

    fun setProjectionListener(listener: ((MediaProjection?) -> Unit)?) {
        worker.post {
            onProjectionCallback = listener
            listener?.invoke(projection)
        }
    }

    fun setVideoOutput(
        surface: Surface?,
        profile: PeerVideoProfile?,
        onSize: ((Int, Int) -> Unit)? = null,
    ) {
        worker.post {
            videoSurface = surface
            videoProfile = profile
            onVideoSize = onSize
            if (surface == null) {
                displayOnVideo = false
                activeVideoWidth = 0
                activeVideoHeight = 0
            }
            updateDemand()
        }
    }

    fun screenChanged(epoch: Long) {
        worker.post {
            geometryEpoch = epoch
            detachReader()
            activeVideoWidth = 0
            activeVideoHeight = 0
            pacer.refresh()
            updateDemand()
        }
    }

    fun watch(owner: String, tier: SurfaceTier, refresh: Boolean = false) {
        worker.post {
            val added = pacer.watch(owner, tier)
            if (refresh) pacer.refresh(tier)
            if ((added || refresh) && latestImage != null) pacer.offerFrame(SystemClock.elapsedRealtime())
            updateDemand()
        }
    }

    fun unwatch(owner: String) {
        worker.post {
            pacer.unwatch(owner)
            updateDemand()
        }
    }

    fun humanControl(enabled: Boolean) {
        worker.post {
            pacer.humanControl(enabled, SystemClock.elapsedRealtime())
            worker.removeCallbacks(endBurst)
            if (enabled) worker.postDelayed(endBurst, 2_000)
            updateDemand()
        }
    }

    fun humanInput() {
        worker.post {
            pacer.humanInput(SystemClock.elapsedRealtime())
            worker.removeCallbacks(endBurst)
            worker.postDelayed(endBurst, 2_000)
            updateDemand()
        }
    }

    open fun snapshot(tier: SurfaceTier, allowed: () -> Boolean): CompletableFuture<ScreenFrame?> {
        val future = CompletableFuture<ScreenFrame?>()
        val generation = generation()
        val valid = { isCurrent(generation) && allowed() }
        val posted = worker.post {
            if (projection == null || activeGeneration != generation || pending.size >= 8 || !valid()) {
                future.complete(null)
            } else {
                val request = SnapshotRequest(tier, valid, future)
                pending.add(request)
                updateDemand()
                worker.postDelayed({
                    if (pending.remove(request)) {
                        future.complete(null)
                        updateDemand()
                    }
                }, 2_500)
            }
        }
        if (!posted) future.complete(null)
        return future
    }

    fun stop() {
        val generation = epoch.incrementAndGet()
        worker.post { if (isCurrent(generation)) clearProjection() }
    }

    fun generation() = epoch.get()

    fun isCurrent(generation: Long) = generation == epoch.get()

    private fun updateDemand() {
        worker.removeCallbacks(flushFrame)
        val active = projection ?: return
        if (!isCurrent(activeGeneration)) return
        pending.removeAll { request ->
            (!request.allowed() || request.future.isCancelled).also { if (it) request.future.complete(null) }
        }
        val now = SystemClock.elapsedRealtime()
        val metrics = displayMetrics(context)
        val width = metrics.widthPixels.coerceAtLeast(1)
        val height = metrics.heightPixels.coerceAtLeast(1)
        val activeVideo = videoSurface
        val activeProfile = videoProfile

        // Zero-copy GPU path: when a WebRTC hardware VideoTrack is active and no snapshot
        // readback is pending, drive the single VirtualDisplay directly into SurfaceTexture.
        if (activeVideo != null && activeProfile != null && pending.isEmpty()) {
            detachReader()
            val (vw, vh) = activeProfile.scaledSize(width, height)
            if (displayOnVideo && activeVideoWidth == vw && activeVideoHeight == vh &&
                sourceWidth == width && sourceHeight == height
            ) {
                return
            }
            try {
                sourceWidth = width
                sourceHeight = height
                activeVideoWidth = vw
                activeVideoHeight = vh
                onVideoSize?.invoke(vw, vh)
                val existing = display
                if (existing == null) {
                    display = active.createVirtualDisplay(
                        "Arteam surface", vw, vh, metrics.densityDpi,
                        DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, activeVideo, null, worker,
                    )
                } else {
                    existing.resize(vw, vh, metrics.densityDpi)
                    existing.surface = activeVideo
                }
                displayOnVideo = true
            } catch (_: RuntimeException) {
                invalidateProjection()
            }
            return
        }

        val wanted = pacer.wantsCapture(now, pending.isNotEmpty())
        if (!wanted) {
            detachReader()
            if (displayOnVideo) {
                runCatching { display?.surface = null }
                displayOnVideo = false
            }
            return
        }
        val scale = minOf(1.0, 1280.0 / width, 2160.0 / height)
        val w = (width * scale).roundToInt().coerceAtLeast(1)
        val h = (height * scale).roundToInt().coerceAtLeast(1)
        if (!displayOnVideo && reader?.width == w && reader?.height == h && sourceWidth == width && sourceHeight == height) {
            if (latestImage != null) {
                val next = pacer.nextFrameAt(now)
                if (next != null) worker.postDelayed(flushFrame, (next - now).coerceAtLeast(0))
            }
            return
        }
        try {
            val resized = reader != null
            detachReader()
            if (resized) pacer.refresh()
            val next = ImageReader.newInstance(w, h, PixelFormat.RGBA_8888, 3)
            reader = next
            sourceWidth = width
            sourceHeight = height
            displayOnVideo = false
            next.setOnImageAvailableListener(::onImage, worker)
            val existing = display
            if (existing == null) {
                display = active.createVirtualDisplay("Arteam surface", w, h, metrics.densityDpi,
                    DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, next.surface, null, worker)
            } else {
                existing.resize(w, h, metrics.densityDpi)
                existing.surface = next.surface
            }
        } catch (_: RuntimeException) {
            invalidateProjection()
        }
    }

    private fun onImage(source: ImageReader) {
        if (source !== reader || !isCurrent(activeGeneration)) return
        val image = source.acquireLatestImage() ?: return
        latestImage?.close()
        latestImage = image
        captureSeq++
        latestTimestamp = System.currentTimeMillis()
        pacer.offerFrame(SystemClock.elapsedRealtime())
        flushAvailableFrame(newImage = true)
    }

    private fun flushAvailableFrame(newImage: Boolean = false) {
        val image = latestImage ?: return
        if (!isCurrent(activeGeneration)) return
        try {
            val now = SystemClock.elapsedRealtime()
            val due = pacer.due(now)
            val shots = if (newImage) pending.filter { it.allowed() && !it.future.isCancelled } else emptyList()
            if (due.isEmpty() && shots.isEmpty()) return
            val bitmap = bitmap(image)
            try {
                for (tier in (due + shots.map { it.tier }).distinct()) {
                    val current = shots.filter { it.tier == tier }
                    val scale = minOf(1.0, tier.width.toDouble() / bitmap.width)
                    val sized = Bitmap.createScaledBitmap(bitmap, (bitmap.width * scale).roundToInt(),
                        (bitmap.height * scale).roundToInt().coerceAtLeast(1), true)
                    try {
                        val changed = tier in due && pacer.sampled(tier, now, fingerprint(sized))
                        if (changed || current.isNotEmpty()) {
                            val result = encode(sized, tier)
                            if (changed && isCurrent(activeGeneration)) frame(activeGeneration, result)
                            current.forEach {
                                pending.remove(it)
                                it.future.complete(result.takeIf { _ -> it.allowed() })
                            }
                        }
                    } finally {
                        if (sized !== bitmap) sized.recycle()
                    }
                }
            } finally {
                bitmap.recycle()
            }
        } catch (_: RuntimeException) {
            discardFrame()
            pending.toList().forEach { it.future.complete(null) }
            pending.clear()
        } finally {
            updateDemand()
        }
    }

    private fun bitmap(image: Image): Bitmap {
        val plane = image.planes[0]
        val source = plane.buffer
        val rowBytes = image.width * 4
        val rowStride = plane.rowStride
        require(plane.pixelStride == 4 && rowStride >= rowBytes)
        val buffer = buffer(rowBytes * image.height)
        repeat(image.height) { row ->
            source.limit(source.capacity())
            source.position(row * rowStride)
            source.limit(row * rowStride + rowBytes)
            buffer.put(source)
        }
        buffer.flip()
        return Bitmap.createBitmap(image.width, image.height, Bitmap.Config.ARGB_8888).apply {
            copyPixelsFromBuffer(buffer)
        }
    }

    private fun buffer(bytes: Int): ByteBuffer {
        if (scratch.capacity() < bytes) scratch = ByteBuffer.allocate(bytes)
        scratch.clear()
        return scratch
    }

    private fun fingerprint(bitmap: Bitmap): Long {
        val buffer = buffer(bitmap.byteCount)
        bitmap.copyPixelsToBuffer(buffer)
        return CRC32().apply {
            update(bitmap.width)
            update(bitmap.height)
            update(buffer.array(), 0, buffer.position())
        }.value
    }

    private fun encode(bitmap: Bitmap, tier: SurfaceTier): ScreenFrame {
        val output = ByteArrayOutputStream()
        var scaled = bitmap
        var quality = when (tier) {
            SurfaceTier.DIRECT -> 55
            SurfaceTier.RELAY -> 45
            SurfaceTier.SERVER -> 40
        }
        try {
            while (true) {
                output.reset()
                check(scaled.compress(Bitmap.CompressFormat.JPEG, quality, output))
                if (output.size() <= 40 * 1024) break
                if (quality > 30) {
                    quality -= 10
                } else {
                    val smaller = Bitmap.createScaledBitmap(scaled, (scaled.width * 0.75).toInt().coerceAtLeast(1),
                        (scaled.height * 0.75).toInt().coerceAtLeast(1), true)
                    check(smaller !== scaled)
                    if (scaled !== bitmap) scaled.recycle()
                    scaled = smaller
                }
            }
            return ScreenFrame(captureSeq, tier, latestTimestamp, scaled.width, scaled.height, output.toByteArray(),
                geometryEpoch, sourceWidth, sourceHeight)
        } finally {
            if (scaled !== bitmap) scaled.recycle()
        }
    }

    private fun discardFrame() {
        latestImage?.close()
        latestImage = null
        pacer.discardFrame()
    }

    private fun detachReader() {
        worker.removeCallbacks(flushFrame)
        discardFrame()
        val previous = reader ?: return
        reader = null
        runCatching { display?.surface = null }
        previous.close()
    }

    private fun invalidateProjection() {
        val next = activeGeneration + 1
        val current = epoch.compareAndSet(activeGeneration, next)
        if (current) permissionChanged(next, false)
        clearProjection()
    }

    private fun clearProjection() {
        detachReader()
        displayOnVideo = false
        activeVideoWidth = 0
        activeVideoHeight = 0
        display?.release()
        display = null
        val old = projection
        projection = null
        onProjectionCallback?.invoke(null)
        callback?.let { old?.unregisterCallback(it) }
        callback = null
        old?.stop()
        pending.forEach { it.future.complete(null) }
        pending.clear()
        scratch = ByteBuffer.allocate(0)
    }

    override fun close() {
        epoch.incrementAndGet()
        worker.post {
            clearProjection()
            thread.quit()
        }
    }
}
