package com.arteam.node

import android.os.Handler
import android.os.SystemClock
import java.util.UUID
import org.json.JSONObject

internal data class CenterLeaseOffer(val id: String, val holder: LeaseHolder, val workspace: String?, val ttl: Long) {
    companion object {
        fun read(request: JSONObject, now: Long): CenterLeaseOffer {
            val ask = requireNotNull(request.optJSONObject("lease"))
            val id = ask.requiredString("leaseId")
            val holder = LeaseHolder.parse(request.requiredString("holder"))
            val workspace = request.string("workspaceId")
            require(workspace == null || (workspace.length in 1..256 && workspace.none(Char::isWhitespace)))
            val ttl = requireNotNull(request.integer("ttlMs"))
            val start = requireNotNull(ask.integer("grantedAt")).also { require(it in 0..now + 30_000) }
            val ends = requireNotNull(ask.integer("expiresAt"))
            require(ttl in 1..ControlLeases.MAX_TTL_MS && ends - start == ttl && ends > now &&
                ask.string("holder") == holder.wire && ask.string("workspaceId") == workspace
            ) { "Invalid or expired Center control lease" }
            return CenterLeaseOffer(id, holder, workspace, minOf(ttl, ends - now))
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
    private val overlay: EmergencyOverlay,
    private val leases: ControlLeases,
    private val consentPrompt: (String, CenterLeaseOffer) -> Boolean,
    private val dismissConsent: () -> Unit,
    private val frame: (ScreenFrame, String?) -> SurfaceViewer.Delivery,
) {
    private class Link {
        val owner = "center:${UUID.randomUUID()}"
        val viewer = SurfaceViewer()
        val offers = mutableSetOf<String>()
        @Volatile var open = true
        var lastSnapshot: Long? = null
        var inputs = 0
    }

    private data class Pending(
        val token: String, val link: Link, val offer: CenterLeaseOffer, val received: Long,
        val disconnectOnDeny: Boolean, val reply: CenterReply,
    )

    private data class Approved(val id: String, val permit: LeasePermit)

    private var link: Link? = null
    private var lastSurface: String? = null
    private var pending: Pending? = null
    private var approved: Approved? = null
    private val expire = Runnable { cancelConsent("Android control confirmation expired", reset = true) }
    val waitingForConsent get() = pending != null

    fun connected() {
        disconnect()
        link = Link()
        register()
    }

    fun disconnect() {
        val old = link ?: return
        link = null
        old.open = false
        lastSurface = null
        cancelConsent("Center disconnected", reset = false)
        removePermit()
        capture.unwatch(old.owner)
    }

    fun register() {
        if (link == null) return
        val registration = json("type" to "surface_register", "surface" to screen(), "geometryEpoch" to geometry())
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
                active.viewer.select(tier, refresh = true)
                capture.watch(active.owner, tier, refresh = true)
                reply(null, null)
            }
            "surface_unwatch" -> {
                active.viewer.select(null)
                capture.unwatch(active.owner)
                if (pending?.offer?.holder == LeaseHolder.HUMAN) cancelConsent("Surface watch ended", reset = true)
                if (approved?.permit?.holder == LeaseHolder.HUMAN) {
                    removePermit()
                    center.resetControl()
                }
                reply(null, null)
            }
            "surface_lease_grant" -> runCatching {
                offer(active, CenterLeaseOffer.read(request, System.currentTimeMillis()), call.id == null, reply)
            }.onFailure {
                reply(null, "Android control requires confirmation on the phone")
                if (call.id == null) center.resetControl()
            }
            "surface_lease_revoke" -> {
                val id = request.requiredString("leaseId")
                if (pending?.offer?.id == id) cancelConsent("Center revoked control", reset = false)
                if (approved?.id == id) removePermit()
                reply(null, null)
            }
            "surface_human_input" -> input(active, request, reply)
            "surface_snapshot" -> snapshot(active, request, reply)
            else -> throw IllegalArgumentException("Unknown Android surface request")
        }
    }

