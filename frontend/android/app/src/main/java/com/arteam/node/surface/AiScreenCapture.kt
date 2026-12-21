package com.arteam.node.surface

import com.arteam.node.control.AiControlOverlayContract

import android.accessibilityservice.AccessibilityService
import android.graphics.Bitmap
import android.os.Build
import android.os.Handler
import android.view.Display
import java.util.concurrent.CompletableFuture
import java.util.concurrent.Executor

internal data class AndroidSnapshotOptions(
    val screenshot: Boolean = true,
    val includeTree: Boolean = true,
    val annotate: Boolean = false,
    val maxWidth: Int = 1_280,
) {
    companion object {
        const val MAX_WIDTH = 2_048
    }
}

internal data class VisualFrame(val bitmap: Bitmap, val sourceWidth: Int = bitmap.width, val sourceHeight: Int = bitmap.height)

internal sealed interface AccessibilityShot {
    data class Captured(val frame: VisualFrame) : AccessibilityShot
    data object Throttled : AccessibilityShot
    data object Unavailable : AccessibilityShot
}

internal class AiScreenCapture(
    private val main: Handler,
    private val overlay: AiControlOverlayContract,
    private val accessibility: () -> CompletableFuture<AccessibilityShot>,
    private val waitForProjection: (() -> Boolean) -> CompletableFuture<Unit>,
    private val projection: (() -> Boolean) -> CompletableFuture<VisualFrame?>,
    private val sdk: Int = Build.VERSION.SDK_INT,
) {
    fun capture(allowed: () -> Boolean): CompletableFuture<VisualFrame> {
        val result = CompletableFuture<VisualFrame>()
        var pending: CompletableFuture<*>? = null
        val cancel = object : Runnable {
            override fun run() {
                if (!allowed()) result.cancel(false)
                else if (!result.isDone) main.postDelayed(this, 50)
            }
        }
        result.whenComplete { _, _ ->
            main.post {
                main.removeCallbacks(cancel)
                if (result.isCancelled) pending?.cancel(false)
            }
        }
        fun deliver(frame: VisualFrame?) {
            if (frame == null) result.completeExceptionally(IllegalStateException("Android did not deliver a full screen image"))
            else {
                if (!allowed()) result.cancel(false)
                if (!result.complete(frame)) frame.bitmap.recycle()
            }
        }
        fun fallback() {
            if (result.isDone || !allowed()) return
            // Keep Stop visible while the user reviews the system's MediaProjection prompt.
            val shared = waitForProjection(allowed)
            pending = shared
            shared.whenCompleteAsync({ _, error ->
                if (result.isDone) return@whenCompleteAsync
                if (error != null) result.completeExceptionally(error)
                else {
                    val readback = overlay.withOverlayHidden({ it?.bitmap?.recycle() }) {
                        projection { allowed() && !result.isDone }
                    }
                    pending = readback
                    readback.whenCompleteAsync({ frame, failure ->
                        if (failure != null) result.completeExceptionally(failure) else deliver(frame)
                    }, mainExecutor)
                }
            }, mainExecutor)
        }
        fun attempt(retry: Boolean) {
            if (result.isDone || !allowed()) return
            val captured = overlay.withOverlayHidden({ shot ->
                (shot as? AccessibilityShot.Captured)?.frame?.bitmap?.recycle()
            }, accessibility)
            pending = captured
            captured.whenCompleteAsync({ shot, error ->
                when {
                    shot is AccessibilityShot.Captured -> deliver(shot.frame)
                    result.isDone -> Unit
                    error != null -> fallback()
                    shot == AccessibilityShot.Throttled && retry -> main.postDelayed({ attempt(false) }, 375)
                    shot == AccessibilityShot.Throttled ->
                        result.completeExceptionally(IllegalStateException("Android capture is busy. Retry the snapshot shortly."))
                    else -> fallback()
                }
            }, mainExecutor)
        }
        main.post(cancel)
        if (sdk >= 30) attempt(true) else fallback()
        return result
    }

    private val mainExecutor = Executor { main.post(it) }
}

internal fun captureWithAccessibility(service: AccessibilityService?): CompletableFuture<AccessibilityShot> {
    val result = CompletableFuture<AccessibilityShot>()
    if (Build.VERSION.SDK_INT < 30 || service == null) {
        result.complete(AccessibilityShot.Unavailable)
        return result
    }
    try {
        service.takeScreenshot(Display.DEFAULT_DISPLAY, service.mainExecutor, object : AccessibilityService.TakeScreenshotCallback {
            override fun onSuccess(screenshot: AccessibilityService.ScreenshotResult) {
                val buffer = screenshot.hardwareBuffer
                try {
                    if (result.isDone) return
                    val hardware = Bitmap.wrapHardwareBuffer(buffer, screenshot.colorSpace)
                    val image = try {
                        hardware?.copy(Bitmap.Config.ARGB_8888, false)
                    } finally {
                        hardware?.recycle()
                    }
                    if (image == null) result.complete(AccessibilityShot.Unavailable)
                    else if (!result.complete(AccessibilityShot.Captured(VisualFrame(image)))) image.recycle()
                } catch (_: RuntimeException) {
                    result.complete(AccessibilityShot.Unavailable)
                } finally {
                    buffer.close()
                }
            }

            override fun onFailure(errorCode: Int) {
                result.complete(if (errorCode == AccessibilityService.ERROR_TAKE_SCREENSHOT_INTERVAL_TIME_SHORT) {
                    AccessibilityShot.Throttled
                } else AccessibilityShot.Unavailable)
            }
        })
    } catch (_: RuntimeException) {
        result.complete(AccessibilityShot.Unavailable)
    }
    return result
}
