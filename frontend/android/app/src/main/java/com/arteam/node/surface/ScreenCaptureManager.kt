package com.arteam.node.surface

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
import java.util.concurrent.atomic.AtomicReference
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
    // Main-looper demand survives a projection ending. The capture thread and all of its
    // display resources belong to a single, user-authorized MediaProjection generation.
    private val epoch = AtomicLong()
    private val captureSeq = AtomicLong()
    private val active = AtomicReference<ProjectionCapture?>()
    private val watchers = mutableMapOf<String, SurfaceTier>()
    private var geometryEpoch = 1L
    private var humanControlSince: Long? = null
    private var videoSurface: Surface? = null
    private var videoProfile: PeerVideoProfile? = null
    private var onVideoSize: ((Int, Int) -> Unit)? = null
    private var onProjectionCallback: ((MediaProjection?) -> Unit)? = null
    private var closed = false

    open fun authorize(data: Intent) {
        check(!closed)
        val generation = epoch.incrementAndGet()
        active.getAndSet(null)?.close()
        val session = ProjectionCapture(context, generation, geometryEpoch, ::isCurrent, captureSeq::incrementAndGet, frame) { stopped ->
            val next = generation + 1
            if (epoch.compareAndSet(generation, next)) {
                active.compareAndSet(stopped, null)
                permissionChanged(next, false)
            }
        }
        active.set(session)
        session.authorize(
            data, watchers.toMap(), humanControlSince,
            videoSurface, videoProfile, onVideoSize, onProjectionCallback,
        ) { permissionChanged(generation, true) }
    }

    open fun setProjectionListener(listener: ((MediaProjection?) -> Unit)?) {
        onProjectionCallback = listener
        val current = active.get()
        if (current != null) current.setProjectionListener(listener)
        else listener?.invoke(null)
    }

    open fun setVideoOutput(
        surface: Surface?,
        profile: PeerVideoProfile?,
        onSize: ((Int, Int) -> Unit)? = null,
    ) {
        videoSurface = surface
        videoProfile = profile
        onVideoSize = onSize
        active.get()?.setVideoOutput(surface, profile, onSize)
    }

    fun screenChanged(epoch: Long) {
        geometryEpoch = epoch
        active.get()?.screenChanged(epoch)
    }

    fun watch(owner: String, tier: SurfaceTier, refresh: Boolean = false) {
        watchers[owner] = tier
        active.get()?.watch(owner, tier, refresh)
    }

    fun unwatch(owner: String) {
        if (watchers.remove(owner) != null) active.get()?.unwatch(owner)
    }

    fun humanControl(enabled: Boolean) {
        if ((humanControlSince != null) == enabled) return
        humanControlSince = SystemClock.elapsedRealtime().takeIf { enabled }
        active.get()?.humanControl(humanControlSince)
    }

    fun humanInput() {
        if (humanControlSince == null) return
        val now = SystemClock.elapsedRealtime()
        humanControlSince = now
        active.get()?.humanInput(now)
    }

    open fun snapshot(tier: SurfaceTier, allowed: () -> Boolean): CompletableFuture<ScreenFrame?> =
        active.get()?.snapshot(tier, allowed) ?: CompletableFuture.completedFuture(null)

    open fun visualSnapshot(allowed: () -> Boolean): CompletableFuture<VisualFrame?> =
        active.get()?.visualSnapshot(allowed) ?: CompletableFuture.completedFuture(null)

    fun stop() {
        epoch.incrementAndGet()
        active.getAndSet(null)?.close()
    }

    fun generation() = epoch.get()

    fun isCurrent(generation: Long) = generation == epoch.get()

    override fun close() {
        closed = true
        stop()
        watchers.clear()
        humanControlSince = null
    }
}

