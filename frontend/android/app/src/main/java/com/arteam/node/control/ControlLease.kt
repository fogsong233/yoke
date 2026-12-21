package com.arteam.node.control

import com.arteam.node.core.json

import java.util.UUID

internal enum class LeaseHolder(val wire: String) {
    AI("ai"), HUMAN("human");

    companion object {
        fun parse(value: String) = entries.firstOrNull { it.wire == value }
            ?: throw IllegalArgumentException("Unknown lease holder")
    }
}

internal data class LeasePermit(val owner: String, val leaseId: String, val holder: LeaseHolder)

internal data class ControlLease(
    val permit: LeasePermit,
    val workspaceId: String?,
    val grantedAt: Long,
    val expiresAt: Long?,
    val deadline: Long?,
) {
    fun wire() = json(
        "leaseId" to permit.leaseId,
        "holder" to permit.holder.wire,
        "grantedAt" to grantedAt,
        "expiresAt" to expiresAt,
    ).apply { workspaceId?.let { put("workspaceId", it) } }
}

internal class ControlLeases(
    private val elapsed: () -> Long,
    private val wallClock: () -> Long = System::currentTimeMillis,
    private val changed: (ControlLease?) -> Unit = {},
) {
    @Volatile private var lease: ControlLease? = null

    // MCP performs checks on IO threads too. Only the node looper may mutate a lease.
    fun live(permit: LeasePermit): Boolean = lease?.let { it.permit == permit && !expired(it) } == true

    private fun expired(lease: ControlLease) = lease.deadline?.let { elapsed() >= it } == true

    fun current(): ControlLease? {
        if (lease?.let(::expired) == true) revoke()
        return lease
    }

    fun grant(
        owner: String,
        holder: LeaseHolder,
        workspaceId: String?,
        ttlMs: Long,
        prepare: () -> Unit = {},
    ): ControlLease {
        require(ttlMs > 0) { "Lease duration must be positive" }
        return issue(owner, holder, workspaceId, ttlMs.coerceAtMost(MAX_TTL_MS), prepare)
    }

    // Scoped MCP leases use an internal owner and are never sent to a Surface viewer.
    fun grantScopedAi(workspaceId: String): ControlLease =
        issue("mcp:${UUID.randomUUID()}", LeaseHolder.AI, workspaceId, null, {})

    private fun issue(
        owner: String,
        holder: LeaseHolder,
        workspaceId: String?,
        ttl: Long?,
        prepare: () -> Unit,
    ): ControlLease {
        val existing = current()
        require(existing?.permit?.holder != LeaseHolder.HUMAN ||
            (holder == LeaseHolder.HUMAN && existing.permit.owner == owner)
        ) { "A human already holds control" }
        prepare()
        val grantedAt = wallClock()
        val fresh = ControlLease(
            LeasePermit(owner, UUID.randomUUID().toString(), holder),
            workspaceId,
            grantedAt,
            ttl?.let { grantedAt + it },
            ttl?.let { elapsed() + it },
        )
        lease = fresh
        changed(fresh)
        return fresh
    }

    fun permits(permit: LeasePermit): Boolean = current()?.permit == permit

    fun forTurn(owner: String, workspaceId: String): LeasePermit? = current()?.takeIf {
        it.permit.owner == owner && it.permit.holder == LeaseHolder.AI &&
            it.workspaceId == workspaceId
    }?.permit

    fun revoke(owner: String? = null, leaseId: String? = null): Boolean {
        val existing = lease ?: return false
        if (owner != null && existing.permit.owner != owner) return false
        if (leaseId != null && existing.permit.leaseId != leaseId) return false
        lease = null
        changed(null)
        return true
    }

    companion object {
        const val MAX_TTL_MS = 5 * 60_000L
    }
}
