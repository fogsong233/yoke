package fogsong.yoke.surface

import fogsong.yoke.control.AiControlOverlayContract
import fogsong.yoke.control.AiControlCall
import fogsong.yoke.control.AndroidDriver
import fogsong.yoke.control.ControlLease
import fogsong.yoke.control.ControlLeases
import fogsong.yoke.control.LeaseHolder
import fogsong.yoke.control.LeasePermit
import fogsong.yoke.core.CenterCall
import fogsong.yoke.core.CenterConnection
import fogsong.yoke.core.CenterReply
import fogsong.yoke.core.integer
import fogsong.yoke.core.json
import fogsong.yoke.core.requiredString
import fogsong.yoke.core.string
import fogsong.yoke.runtime.stream

import android.os.Handler
import android.os.SystemClock
import java.util.UUID
import org.json.JSONObject

internal data class CenterLeaseOffer(val id: String, val holder: LeaseHolder, val workspace: String?, val ttl: Long, val delegated: Boolean = false) {
    companion object {
        fun read(request: JSONObject, now: Long): CenterLeaseOffer {
            val ask = requireNotNull(request.optJSONObject("lease"))
            val id = ask.requiredString("leaseId")
            val holder = LeaseHolder.parse(request.requiredString("holder"))
            val workspace = request.string("workspaceId")
            require(holder != LeaseHolder.AI || workspace != null) { "Remote AI control requires a workspace" }
            require(workspace == null || (workspace.length in 1..256 && workspace.none(Char::isWhitespace)))
            val ttl = requireNotNull(request.integer("ttlMs"))
            val start = requireNotNull(ask.integer("grantedAt")).also { require(it in 0..now + 30_000) }
            val ends = requireNotNull(ask.integer("expiresAt"))
            require(ttl in 1..ControlLeases.MAX_TTL_MS && ends - start == ttl && ends > now &&
                ask.string("holder") == holder.wire && ask.string("workspaceId") == workspace
            ) { "Invalid or expired Center control lease" }
            return CenterLeaseOffer(id, holder, workspace, minOf(ttl, ends - now), ask.has("runId"))
        }
    }
}