    private fun offer(active: Link, offer: CenterLeaseOffer, disconnectOnDeny: Boolean, reply: CenterReply) {
        if (approved?.id == offer.id) {
            reply(null, null)
            return
        }
        check(pending == null && approved == null && canOffer() && foreground() &&
            offer.id !in active.offers && active.offers.size < 1_024)
        if (offer.holder == LeaseHolder.HUMAN) check(active.viewer.watch != null && sharing())
        active.offers.add(offer.id)
        val token = UUID.randomUUID().toString()
        check(consentPrompt(token, offer))
        pending = Pending(token, active, offer, SystemClock.elapsedRealtime(), disconnectOnDeny, reply)
        main.postDelayed(expire, minOf(offer.ttl, 30_000))
    }

    fun confirm(token: String?, allowed: Boolean) {
        val item = pending?.takeIf { token == it.token } ?: return
        if (!allowed) {
            cancelConsent("Android control was declined", reset = true)
            return
        }
        clearPrompt()
        val elapsed = SystemClock.elapsedRealtime() - item.received
        val offer = item.offer
        val ttl = offer.ttl - elapsed
        val granted = runCatching {
            check(item.link === link && item.link.open && elapsed < 30_000 && ttl > 0 && driver.interactive() && canOffer())
            if (offer.holder == LeaseHolder.HUMAN) check(item.link.viewer.watch != null && sharing())
            leases.grant(item.link.owner, offer.holder, offer.workspace, ttl) {
                if (offer.holder == LeaseHolder.AI) check(overlay.show())
            }.permit
        }.getOrNull()
        if (granted == null) {
            item.reply(null, "Android control confirmation expired")
            if (item.disconnectOnDeny) center.resetControl()
        } else {
            approved = Approved(offer.id, granted)
            item.reply(null, null)
        }
    }

    fun leaseChanged(lease: ControlLease?) {
        val previous = approved ?: return
        if (lease?.permit == previous.permit) return
        approved = null
        center.resetControl()
    }

    fun clearCapture() {
        link?.viewer?.clearPending()
        if (pending?.offer?.holder == LeaseHolder.HUMAN) cancelConsent("Android screen sharing ended", reset = true)
    }

    fun cancelConsent(reason: String, reset: Boolean) {
        val item = pending ?: return
        clearPrompt()
        item.reply(null, reason)
        if (reset && item.disconnectOnDeny) center.resetControl()
    }

    private fun clearPrompt() {
        pending = null
        main.removeCallbacks(expire)
        dismissConsent()
    }

    private fun removePermit() {
        val permit = approved?.permit ?: return
        approved = null
        leases.revoke(permit.owner, permit.leaseId)
    }

    private fun input(active: Link, request: JSONObject, reply: CenterReply) {
        val current = requireNotNull(approved?.takeIf { it.id == request.string("leaseId") })
        val permit = current.permit
        require(permit.owner == active.owner && permit.holder == LeaseHolder.HUMAN &&
            leases.permits(permit) && active.viewer.watch != null && sharing() && active.inputs < 32)
        val action = ScreenAction.parse(requireNotNull(request.optJSONObject("input")), human = true)
        val version = geometry()
        active.inputs++
        driver.act(permit, action) { active.open && geometry() == version && sharing() }.whenComplete { ok, error ->
            main.post {
                active.inputs--
                reply(null, if (ok == true && error == null) null else "Android did not accept the input")
            }
        }
    }

    private fun snapshot(active: Link, request: JSONObject, reply: CenterReply) {
        val watch = requireNotNull(active.viewer.snapshotWatch()) { "Snapshot requires an active watch" }
        val version = geometry()
        val generation = capture.generation()
        val now = SystemClock.elapsedRealtime()
        require(sharing() && active.lastSnapshot?.let { now - it >= 250 } != false)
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

    fun stream(delivery: SurfaceViewer.Delivery) {
        val active = link ?: return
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
