package fogsong.yoke.control

import fogsong.yoke.ArteamAccessibilityService
import fogsong.yoke.core.json
import fogsong.yoke.runtime.idleThreadPool
import fogsong.yoke.surface.AiScreenCapture
import fogsong.yoke.surface.AndroidSnapshotOptions
import fogsong.yoke.surface.SCREEN_ID
import fogsong.yoke.surface.ScreenAction
import fogsong.yoke.surface.ScreenBounds
import fogsong.yoke.surface.ScreenCaptureManager
import fogsong.yoke.surface.ScreenPoint
import fogsong.yoke.surface.captureWithAccessibility
import fogsong.yoke.surface.displayMetrics

import android.app.KeyguardManager
import android.content.Context
import android.hardware.display.DisplayManager
import android.os.Handler
import android.os.PowerManager
import android.os.SystemClock
import android.provider.Settings
import android.view.Display
import android.view.ViewConfiguration
import java.util.concurrent.CompletableFuture
import org.json.JSONObject

internal open class AndroidDriver(
    private val context: Context,
    private val main: Handler,
    private val leases: ControlLeases,
    private val capture: ScreenCaptureManager,
    private val overlay: AiControlOverlayContract,
    private val controlBlocked: () -> Boolean,
    private val trail: (JSONObject) -> Unit,
    waitForProjection: (() -> Boolean) -> CompletableFuture<Unit> = { CompletableFuture.completedFuture(Unit) },
) : ComputerUse, AutoCloseable {
    private val lockScreen = context.getSystemService(KeyguardManager::class.java)
    private val power = context.getSystemService(PowerManager::class.java)
    private val displayManager = context.getSystemService(DisplayManager::class.java)
    private val apps = AndroidApps(context.packageManager)
    private val worker = idleThreadPool(1)
    private val screenCapture = AiScreenCapture(main, overlay, {
        captureWithAccessibility(ArteamAccessibilityService.instance)
    }, waitForProjection, capture::visualSnapshot)
    private var actionSeq = 0L

    fun size(): ScreenBounds = displayMetrics(context).let {
        ScreenBounds(0, 0, it.widthPixels.coerceAtLeast(1), it.heightPixels.coerceAtLeast(1))
    }

    private fun rotation() = displayManager.getDisplay(Display.DEFAULT_DISPLAY)?.rotation

    private fun unlocked() = power.isInteractive && !lockScreen.isKeyguardLocked

    fun interactive(): Boolean = unlocked() && ArteamAccessibilityService.instance != null

    override fun snapshot(options: AndroidSnapshotOptions, call: AiControlCall): CompletableFuture<AndroidSnapshot> =
        onMain { result ->
            val service = requireAiService(call)
            val display = size()
            val rotation = rotation()
            val window = service.activeWindow()
            fun readTree() = if (options.includeTree) service.snapshot() else null
            fun allowed() = !result.isDone && call.allowed() && unlocked() && service === ArteamAccessibilityService.instance
            check(allowed()) { "Android snapshot was cancelled" }
            if (!options.screenshot) {
                result.complete(encodeAndroidSnapshot(display, window?.packageName, readTree(), null, options))
            } else {
                val captured = screenCapture.capture(::allowed)
                result.whenComplete { _, _ -> if (result.isCancelled) captured.cancel(false) }
                captured.whenComplete { frame, error ->
                    if (error != null) result.completeExceptionally(error)
                    else try {
                        check(allowed() && !controlBlocked()) { "Android snapshot was cancelled" }
                        check(display == size() && rotation == rotation() && window == service.activeWindow()) {
                            "Android foreground or display geometry changed during capture. Request a new snapshot."
                        }
                        val tree = readTree()
                        worker.execute {
                            try {
                                if (allowed()) result.complete(encodeAndroidSnapshot(display, window?.packageName, tree, frame, options))
                                else result.completeExceptionally(IllegalStateException("Android snapshot was cancelled"))
                            } catch (failure: RuntimeException) {
                                result.completeExceptionally(failure)
                            } finally {
                                frame.bitmap.recycle()
                            }
                        }
                    } catch (failure: RuntimeException) {
                        frame.bitmap.recycle()
                        result.completeExceptionally(failure)
                    }
                }
            }
        }

    override fun listApps(query: String?, call: AiControlCall): CompletableFuture<JSONObject> = onMain { result ->
        requireAiService(call)
        result.complete(apps.list(query))
    }

    override fun launchApp(packageName: String?, appName: String?, call: AiControlCall): CompletableFuture<JSONObject> =
        onMain { result ->
            val service = requireAiService(call)
            val (target, launch) = apps.launch(packageName, appName)
            requireAiService(call)
            service.startActivity(launch)
            val deadline = SystemClock.uptimeMillis() + 2_000
            fun observe() {
                if (result.isDone) return
                try {
                    requireAiService(call)
                    val current = service.activeWindow()?.packageName
                    if (current == target || SystemClock.uptimeMillis() >= deadline) {
                        result.complete(json("launched" to true, "packageName" to target,
                            "foreground" to (current == target), "foregroundPackageName" to current))
                    } else main.postDelayed(::observe, 80)
                } catch (error: RuntimeException) {
                    result.completeExceptionally(error)
                }
            }
            observe()
        }

    private fun requireAiService(call: AiControlCall): ArteamAccessibilityService {
        val service = ArteamAccessibilityService.instance
        check(service != null && unlocked() && !controlBlocked() && overlay.ready() &&
            Settings.canDrawOverlays(context) && call.allowed() && leases.permits(call.permit)
        ) { "Android control was cancelled or the phone is unavailable" }
        return service
    }

    open fun act(permit: LeasePermit, action: ScreenAction, allowed: () -> Boolean): CompletableFuture<Boolean> =
        perform(permit, action, allowed) { _, _ -> }

    override fun act(action: ScreenAction, call: AiControlCall): CompletableFuture<Boolean> =
        perform(call.permit, action, call.allowed, call.showCue)

    private fun perform(
        permit: LeasePermit,
        action: ScreenAction,
        allowed: () -> Boolean,
        cue: (AiVisualTarget, Long) -> Unit,
    ): CompletableFuture<Boolean> = onMain { result ->
        val ai = permit.holder == LeaseHolder.AI
        val service = ArteamAccessibilityService.instance
        fun baseAllowed(): Boolean = service != null && service === ArteamAccessibilityService.instance &&
            !result.isDone && unlocked() && !controlBlocked() && allowed() && leases.permits(permit) &&
            (!ai || (Settings.canDrawOverlays(context) && overlay.ready()))
        val content = ai && action !is ScreenAction.Wait && (action !is ScreenAction.Key || !action.navigation)
        fun valid(): Boolean = baseAllowed() && (!content || service?.controlWindowAllowed() == true) && baseAllowed()
        if (service == null || !valid()) {
            result.complete(false)
        } else {
            if (!ai && action !is ScreenAction.Move) capture.humanInput()
            execute(service, action, ai, cue, ::valid).whenComplete { ok, error ->
                if (error != null) result.completeExceptionally(error) else result.complete(ok)
            }
        }
    }

    private fun execute(
        service: ArteamAccessibilityService,
        action: ScreenAction,
        ai: Boolean,
        cue: (AiVisualTarget, Long) -> Unit,
        allowed: () -> Boolean,
    ): CompletableFuture<Boolean> {
        val display = size()
        val rotation = rotation()
        fun pointInBounds(p: ScreenPoint) = p.x >= 0 && p.y >= 0 && p.x < display.width && p.y < display.height
        fun gesture(plan: AndroidGesture, kind: String, target: AiVisualTarget? = null): CompletableFuture<Boolean> {
            require(plan.fingers.all { pointInBounds(it.from) && pointInBounds(it.to) }) {
                "Gesture coordinates are outside the original Android screen"
            }
            val first = plan.fingers.first()
            fun safe(): Boolean {
                val protectedArea = if (ai) overlay.interactionRegion() ?: return false else null
                return display == size() && rotation == rotation() &&
                    (protectedArea == null || plan.fingers.none { it.intersects(protectedArea) }) &&
                    (!ai || service.controlWindowAllowed(plan.fingers)) && allowed()
            }
            if (!safe()) return CompletableFuture.completedFuture(false)
            if (ai) cue(target ?: if (first.from == first.to) AiVisualTarget.Point(first.from)
                else AiVisualTarget.Path(first.from, first.to), plan.totalMs)
            return service.gesture(plan, ::safe).thenApply { ok ->
                if (ai && ok && allowed()) trace(kind, point = first.from, endPoint = first.to.takeIf { it != first.from })
                ok
            }
        }
        fun slide(from: ScreenPoint, to: ScreenPoint, duration: Long, kind: String, hold: Long = 0) =
            gesture(AndroidGesture(listOf(FingerPath(from, to)), duration, hold), kind)
        fun target(rect: ScreenBounds) { if (ai) cue(AiVisualTarget.Bounds(rect), 450) }
        return when (action) {
            is ScreenAction.Click -> if (action.nodeId == null) {
                gesture(AndroidGesture.tap(requireNotNull(action.point)), "tap")
            } else {
                val rect = service.click(action.nodeId, ::target, allowed)
                if (ai && rect != null) trace("click", bounds = rect)
                if (ai) check(rect != null) { "Node is stale or its click was refused. Request a new snapshot or use tap." }
                CompletableFuture.completedFuture(rect != null)
            }
            is ScreenAction.DoubleTap -> gesture(AndroidGesture.tap(action.point, doubleTap = true), "double_tap")
            is ScreenAction.LongPress -> slide(action.point, action.point,
                maxOf(action.durationMs, ViewConfiguration.getLongPressTimeout() + 50L), "long_press")
            is ScreenAction.Swipe -> slide(action.from, action.to, action.durationMs, "swipe")
            is ScreenAction.Drag -> slide(action.from, action.to, action.durationMs, "drag", action.holdMs)
            is ScreenAction.Pinch -> gesture(AndroidGesture.pinch(action), "pinch",
                AiVisualTarget.Pinch(action.center, action.startSpan, action.endSpan))
            is ScreenAction.Scroll -> {
                val end = ScreenPoint(
                    (action.point.x - action.dx).coerceIn(0f, display.width - 1f),
                    (action.point.y - action.dy).coerceIn(0f, display.height - 1f),
                )
                if (action.point == end) CompletableFuture.completedFuture(false)
                else slide(action.point, end, 240, "scroll")
            }
            is ScreenAction.Text -> {
                val window = service.activeWindow()
                fun inputAllowed() = window == service.activeWindow() && allowed()
                fun type() = service.type(action, ai, ::target, ::inputAllowed).thenApply { rect ->
                    if (ai && rect != null) trace("type", bounds = rect)
                    if (ai) check(rect != null) {
                        if (action.nodeId == null) "Android could not enter text in the focused field"
                        else "Node is stale or refused text. Use a fresh nodeId or tap the field by coordinates."
                    }
                    rect != null
                }
                val point = action.point
                if (point == null) type()
                else {
                    val priorFocus = service.inputFocusBounds()
                    gesture(AndroidGesture.tap(point), "tap").thenCompose { tapped ->
                        if (!tapped) CompletableFuture.completedFuture(false)
                        else waitUntil(480, ::inputAllowed) {
                            val current = service.inputFocusBounds()
                            current != null && (current != priorFocus || current.contains(point))
                        }.thenCompose { focused ->
                            check(focused) { "Android did not focus an editable field at x/y" }
                            type()
                        }
                    }
                }
            }
            is ScreenAction.Key -> {
                val applied = service.systemKey(action.key, allowed)
                if (ai && applied) trace("navigate")
                CompletableFuture.completedFuture(applied)
            }
            is ScreenAction.Wait -> {
                val end = SystemClock.uptimeMillis() + action.durationMs
                waitUntil(action.durationMs, allowed) { SystemClock.uptimeMillis() >= end }
            }
            ScreenAction.Move -> CompletableFuture.completedFuture(true)
        }
    }

    private fun waitUntil(duration: Long, allowed: () -> Boolean, ready: () -> Boolean): CompletableFuture<Boolean> {
        val result = CompletableFuture<Boolean>()
        val end = SystemClock.uptimeMillis() + duration
        fun poll() {
            try {
                val remaining = end - SystemClock.uptimeMillis()
                when {
                    !allowed() -> result.complete(false)
                    ready() -> result.complete(true)
                    remaining <= 0 -> result.complete(false)
                    else -> main.postDelayed(::poll, minOf(remaining, 30))
                }
            } catch (error: RuntimeException) {
                result.completeExceptionally(error)
            }
        }
        poll()
        return result
    }

    private fun <T> onMain(block: (CompletableFuture<T>) -> Unit): CompletableFuture<T> {
        val result = CompletableFuture<T>()
        main.post {
            if (!result.isDone) try {
                block(result)
            } catch (error: RuntimeException) {
                result.completeExceptionally(error)
            }
        }
        return result
    }

    private fun trace(kind: String, bounds: ScreenBounds? = null, point: ScreenPoint? = null, endPoint: ScreenPoint? = null) {
        trail(json("surfaceId" to SCREEN_ID, "seq" to ++actionSeq,
            "timestamp" to System.currentTimeMillis(), "action" to kind, "label" to kind).apply {
            bounds?.let { put("rect", it.wire()) }
            point?.let { put("point", it.wire()) }
            endPoint?.let { put("endPoint", it.wire()) }
        })
    }

    override fun close() = worker.shutdown()
}
