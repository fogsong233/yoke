package fogsong.yoke.control

import fogsong.yoke.ArteamAccessibilityService
import fogsong.yoke.core.json
import fogsong.yoke.core.string
import fogsong.yoke.surface.AndroidSnapshotOptions
import fogsong.yoke.surface.ScreenAction
import fogsong.yoke.surface.ScreenCaptureManager
import fogsong.yoke.surface.ScreenPoint

import android.accessibilityservice.AccessibilityService
import android.content.ClipboardManager
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.ApplicationInfo
import android.content.pm.ResolveInfo
import android.graphics.Rect
import android.os.Handler
import android.os.Looper
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import java.util.concurrent.TimeUnit
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.shadow.api.Shadow
import org.robolectric.shadows.ShadowAccessibilityService
import org.robolectric.shadows.ShadowSettings
import org.robolectric.util.ReflectionHelpers

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], manifest = Config.NONE, shadows = [ControlDispatchTest.ControlServiceShadow::class])
@Suppress("DEPRECATION")
class ControlDispatchTest {
    @Implements(AccessibilityService::class)
    class ControlServiceShadow : ShadowAccessibilityService() {
        var root: AccessibilityNodeInfo? = null
        var focus: AccessibilityNodeInfo? = null
        var onRoot: () -> Unit = {}
        var onFocus: () -> Unit = {}

        @Implementation fun getRootInActiveWindow(): AccessibilityNodeInfo? {
            onRoot()
            return root?.let(AccessibilityNodeInfo::obtain)
        }

        @Implementation fun findFocus(focusType: Int): AccessibilityNodeInfo? {
            onFocus()
            return focus?.let {
                shadowOf(it).performedActions // Initialize the action log shared by Robolectric's copies.
                AccessibilityNodeInfo.obtain(it)
            }
        }
    }

    @Test fun stopsAStationarySwipeAtTheFirstSegmentAfterRevocation() {
        val controller = Robolectric.buildService(ArteamAccessibilityService::class.java).create()
        try {
            val service = controller.get()
            val shadow = Shadow.extract<ControlServiceShadow>(service)
            shadow.setCanDispatchGestures(true)
            var allowed = true
            val point = ScreenPoint(40f, 50f)
            val result = service.gesture(AndroidGesture(listOf(FingerPath(point)), 2_000)) { allowed }
            val first = shadow.gesturesDispatched.single()
            assertEquals(50L, first.description().getStroke(0).duration)
            assertTrue(first.description().getStroke(0).willContinue())

            allowed = false
            first.callback().onCompleted(first.description())
            val released = shadow.gesturesDispatched.last()
            assertEquals(2, shadow.gesturesDispatched.size)
            assertEquals(1L, released.description().getStroke(0).duration)
            assertFalse(released.description().getStroke(0).willContinue())
            released.callback().onCompleted(released.description())
            assertFalse(result.get(1, TimeUnit.SECONDS))
        } finally {
            controller.destroy()
        }
    }

    @Test fun rechecksConnectionAfterResolvingTheFocusedNode() = withDriver { driver, shadow, permit ->
        val field = AccessibilityNodeInfo.obtain().apply {
            isEnabled = true
            isEditable = true
            text = "existing"
        }
        shadow.focus = field
        var connected = true
        shadow.onFocus = { connected = false }
        shadowOf(field).setOnPerformActionListener { _, _ -> true }

        val result = driver.act(permit, ScreenAction.Text(null, "side effect")) { connected }
        shadowOf(Looper.getMainLooper()).idle()

        assertFalse(result.get(1, TimeUnit.SECONDS))
        assertTrue(shadowOf(field).performedActions.isEmpty())
    }

    @Test fun rechecksConnectionAfterResolvingTheWindowBeforeContentAction() = withAiDriver { driver, _, shadow, call, _ ->
        var connected = true
        shadow.onRoot = { connected = false }
        shadow.setCanDispatchGestures(true)
        val result = driver.act(ScreenAction.Click(null, ScreenPoint(100f, 200f)), call.copy(allowed = { connected }))
        shadowOf(Looper.getMainLooper()).idle()

        assertFalse(result.get(1, TimeUnit.SECONDS))
        assertTrue(shadow.gesturesDispatched.isEmpty())
    }