internal class RemoteSurface(
    private val main: Handler,
    private val center: CenterConnection,
    private val hostId: () -> String,
    private val screen: () -> JSONObject,
    private val geometry: () -> Long,
    private val sharing: () -> Boolean,
    private val foreground: () -> Boolean,
    private val canOffer: () -> Boolean,
    private val capture: ScreenCaptureManager,
    private val driver: AndroidDriver,
    private val overlay: AiControlOverlayContract,
    private val leases: ControlLeases,
    private val consentPrompt: (String, CenterLeaseOffer) -> Boolean,
    private val dismissConsent: () -> Unit,
    private val frame: (ScreenFrame, String?) -> SurfaceViewer.Delivery,
    private val onWatchChanged: (Boolean) -> Unit = {},
    private val onProjectionNeeded: () -> Unit = {},
    private val onConsentChanged: () -> Unit = {},
    private val trustCenterControl: () -> Boolean = { false },
    private val onPeersBound: (List<PeerBinding>) -> Unit = {},
    private val onPeerReceipt: (PeerBinding, JSONObject) -> Unit = { _, _ -> },
    private val elapsed: () -> Long = SystemClock::elapsedRealtime,
    private val wallClock: () -> Long = System::currentTimeMillis,
) {
    private class Link {
        val owner = "center:${UUID.randomUUID()}"
        val viewer = SurfaceViewer()
        val offers = mutableSetOf<String>()
        @Volatile var open = true
        @Volatile var peerBindings: Set<PeerBinding> = emptySet()
        var lastSnapshot: Long? = null
        var inputs = 0
    }

    private data class Pending(
        val token: String, val link: Link, val offer: CenterLeaseOffer, val received: Long,
        val disconnectOnDeny: Boolean, val reply: CenterReply,
    )

    private class Approved(val id: String, val permit: LeasePermit, val delegated: Boolean = false) {
        val order = OrderedInput()
    }

    @Volatile private var link: Link? = null
    private var lastSurface: String? = null
    private var pending: Pending? = null
    @Volatile private var approved: Approved? = null
    private val expire = Runnable { cancelConsent("Android control confirmation expired", reset = true) }
    val waitingForConsent get() = pending != null
    val pendingLeaseId get() = pending?.offer?.id
    val isWatching: Boolean get() = link?.viewer?.watch != null
    val sessionOwner: String get() = requireNotNull(link?.owner) { "Center surface disconnected" }

    fun permitForTurn(workspace: String): LeasePermit? {
        val current = link?.takeIf { it.open && center.isLinkAlive } ?: return null
        return leases.forTurn(current.owner, workspace)?.takeIf { it == approved?.takeUnless { a -> a.delegated }?.permit }
    }

    /**
     * Called synchronously from OkHttp's onClosing/onFailure callback to immediately block
     * any already-queued remote human input before main-looper teardown executes.
     */
    fun markDisconnected() {
        link?.open = false
    }

    fun connected() {
        disconnect()
        link = Link()
        register()
    }

    fun disconnect() {
        val old = link ?: return
        link = null
        old.open = false
        old.peerBindings = emptySet()
        onPeersBound(emptyList())
        val wasWatching = old.viewer.watch != null
        old.viewer.select(null)
        lastSurface = null
        cancelConsent("Center disconnected", reset = false)
        removePermit()
        capture.unwatch(old.owner)
        if (wasWatching) onWatchChanged(false)
    }

    fun register() {
        if (link == null) return
        val registration = json("type" to "surface_register", "surface" to screen().put("agentControl", true), "geometryEpoch" to geometry())
        val text = registration.toString()
        if (lastSurface == text) return
        lastSurface = text
        center.notify("surface_register", registration)
    }

    fun handle(call: CenterCall, request: JSONObject, reply: CenterReply) {
        val active = requireNotNull(link) { "Center surface disconnected" }
        val method = call.method
        require(request.string("hostId") == hostId() && request.string("surfaceId") == SCREEN_ID &&
            (request.string("type") == null || request.string("type") == method)) { "Unknown Android surface" }
        when (method) {
            "surface_watch" -> {
                val tier = SurfaceTier.parse(request.requiredString("tier"))
                val bindings = PeerBinding.parseList(request.optJSONArray("peers"))
                active.peerBindings = bindings.toSet()
                onPeersBound(bindings)
                active.viewer.select(tier, refresh = true)
                capture.watch(active.owner, tier, refresh = true)
                onWatchChanged(true)
                if (!sharing()) onProjectionNeeded()
                reply(null, null)
            }
            "surface_unwatch" -> {
                active.peerBindings = emptySet()
                onPeersBound(emptyList())
                active.viewer.select(null)
                capture.unwatch(active.owner)
                if (pending?.offer?.holder == LeaseHolder.HUMAN) cancelConsent("Surface watch ended", reset = true)
                approved?.takeIf { it.permit.holder == LeaseHolder.HUMAN }?.let {
                    removePermit()
                    endLease(it.id)
                }
                onWatchChanged(false)
                reply(null, null)
            }
            "surface_lease_grant" -> runCatching {
                val received = elapsed()
                offer(active, CenterLeaseOffer.read(request, wallClock()), received, call.id == null, reply)
            }.onFailure { error ->
                val reason = (error as? IllegalStateException)?.message
                    ?: (error as? IllegalArgumentException)?.message
                    ?: "Android control requires confirmation on the phone"
                reply(null, reason)
                if (call.id == null) center.resetControl()
            }
            "surface_lease_revoke" -> {
                val id = request.requiredString("leaseId")
                if (pending?.offer?.id == id) cancelConsent("Center revoked control", reset = false)
                if (approved?.id == id) removePermit()
                reply(null, null)
            }
            "surface_human_input" -> input(active, request, reply)
            "surface_agent" -> agent(active, request, reply)
            "surface_snapshot" -> snapshot(active, request, reply)
            else -> throw IllegalArgumentException("Unknown Android surface request")
        }
    }

    private fun offer(active: Link, offer: CenterLeaseOffer, received: Long, disconnectOnDeny: Boolean, reply: CenterReply) {
        if (approved?.id == offer.id) {
            reply(null, null)
            return
        }
        val autoGrantHuman = offer.holder == LeaseHolder.HUMAN && trustCenterControl()
        check(pending == null && approved == null) { "A control request is already active" }
        check(canOffer()) { "Enable Android accessibility before granting control" }
        check(autoGrantHuman || foreground()) { "Android control requires confirmation on the phone" }
        check(offer.id !in active.offers && active.offers.size < 1_024) { "Invalid or expired Center control lease" }
        if (offer.holder == LeaseHolder.HUMAN) {
            check(active.viewer.watch != null && sharing()) { "Screen sharing must be active before taking control" }
        }
        if (autoGrantHuman) {
            check(driver.interactive()) { "Enable Android accessibility before granting control" }
            val remaining = offer.ttl - (elapsed() - received)
            check(remaining > 0) { "Invalid or expired Center control lease" }
            active.offers.add(offer.id)
            val granted = leases.grant(active.owner, offer.holder, offer.workspace, remaining).permit
            approved = Approved(offer.id, granted, offer.delegated)
            reply(null, null)
            return
        }
        active.offers.add(offer.id)
        val token = UUID.randomUUID().toString()
        check(consentPrompt(token, offer))
        // Deduct time spent before and during notification display from the lease TTL.
        val spent = elapsed() - received
        val remaining = offer.ttl - spent
        if (spent >= 30_000 || remaining <= 0) {
            dismissConsent()
            throw IllegalStateException("Android control confirmation expired")
        }
        pending = Pending(token, active, offer, received, disconnectOnDeny, reply)
        main.postDelayed(expire, minOf(remaining, 30_000 - spent))
        onConsentChanged()
    }

    fun confirm(token: String?, allowed: Boolean) {
        val item = pending?.takeIf { token == it.token } ?: return
        if (!allowed) {
            cancelConsent("Android control was declined", reset = true)
            return
        }
        clearPrompt()
        val elapsedMs = elapsed() - item.received
        val offer = item.offer
        val ttl = offer.ttl - elapsedMs
        val granted = runCatching {
            check(item.link === link && item.link.open && elapsedMs < 30_000 && ttl > 0 && driver.interactive() && canOffer())
            if (offer.holder == LeaseHolder.HUMAN) check(item.link.viewer.watch != null && sharing())
            leases.grant(item.link.owner, offer.holder, offer.workspace, ttl) {
                if (offer.holder == LeaseHolder.AI) check(overlay.show())
            }.permit
        }.getOrNull()
        if (granted == null) {
            item.reply(null, "Android control confirmation expired")
            if (item.disconnectOnDeny) endLease(item.offer.id)
        } else {
            approved = Approved(offer.id, granted, offer.delegated)
            item.reply(null, null)
        }
    }

    fun leaseChanged(lease: ControlLease?) {
        val previous = approved ?: return
        if (lease?.permit == previous.permit) return
        approved = null
        previous.order.close()
        endLease(previous.id)
    }

    private fun endLease(id: String) {
        val source = link ?: return
        fun valid() = link === source && source.open
        val target = json("hostId" to hostId(), "surfaceId" to SCREEN_ID, "leaseId" to id)
        center.call("surface_lease_ended", target, ::valid).whenComplete { result, _ ->
            // Older Centers do not implement targeted revocation. Fail closed.
            if (result != "ok") main.post { if (valid()) center.resetControl() }
        }
    }

    fun clearCapture() {
        link?.viewer?.clearPending()
        if (pending?.offer?.holder == LeaseHolder.HUMAN) cancelConsent("Android screen sharing ended", reset = true)
    }

    fun cancelConsent(reason: String, reset: Boolean) {
        val item = pending ?: return
        clearPrompt()
        item.reply(null, reason)
        if (reset && item.disconnectOnDeny) endLease(item.offer.id)
    }

    private fun clearPrompt() {
        pending = null
        main.removeCallbacks(expire)
        dismissConsent()
        onConsentChanged()
    }

    private fun removePermit() {
        val current = approved ?: return
        val permit = current.permit
        approved = null
        current.order.close()
        leases.revoke(permit.owner, permit.leaseId)
    }

    fun handlePeerInput(binding: PeerBinding, request: JSONObject) {
        val current = link?.takeIf { it.open && center.isLinkAlive } ?: return
        if (binding !in current.peerBindings) return
        main.post {
            val active = link?.takeIf { it === current && it.open && center.isLinkAlive } ?: return@post
            if (binding !in active.peerBindings) return@post
            runCatching {
                require(request.string("type") == "surface_human_input" &&
                    request.string("hostId") == hostId() &&
                    request.string("surfaceId") == SCREEN_ID)
                dispatchHumanInput(
                    active,
                    request,
                    extraLive = { binding in active.peerBindings && center.isLinkAlive },
                    peerBinding = binding,
                ) { _, _ -> }
            }
        }
    }

    private fun input(active: Link, request: JSONObject, reply: CenterReply) {
        dispatchHumanInput(active, request, extraLive = { true }, reply = reply)
    }

    private fun dispatchHumanInput(
        active: Link,
        request: JSONObject,
        extraLive: () -> Boolean,
        peerBinding: PeerBinding? = null,
        reply: CenterReply,
    ) {
        val current = requireNotNull(approved?.takeIf { it.id == request.string("leaseId") })
        val permit = current.permit
        val watch = active.viewer.watch
        require(active.open && extraLive() && permit.owner == active.owner &&
            permit.holder == LeaseHolder.HUMAN && leases.permits(permit) && watch != null && sharing())
        current.order.dispatch(request, geometry, { packet, status ->
            if (approved === current && link === active && active.open) {
                peerBinding?.let { onPeerReceipt(it, packet) }
                center.notify("surface_input_receipt", packet)
                if (status == InputStatus.RESET) {
                    removePermit()
                    endLease(current.id)
                }
            }
            reply(null, when (status) {
                InputStatus.APPLIED -> null
                InputStatus.STALE -> "Surface geometry changed"
                InputStatus.RESET -> "Surface input window exceeded"
                InputStatus.FAILED -> "Android did not accept the input"
            })
        }) { action, version, done ->
            if (approved !== current || !leases.permits(permit) || !active.open ||
                !extraLive() || active.viewer.watch !== watch || !sharing()) {
                done(false)
                return@dispatch
            }
            active.inputs++
            driver.act(permit, action) {
                active.open && center.isLinkAlive && extraLive() &&
                    active.viewer.watch === watch && geometry() == version && sharing()
            }.whenComplete { ok, error ->
                main.post {
                    active.inputs--
                    done(ok == true && error == null)
                }
            }
        }
    }

    private fun agent(active: Link, request: JSONObject, reply: CenterReply) {
        val current = requireNotNull(approved?.takeIf {
            it.id == request.string("leaseId") && it.delegated && it.permit.holder == LeaseHolder.AI &&
                it.permit.owner == active.owner && leases.permits(it.permit)
        }) { "Agent lease unavailable" }
        val version = geometry()
        val op = request.getJSONObject("operation")
        val observe = op.string("type") == "observe"
        require(observe || request.integer("geometryEpoch") == version) { "Display changed" }
        fun valid() = active.open && active === link && center.isLinkAlive && approved === current
        check(valid() && active.inputs == 0 && driver.interactive())
        val call = AiControlCall(current.permit, { valid() && geometry() == version }) { _, _ -> }
        val result = if (observe) {
            val screenshot = op.optBoolean("screenshot")
            require(!screenshot || sharing()) { "Request screen sharing on Android first" }
            driver.snapshot(AndroidSnapshotOptions(screenshot = screenshot), call).thenApply { snapshot ->
                snapshot.tree.apply {
                    snapshot.jpeg?.let { bytes ->
                        put("image", java.util.Base64.getEncoder().encodeToString(bytes))
                        put("mime", "image/jpeg")
                    }
                }
            }
        } else {
            driver.act(remoteAgentInput(op), call).thenApply { ok ->
                check(ok) { "Android refused input" }
                json("ok" to true)
            }
        }
        active.inputs++
        result.whenComplete { value, error ->
            main.post {
                active.inputs--
                if (error == null && valid() && geometry() == version && leases.permits(current.permit))
                    reply(value, null)
                else reply(null, "Android operation ended or changed the display. Observe before continuing.")
            }
        }
    }

    private fun snapshot(active: Link, request: JSONObject, reply: CenterReply) {
        val watch = requireNotNull(active.viewer.snapshotWatch()) { "Snapshot requires an active watch" }
        val version = geometry()
        val generation = capture.generation()
        val now = elapsed()
        if (!sharing()) {
            onProjectionNeeded()
            reply(null, "Screen sharing authorization requested on Android")
            return
        }
        require(active.lastSnapshot?.let { now - it >= 250 } != false)
        active.lastSnapshot = now
        fun valid() = active.open && active.viewer.watch === watch && capture.isCurrent(generation)
        capture.snapshot(SurfaceTier.SERVER, ::valid).whenComplete { image, _ ->
            main.post {
                val target = screen()
                if (image != null && valid() && sharing() && image.geometryEpoch == version && version == geometry() &&
                    image.sourceWidth == target.optInt("width") && image.sourceHeight == target.optInt("height")
                ) {
                    reply(frame(image, request.string("requestId")?.takeIf { it.length in 1..256 }).packet, null)
                } else reply(null, "Android screen snapshot is unavailable")
            }
        }
    }

    fun wantsFrame(tier: SurfaceTier): Boolean = tier != SurfaceTier.SERVER && link?.viewer?.watch?.tier == tier

    fun stream(delivery: SurfaceViewer.Delivery, sendPeers: () -> Unit = {}) {
        val active = link ?: return
        if (active.open && active.peerBindings.isNotEmpty() && center.isLinkAlive && sharing() &&
            delivery.packet.integer("geometryEpoch") == geometry() &&
            active.viewer.watch?.tier?.wire == delivery.packet.optJSONObject("meta")?.string("tier")
        ) sendPeers()
        active.viewer.offer(delivery)?.let { sendFrame(active, it) }
    }

    fun trace(packet: JSONObject) {
        if (link?.viewer?.watch != null) center.notify("surface_overlay", packet)
    }

    private fun sendFrame(active: Link, delivery: SurfaceViewer.Delivery) {
        val packet = delivery.packet
        val tier = packet.optJSONObject("meta")?.string("tier")
        if (active.open && sharing() && packet.integer("geometryEpoch") == geometry() && active.viewer.watch?.tier?.wire == tier) {
            center.notify("surface_frame", packet) { acknowledge(active, delivery.seq) }
        } else acknowledge(active, delivery.seq)
    }

    private fun acknowledge(active: Link, seq: Long) {
        if (active.open) active.viewer.acknowledge(seq)?.let { sendFrame(active, it) }
    }
}
