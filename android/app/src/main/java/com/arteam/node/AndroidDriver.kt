package com.arteam.node

import android.app.KeyguardManager
import android.content.Context
import android.os.Handler
import android.provider.Settings
import java.util.concurrent.CompletableFuture
import org.json.JSONObject

internal open class AndroidDriver(
    private val context: Context,
    private val main: Handler,
    private val leases: ControlLeases,
    private val capture: ScreenCaptureManager,
    private val overlay: EmergencyOverlay,
    private val controlBlocked: () -> Boolean,
    private val trail: (JSONObject) -> Unit,
    private val onProjectionNeeded: () -> Unit = {},
) : ComputerUse {
    private val lockScreen = context.getSystemService(KeyguardManager::class.java)
    private var actionSeq = 0L

    fun size(): ScreenBounds = displayMetrics(context).let {
        ScreenBounds(0, 0, it.widthPixels.coerceAtLeast(1), it.heightPixels.coerceAtLeast(1))
    }

    fun interactive(): Boolean = !lockScreen.isKeyguardLocked && ArteamAccessibilityService.instance != null

    override fun snapshot(screenshot: Boolean, allowed: () -> Boolean): CompletableFuture<AndroidSnapshot> {
        val result = CompletableFuture<AndroidSnapshot>()
        main.post {
            if (!allowed() || lockScreen.isKeyguardLocked) {
                result.completeExceptionally(IllegalStateException("Android snapshot is unavailable"))
                return@post
            }
            try {
                val tree = ArteamAccessibilityService.instance?.snapshot() ?: AccessibleTree(emptyList(), false)
                val size = size()
                val data = tree.wire().put("width", size.width).put("height", size.height)
                if (!screenshot) {
                    result.complete(AndroidSnapshot(data))
                } else {
                    onProjectionNeeded()
                    capture.snapshot(SurfaceTier.SERVER, allowed).whenComplete { frame, error ->
                        if (error != null || !allowed()) {
                            result.completeExceptionally(IllegalStateException("Android snapshot is unavailable"))
                        } else result.complete(AndroidSnapshot(data, frame))
                    }
                }
            } catch (error: RuntimeException) {
                result.completeExceptionally(error)
            }
        }
        return result
    }

    open override fun act(
        permit: LeasePermit,
        action: ScreenAction,
        allowed: () -> Boolean,
    ): CompletableFuture<Boolean> {
        val result = CompletableFuture<Boolean>()
        main.post {
            val service = ArteamAccessibilityService.instance
            fun stillAuthorized() = service != null && service === ArteamAccessibilityService.instance &&
                !lockScreen.isKeyguardLocked && !controlBlocked() && leases.permits(permit) && allowed()
            fun valid(): Boolean {
                if (!stillAuthorized() || service?.controlWindowAllowed() != true) return false
                if (permit.holder == LeaseHolder.AI) {
                    if (!Settings.canDrawOverlays(context)) {
                        leases.revoke()
                        return false
                    }
                    if (!overlay.ready()) return false
                }
                return stillAuthorized()
            }
            if (!valid() || service == null) {
                result.complete(false)
                return@post
            }
            if (permit.holder == LeaseHolder.HUMAN && action !is ScreenAction.Move) capture.humanInput()
            try {
                execute(service, action, permit.holder == LeaseHolder.AI, ::valid).whenComplete { ok, error ->
                    if (error != null) result.completeExceptionally(error)
                    else result.complete(ok)
                }
            } catch (error: RuntimeException) {
                result.completeExceptionally(error)
            }
        }
        return result
    }

    private fun execute(
        service: ArteamAccessibilityService,
        action: ScreenAction,
        ai: Boolean,
        allowed: () -> Boolean,
    ): CompletableFuture<Boolean> {
        val display = size()
        fun pointInBounds(p: ScreenPoint) =
            p.x >= 0 && p.y >= 0 && p.x < display.width && p.y < display.height
        fun gesture(from: ScreenPoint, to: ScreenPoint, duration: Long, kind: String): CompletableFuture<Boolean> {
            fun safe() = display == size() && (!ai || overlay.protects(from, to)) && allowed()
            require(pointInBounds(from) && pointInBounds(to)) { "Point is outside the Android surface" }
            return service.gesture(from, to, duration, ::safe).thenApply { ok ->
                if (ok && safe()) trace(kind, point = from, endPoint = to.takeIf { it != from })
                ok
            }
        }
        return when (action) {
            is ScreenAction.Click -> {
                if (action.nodeId != null) {
                    val rect = service.click(action.nodeId, allowed)
                    if (rect != null) trace("click", bounds = rect)
                    CompletableFuture.completedFuture(rect != null)
                } else {
                    val point = requireNotNull(action.point)
                    gesture(point, point, 36, "tap")
                }
            }
            is ScreenAction.Swipe -> gesture(action.from, action.to, action.durationMs, "swipe")
            is ScreenAction.Scroll -> {
                require(action.dx.isFinite() && action.dy.isFinite())
                val end = ScreenPoint(
                    (action.point.x - action.dx).coerceIn(0f, display.width - 1f),
                    (action.point.y - action.dy).coerceIn(0f, display.height - 1f),
                )
                gesture(action.point, end, 240, "scroll")
            }
            is ScreenAction.Text -> {
                val rect = service.type(action.nodeId, action.text, allowed)
                if (rect != null) trace("type", bounds = rect)
                CompletableFuture.completedFuture(rect != null)
            }
            is ScreenAction.Key -> {
                val applied = service.systemKey(action.key, allowed)
                if (applied) trace("navigate")
                CompletableFuture.completedFuture(applied)
            }
            ScreenAction.Move -> CompletableFuture.completedFuture(true)
        }
    }

    private fun trace(kind: String, bounds: ScreenBounds? = null, point: ScreenPoint? = null, endPoint: ScreenPoint? = null) {
        trail(json("surfaceId" to SCREEN_ID, "seq" to ++actionSeq,
            "timestamp" to System.currentTimeMillis(), "action" to kind, "label" to kind).apply {
            bounds?.let { put("rect", it.wire()) }
            point?.let { put("point", it.wire()) }
            endPoint?.let { put("endPoint", it.wire()) }
        })
    }
}