    @Test fun humanTakeControlOperatesEntireScreenIncludingYokeSystemUiAndSettings() =
        withService(LeaseHolder.HUMAN, TestAiOverlay()) { driver, service, shadow, permit ->
            val looper = shadowOf(Looper.getMainLooper())
            shadow.setCanDispatchGestures(true)
            for (pkg in listOf(
                service.packageName,
                "com.android.systemui",
                "com.android.settings",
                "com.google.android.permissioncontroller",
            )) {
                shadow.root!!.packageName = pkg
                val beforeGestures = shadow.gesturesDispatched.size
                val tap = driver.act(permit, ScreenAction.Click(null, ScreenPoint(120f, 220f))) { true }
                looper.idle()
                val dispatched = shadow.gesturesDispatched.last()
                assertEquals(beforeGestures + 1, shadow.gesturesDispatched.size)
                dispatched.callback().onCompleted(dispatched.description())
                assertTrue("Human tap must succeed on $pkg", tap.get(1, TimeUnit.SECONDS))

                val beforeKeys = shadow.globalActionsPerformed.size
                val home = driver.act(permit, ScreenAction.Key("home")) { true }
                looper.idle()
                assertTrue("Human Home key must succeed on $pkg", home.get(1, TimeUnit.SECONDS))
                assertEquals(beforeKeys + 1, shadow.globalActionsPerformed.size)
                assertEquals(AccessibilityService.GLOBAL_ACTION_HOME, shadow.globalActionsPerformed.last())
            }
        }

    @Test fun skipsSelectionIfControlIsRevokedDuringTextDispatch() = withDriver { driver, shadow, permit ->
        val field = AccessibilityNodeInfo.obtain().apply {
            isEnabled = true
            isEditable = true
            text = "existing"
        }
        shadow.focus = field
        var connected = true
        shadowOf(field).setOnPerformActionListener { _, _ ->
            connected = false
            true
        }

        val result = driver.act(permit, ScreenAction.Text(null, "change")) { connected }
        shadowOf(Looper.getMainLooper()).idle()

        assertTrue(result.get(1, TimeUnit.SECONDS))
        assertEquals(listOf(AccessibilityNodeInfo.ACTION_SET_TEXT), shadowOf(field).performedActions)
    }

    @Test fun aiCanLeaveYokeAndInspectItsScreenWhileOwnContentAndPermissionDialogsStayProtected() =
        withAiDriver { driver, service, shadow, call, _ ->
            shadow.root!!.packageName = service.packageName
            val observe = driver.snapshot(AndroidSnapshotOptions(screenshot = false), call)
            val keys = listOf("Home", "Recents", "Notifications", "QuickSettings")
            val dispatched = keys.map { driver.act(ScreenAction.Key(it), call) }
            val tap = driver.act(ScreenAction.Click(null, ScreenPoint(100f, 200f)), call)
            shadowOf(Looper.getMainLooper()).idle()
            assertEquals(service.packageName, observe.get().tree.string("packageName"))
            dispatched.forEach { assertTrue(it.get()) }
            assertFalse(tap.get())
            assertEquals(listOf(
                AccessibilityService.GLOBAL_ACTION_HOME, AccessibilityService.GLOBAL_ACTION_RECENTS,
                AccessibilityService.GLOBAL_ACTION_NOTIFICATIONS, AccessibilityService.GLOBAL_ACTION_QUICK_SETTINGS,
            ), shadow.globalActionsPerformed)
            for (owner in listOf("com.android.settings", "com.google.android.permissioncontroller", "com.android.packageinstaller")) {
                shadow.root!!.packageName = owner
                val action = driver.act(ScreenAction.Text(null, "Grant"), call)
                shadowOf(Looper.getMainLooper()).idle()
                assertFalse(action.get())
            }
            assertTrue(shadow.gesturesDispatched.isEmpty())
        }