internal class ProjectionCapture(
    private val context: Context,
    private val generation: Long,
    private var geometryEpoch: Long,
    private val isCurrent: (Long) -> Boolean,
    private val nextCaptureSeq: () -> Long,
    private val frame: (Long, ScreenFrame) -> Unit,
    private val stopped: (ProjectionCapture) -> Unit,
) : AutoCloseable {
    private val thread = HandlerThread("android-surface-capture").apply { start() }
    private val worker = Handler(thread.looper)
    private val pacer = FramePacer()
    private var captureSeq = 0L
    private var sourceWidth = 0
    private var sourceHeight = 0
    private val pending = mutableListOf<SnapshotRequest<ScreenFrame>>()
    private val visual = mutableListOf<SnapshotRequest<VisualFrame>>()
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

    private data class SnapshotRequest<T>(
        val tier: SurfaceTier?,
        val allowed: () -> Boolean,
        val future: CompletableFuture<T?>,
    ) {
        lateinit var timeout: Runnable
    }

    fun authorize(
        data: Intent,
        watchers: Map<String, SurfaceTier>,
        humanControlSince: Long?,
        initialVideoSurface: Surface?,
        initialVideoProfile: PeerVideoProfile?,
        initialOnVideoSize: ((Int, Int) -> Unit)?,
        initialOnProjection: ((MediaProjection?) -> Unit)?,
        ready: () -> Unit,
    ) {
        worker.post {
            if (!isCurrent(generation)) return@post
            videoSurface = initialVideoSurface
            videoProfile = initialVideoProfile
            onVideoSize = initialOnVideoSize
            onProjectionCallback = initialOnProjection
            watchers.forEach { (owner, tier) -> pacer.watch(owner, tier) }
            setHumanControl(humanControlSince)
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
                if (isCurrent(generation)) ready()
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

    fun humanControl(since: Long?) {
        worker.post {
            setHumanControl(since)
            updateDemand()
        }
    }

    private fun setHumanControl(since: Long?) {
        pacer.humanControl(since != null, since ?: SystemClock.elapsedRealtime())
        worker.removeCallbacks(endBurst)
        if (since != null) scheduleBurstEnd(since)
    }

    fun humanInput(now: Long) {
        worker.post {
            pacer.humanInput(now)
            worker.removeCallbacks(endBurst)
            scheduleBurstEnd(now)
            updateDemand()
        }
    }

    private fun scheduleBurstEnd(since: Long) {
        val remaining = since + 2_000 - SystemClock.elapsedRealtime()
        if (remaining > 0 && isCurrent(generation)) worker.postDelayed(endBurst, remaining)
    }

    fun snapshot(tier: SurfaceTier, allowed: () -> Boolean) = requestSnapshot(pending, tier, allowed)

    fun visualSnapshot(allowed: () -> Boolean) = requestSnapshot(visual, null, allowed)

    private fun <T> requestSnapshot(
        requests: MutableList<SnapshotRequest<T>>,
        tier: SurfaceTier?,
        allowed: () -> Boolean,
    ): CompletableFuture<T?> {
        val future = CompletableFuture<T?>()
        val valid = { isCurrent(generation) && allowed() }
        val posted = worker.post {
            if (projection == null || pending.size + visual.size >= 8 || !valid() || future.isCancelled) {
                future.complete(null)
            } else {
                val request = SnapshotRequest(tier, valid, future)
                request.timeout = Runnable {
                    completeSnapshot(requests, request, null)
                    updateDemand()
                }
                requests.add(request)
                worker.postDelayed(request.timeout, 2_500)
                // A fresh reader gets a frame even when the display is static with the overlay hidden.
                updateDemand(refreshReader = tier == null)
            }
        }
        future.whenComplete { _, _ -> if (future.isCancelled) worker.post { updateDemand() } }
        if (!posted) future.complete(null)
        return future
    }

    private fun <T> completeSnapshot(requests: MutableList<SnapshotRequest<T>>, request: SnapshotRequest<T>, frame: T?) {
        if (!requests.remove(request)) return
        worker.removeCallbacks(request.timeout)
        if (!request.future.complete(frame) && frame is VisualFrame) frame.bitmap.recycle()
    }

    private fun updateDemand(refreshReader: Boolean = false) {
        worker.removeCallbacks(flushFrame)
        val active = projection ?: return
        if (!isCurrent(generation)) return
        pending.filter { !it.allowed() || it.future.isCancelled }.forEach { completeSnapshot(pending, it, null) }
        visual.filter { !it.allowed() || it.future.isCancelled }.forEach { completeSnapshot(visual, it, null) }
        val requested = pending.isNotEmpty() || visual.isNotEmpty()
        val now = SystemClock.elapsedRealtime()
        val metrics = displayMetrics(context)
        val width = metrics.widthPixels.coerceAtLeast(1)
        val height = metrics.heightPixels.coerceAtLeast(1)
        val activeVideo = videoSurface
        val activeProfile = videoProfile

        // Zero-copy GPU path: when a WebRTC hardware VideoTrack is active and no snapshot
        // readback is pending, drive the single VirtualDisplay directly into SurfaceTexture.
        if (activeVideo != null && activeProfile != null && !requested) {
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
                        "Yoke surface", vw, vh, metrics.densityDpi,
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

        val wanted = pacer.wantsCapture(now, requested)
        if (!wanted) {
            detachReader()
            if (displayOnVideo) {
                runCatching { display?.surface = null }
                displayOnVideo = false
            }
            if (scratch.capacity() > 0) scratch = ByteBuffer.allocate(0)
            return
        }
        val scale = minOf(1.0, 1280.0 / width, 2160.0 / height)
        val w = (width * scale).roundToInt().coerceAtLeast(1)
        val h = (height * scale).roundToInt().coerceAtLeast(1)
        if (!refreshReader && !displayOnVideo && reader?.width == w && reader?.height == h &&
            sourceWidth == width && sourceHeight == height
        ) {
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
                display = active.createVirtualDisplay("Yoke surface", w, h, metrics.densityDpi,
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
        if (source !== reader || !isCurrent(generation)) return
        val image = source.acquireLatestImage() ?: return
        latestImage?.close()
        latestImage = image
        captureSeq = nextCaptureSeq()
        latestTimestamp = System.currentTimeMillis()
        pacer.offerFrame(SystemClock.elapsedRealtime())
        flushAvailableFrame(newImage = true)
    }

    private fun flushAvailableFrame(newImage: Boolean = false) {
        val image = latestImage ?: return
        if (!isCurrent(generation)) return
        try {
            val now = SystemClock.elapsedRealtime()
            val due = pacer.due(now)
            val shots = if (newImage) pending.filter { it.allowed() && !it.future.isCancelled } else emptyList()
            val images = if (newImage) visual.filter { it.allowed() && !it.future.isCancelled } else emptyList()
            if (due.isEmpty() && shots.isEmpty() && images.isEmpty()) return
            val bitmap = bitmap(image)
            try {
                images.forEach {
                    val pixels = if (it.allowed()) bitmap.copy(Bitmap.Config.ARGB_8888, false) else null
                    completeSnapshot(visual, it, pixels?.let { VisualFrame(it, sourceWidth, sourceHeight) })
                }
                for (tier in (due + shots.mapNotNull { it.tier }).distinct()) {
                    val current = shots.filter { it.tier == tier }
                    val scale = minOf(1.0, tier.width.toDouble() / bitmap.width)
                    val sized = Bitmap.createScaledBitmap(bitmap, (bitmap.width * scale).roundToInt(),
                        (bitmap.height * scale).roundToInt().coerceAtLeast(1), true)
                    try {
                        val changed = tier in due && pacer.sampled(tier, now, fingerprint(sized))
                        if (changed || current.isNotEmpty()) {
                            val result = encode(sized, tier)
                            if (changed && isCurrent(generation)) frame(generation, result)
                            current.forEach {
                                completeSnapshot(pending, it, result.takeIf { _ -> it.allowed() })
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
            pending.toList().forEach { completeSnapshot(pending, it, null) }
            visual.toList().forEach { completeSnapshot(visual, it, null) }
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
        runCatching { previous.setOnImageAvailableListener(null, null) }
        runCatching { display?.surface = null }
        previous.close()
    }

    private fun invalidateProjection() {
        try {
            stopped(this)
        } finally {
            release()
        }
    }

    private fun release() {
        worker.removeCallbacks(endBurst)
        try {
            runCatching { detachReader() }
            displayOnVideo = false
            activeVideoWidth = 0
            activeVideoHeight = 0
            runCatching { display?.release() }
            display = null
            val old = projection
            projection = null
            runCatching { onProjectionCallback?.invoke(null) }
            runCatching { callback?.let { old?.unregisterCallback(it) } }
            callback = null
            runCatching { old?.stop() }
            pending.toList().forEach { completeSnapshot(pending, it, null) }
            visual.toList().forEach { completeSnapshot(visual, it, null) }
            scratch = ByteBuffer.allocate(0)
        } finally {
            thread.quitSafely()
        }
    }

    override fun close() {
        worker.post(::release)
    }
}