    @Test fun launchesAnUnambiguousAppFromYokeAndFiltersTheLauncherCatalog() = withAiDriver { driver, service, shadow, call, _ ->
        shadow.root!!.packageName = service.packageName
        val packages = shadowOf(service.packageManager)
        val launcher = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
        fun register(name: String, label: String) {
            val app = ApplicationInfo().apply { packageName = name; enabled = true }
            val resolved = ResolveInfo().apply {
                activityInfo = ActivityInfo().apply {
                    applicationInfo = app; packageName = name; this.name = "$name.Main"; enabled = true; exported = true
                }
                nonLocalizedLabel = label
            }
            packages.addResolveInfoForIntent(launcher, resolved)
            packages.addResolveInfoForIntent(Intent(launcher).setPackage(name), resolved)
        }
        register("test.maps", "City Maps")
        register("test.transit", "City Transit")
        val looper = shadowOf(Looper.getMainLooper())
        val listed = driver.listApps("maps", call)
        val ambiguous = driver.launchApp(null, "City", call)
        looper.idle()
        assertEquals("test.maps", listed.get().getJSONArray("apps").getJSONObject(0).string("packageName"))
        assertTrue(ambiguous.isCompletedExceptionally)
        val opened = driver.launchApp(null, "City Maps", call)
        looper.idle()
        val launch = requireNotNull(shadow.nextStartedActivity)
        assertEquals("test.maps", launch.component?.packageName)
        assertTrue(launch.flags and Intent.FLAG_ACTIVITY_NEW_TASK != 0)
        assertFalse(opened.isDone)
        shadow.root!!.packageName = "test.maps"
        looper.idleFor(80, TimeUnit.MILLISECONDS)
        assertTrue(opened.get().getBoolean("foreground"))
    }

    @Test fun aNodeIdSurvivesOverlayWindowChangesAndExpiresWhenTheActiveWindowChanges() =
        withAiDriver { driver, service, shadow, call, _ ->
            var clicks = 0
            val root = shadow.root!!.apply {
                isEnabled = true
                isVisibleToUser = true
                isClickable = true
                setBoundsInScreen(Rect(80, 150, 200, 360))
            }
            shadowOf(root).setRefreshReturnValue(true)
            shadowOf(root).setOnPerformActionListener { code, _ ->
                if (code == AccessibilityNodeInfo.ACTION_CLICK) clicks++
                true
            }
            service.observeControl(true)
            val looper = shadowOf(Looper.getMainLooper())
            val snapshot = driver.snapshot(AndroidSnapshotOptions(screenshot = false), call)
            looper.idle()
            val id = snapshot.get().tree.getJSONArray("nodes").getJSONObject(0).getString("nodeId")
            val windowsChanged = AccessibilityEvent.obtain(AccessibilityEvent.TYPE_WINDOWS_CHANGED)
            service.onAccessibilityEvent(windowsChanged)
            val click = driver.act(ScreenAction.Click(id, null), call)
            looper.idle()
            assertTrue(click.get())
            assertEquals(1, clicks)

            root.packageName = "com.example.different"
            service.onAccessibilityEvent(windowsChanged)
            val stale = driver.act(ScreenAction.Click(id, null), call)
            looper.idle()
            val reason = assertThrows(java.util.concurrent.ExecutionException::class.java) { stale.get() }.cause?.message
            assertTrue(reason.orEmpty().contains("use tap"))
            assertEquals(1, clicks)
            windowsChanged.recycle()
        }

    @Test
    @GraphicsMode(GraphicsMode.Mode.NATIVE)
    fun dispatchesTapDoubleTapLongPressSwipeDragScrollAndTwoConcurrentPinchFingers() =
        withAiDriver { driver, _, shadow, call, _ ->
            val looper = shadowOf(Looper.getMainLooper())
            shadow.setCanDispatchGestures(true)
            val a = ScreenPoint(105f, 150f)
            val b = ScreenPoint(205f, 205f)
            fun drive(action: ScreenAction): List<android.accessibilityservice.GestureDescription> {
                var index = shadow.gesturesDispatched.size
                val sent = mutableListOf<android.accessibilityservice.GestureDescription>()
                val done = driver.act(action, call)
                looper.idle()
                repeat(90) {
                    if (done.isDone) {
                        assertTrue(done.get())
                        return sent
                    }
                    val next = shadow.gesturesDispatched.getOrNull(index)
                    if (next == null) looper.idleFor(70, TimeUnit.MILLISECONDS)
                    else {
                        index++
                        sent.add(next.description())
                        next.callback().onCompleted(next.description())
                        looper.idle()
                    }
                }
                error("Gesture did not finish")
            }
            assertEquals(36L, drive(ScreenAction.Click(null, a)).single().getStroke(0).duration)
            assertEquals(2, drive(ScreenAction.DoubleTap(a)).size)
            val press = drive(ScreenAction.LongPress(a, 700))
            assertEquals(700L, press.sumOf { it.getStroke(0).duration })
            assertTrue(press.dropLast(1).all { it.getStroke(0).willContinue() })
            assertEquals(150L, drive(ScreenAction.Swipe(a, b, 150)).sumOf { it.getStroke(0).duration })
            val drag = drive(ScreenAction.Drag(a, b, 100, 200))
            assertEquals(300L, drag.sumOf { it.getStroke(0).duration })
            assertEquals(0f, android.graphics.PathMeasure(drag.first().getStroke(0).path, false).length, 0.001f)
            assertTrue(android.graphics.PathMeasure(drag.last().getStroke(0).path, false).length > 0)
            assertEquals(240L, drive(ScreenAction.Scroll(a, 0f, -100f)).sumOf { it.getStroke(0).duration })
            val pinch = drive(ScreenAction.Pinch(b, 40f, 140f, 200))
            assertTrue(pinch.all { it.strokeCount == 2 && it.getStroke(0).startTime == it.getStroke(1).startTime })
            val left = FloatArray(2)
            val right = FloatArray(2)
            android.graphics.PathMeasure(pinch.first().getStroke(0).path, false).getPosTan(0f, left, null)
            android.graphics.PathMeasure(pinch.first().getStroke(1).path, false).getPosTan(0f, right, null)
            assertEquals(40f, right[0] - left[0], 0.001f)
        }

    @Test fun stopRegionBlocksGesturePathsAndWaitChecksCancellation() = withAiDriver { driver, _, shadow, call, overlay ->
        val looper = shadowOf(Looper.getMainLooper())
        overlay.updateAnchor(60, 100)
        shadow.setCanDispatchGestures(true)
        val blocked = driver.act(ScreenAction.Swipe(ScreenPoint(30f, 110f), ScreenPoint(140f, 110f), 300), call)
        looper.idle()
        assertFalse(blocked.get())
        assertTrue(shadow.gesturesDispatched.isEmpty())
        var active = true
        val wait = ScreenAction.parse(json("action" to "wait", "durationMs" to 99_999), human = false) as ScreenAction.Wait
        assertEquals(5_000L, wait.durationMs)
        val waiting = driver.act(wait, call.copy(allowed = { active }))
        looper.idle()
        assertFalse(waiting.isDone)
        active = false
        looper.idleFor(31, TimeUnit.MILLISECONDS)
        assertFalse(waiting.get())
    }

    @Test fun typeByCoordinatesFocusesTheFieldAndFallsBackToPasteAndEnter() = withAiDriver { driver, service, shadow, call, _ ->
        val looper = shadowOf(Looper.getMainLooper())
        val clipboard = service.getSystemService(ClipboardManager::class.java)
        clipboard.setPrimaryClip(android.content.ClipData.newPlainText("previous", "original clip"))
        shadow.setCanDispatchGestures(true)
        val action = ScreenAction.Text(null, "new text", ScreenPoint(200f, 200f), clear = true, submit = true)
        val result = driver.act(action, call)
        looper.idle()
        val tap = shadow.gesturesDispatched.single()
        val field = AccessibilityNodeInfo.obtain().apply {
            isEnabled = true
            isEditable = true
            isFocused = true
            text = "existing"
            setBoundsInScreen(Rect(100, 160, 400, 240))
        }
        val performed = mutableListOf<Int>()
        shadowOf(field).setOnPerformActionListener { code, args ->
            performed.add(code)
            when (code) {
                AccessibilityNodeInfo.ACTION_SET_TEXT -> false
                AccessibilityNodeInfo.ACTION_SET_SELECTION -> {
                    assertEquals(0, args!!.getInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_START_INT))
                    assertEquals(8, args.getInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_END_INT))
                    true
                }
                AccessibilityNodeInfo.ACTION_PASTE -> {
                    assertEquals("new text", clipboard.primaryClip!!.getItemAt(0).text.toString())
                    true
                }
                AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.id -> true
                else -> false
            }
        }
        shadow.focus = field
        tap.callback().onCompleted(tap.description())
        assertFalse(result.isDone)
        looper.idleFor(121, TimeUnit.MILLISECONDS)
        assertTrue(result.get())
        assertEquals("original clip", clipboard.primaryClip!!.getItemAt(0).text.toString())
        assertEquals(listOf(AccessibilityNodeInfo.ACTION_SET_TEXT, AccessibilityNodeInfo.ACTION_SET_SELECTION,
            AccessibilityNodeInfo.ACTION_PASTE, AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.id), performed)
    }

    @Test fun pasteCleanupDoesNotOverwriteANewerUserClip() {
        val service = Robolectric.buildService(ArteamAccessibilityService::class.java).create()
        try {
            val clipboard = service.get().getSystemService(ClipboardManager::class.java)
            clipboard.setPrimaryClip(android.content.ClipData.newPlainText("previous", "old"))
            val main = Handler(Looper.getMainLooper())
            val pending = pasteThroughClipboard(clipboard, main, "AI input") { true }
            clipboard.setPrimaryClip(android.content.ClipData.newPlainText("user", "new"))
            shadowOf(main.looper).idleFor(121, TimeUnit.MILLISECONDS)
            assertTrue(pending.get())
            assertEquals("new", clipboard.primaryClip!!.getItemAt(0).text.toString())
        } finally {
            service.destroy()
        }
    }

    private fun withAiDriver(block: (AndroidDriver, ArteamAccessibilityService, ControlServiceShadow, AiControlCall, TestAiOverlay) -> Unit) {
        ShadowSettings.setCanDrawOverlays(true)
        try {
            val overlay = TestAiOverlay().apply { show() }
            withService(LeaseHolder.AI, overlay) { driver, service, shadow, permit ->
                block(driver, service, shadow, AiControlCall(permit, { true }) { _, _ -> }, overlay)
            }
        } finally {
            ShadowSettings.setCanDrawOverlays(false)
        }
    }

    private fun withDriver(block: (AndroidDriver, ControlServiceShadow, LeasePermit) -> Unit) =
        withService(LeaseHolder.HUMAN, TestAiOverlay()) { driver, _, shadow, permit -> block(driver, shadow, permit) }

    private fun withService(
        holder: LeaseHolder, overlay: AiControlOverlayContract,
        block: (AndroidDriver, ArteamAccessibilityService, ControlServiceShadow, LeasePermit) -> Unit,
    ) {
        val controller = Robolectric.buildService(ArteamAccessibilityService::class.java).create()
        val service = controller.get()
        val capture = ScreenCaptureManager(service, { _, _ -> }, { _, _ -> })
        try {
            ReflectionHelpers.callInstanceMethod<Unit>(service, "onServiceConnected")
            val shadow = Shadow.extract<ControlServiceShadow>(service).apply {
                root = AccessibilityNodeInfo.obtain().apply { packageName = "com.example.screen" }
            }
            val leases = ControlLeases({ 0L })
            val permit = leases.grant("page", holder, null, 10_000).permit
            val driver = AndroidDriver(service, Handler(Looper.getMainLooper()), leases, capture,
                overlay, { false }, {})
            driver.use { block(it, service, shadow, permit) }
        } finally {
            capture.close()
            controller.destroy()
        }
    }
}
