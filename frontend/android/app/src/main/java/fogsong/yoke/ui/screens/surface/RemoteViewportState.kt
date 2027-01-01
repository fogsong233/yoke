package fogsong.yoke.ui.screens.surface

import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.unit.IntSize
import kotlin.math.abs

internal const val MIN_REMOTE_ZOOM = 1f
internal const val MAX_REMOTE_ZOOM = 10f

internal data class ViewportInsets(
    val leftPx: Float = 0f,
    val rightPx: Float = 0f,
    val topPx: Float = 0f,
    val bottomPx: Float = 0f,
)

/**
 * Fits [remote] into [viewport] minus [insets], preserving aspect ratio and centering cleanly.
 */
internal fun fitContentRect(
    viewport: IntSize,
    remote: IntSize,
    insets: ViewportInsets = ViewportInsets(),
): Rect {
    if (viewport.width <= 0 || viewport.height <= 0 || remote.width <= 0 || remote.height <= 0) {
        return Rect.Zero
    }
    val availW = (viewport.width - insets.leftPx - insets.rightPx).coerceAtLeast(1f)
    val availH = (viewport.height - insets.topPx - insets.bottomPx).coerceAtLeast(1f)
    val scale = minOf(availW / remote.width.toFloat(), availH / remote.height.toFloat())
    val w = remote.width * scale
    val h = remote.height * scale
    val left = insets.leftPx + (availW - w) / 2f
    val top = insets.topPx + (availH - h) / 2f
    return Rect(left, top, left + w, top + h)
}

/**
 * Computes transformed content bounds and clamped pan offset.
 *
 * - At 1.0x with no IME: content rests cleanly inside [baseInsets] (so landscape pillarbox rails
 *   never occlude the 16:9 desktop).
 * - When zoomed (> 1.0x): horizontal clamping expands into the full viewport width so zoomed
 *   content smoothly reclaims the left pillarbox area.
 * - When [imeInsetPx] > 0: bottom clamping relaxes up to `viewport.height - imeInsetPx` so even
 *   the bottom taskbar or chat box can be panned cleanly above the soft keyboard.
 */
internal fun computeTransformedBounds(
    viewport: IntSize,
    remote: IntSize,
    scale: Float,
    pan: Offset,
    baseInsets: ViewportInsets = ViewportInsets(),
    imeInsetPx: Float = 0f,
    rightRailPxWhenZoomed: Float = 0f,
): Pair<Rect, Offset> {
    val base = fitContentRect(viewport, remote, baseInsets)
    if (base.isEmpty) return Rect.Zero to Offset.Zero
    val clampedScale = scale.coerceIn(MIN_REMOTE_ZOOM, MAX_REMOTE_ZOOM)
    val width = base.width * clampedScale
    val height = base.height * clampedScale
    val cx = base.center.x + pan.x
    val cy = base.center.y + pan.y

    val zoomed = clampedScale > 1.005f
    val clampLeft = if (zoomed) 0f else baseInsets.leftPx
    val clampRight = (viewport.width.toFloat() - if (zoomed) rightRailPxWhenZoomed else baseInsets.rightPx)
        .coerceAtLeast(clampLeft + 1f)
    val clampTop = if (zoomed) 0f else baseInsets.topPx
    val visibleBottom = (viewport.height.toFloat() - imeInsetPx.coerceAtLeast(0f))
        .coerceAtLeast(clampTop + 1f)

    val halfW = width / 2f
    val halfH = height / 2f
    val availW = clampRight - clampLeft
    val availH = visibleBottom - clampTop

    val clampedCx = if (width <= availW) {
        if (zoomed) {
            // Allow gliding cleanly across the reclaimed pillarbox when slightly zoomed.
            cx.coerceIn(clampLeft + halfW, clampRight - halfW)
        } else {
            base.center.x
        }
    } else {
        cx.coerceIn(clampRight - halfW, clampLeft + halfW)
    }

    val clampedCy = if (imeInsetPx > 0f) {
        // Relax bottom clamp so the bottom of the remote desktop can rise to visibleBottom,
        // while still allowing the user to pan down to see the top of the remote desktop.
        val minCy = minOf(visibleBottom - halfH, clampTop + halfH)
        val maxCy = maxOf(clampTop + halfH, base.center.y)
        cy.coerceIn(minCy, maxCy)
    } else if (height <= availH) {
        base.center.y
    } else {
        cy.coerceIn(visibleBottom - halfH, clampTop + halfH)
    }

    val finalPan = Offset(clampedCx - base.center.x, clampedCy - base.center.y)
    val rect = Rect(
        left = clampedCx - halfW,
        top = clampedCy - halfH,
        right = clampedCx + halfW,
        bottom = clampedCy + halfH,
    )
    return rect to finalPan
}

/**
 * Computes the desired vertical pan offset when the soft keyboard / IME opens so [anchorViewY]
 * stays clearly visible inside the top strip above [imeInsetPx].
 */
internal fun computeImeShiftPanY(
    currentPanY: Float,
    viewportHeight: Float,
    imeInsetPx: Float,
    anchorViewY: Float,
    marginPx: Float = 24f,
): Float {
    if (viewportHeight <= 0f || imeInsetPx <= 0f) return currentPanY
    val visibleBottom = (viewportHeight - imeInsetPx).coerceAtLeast(1f)
    val safeTop = marginPx.coerceAtMost(visibleBottom * 0.25f)
    val safeBottom = (visibleBottom - marginPx).coerceAtLeast(safeTop + 1f)
    if (anchorViewY in safeTop..safeBottom) return currentPanY
    val targetY = visibleBottom * 0.56f
    return currentPanY + (targetY - anchorViewY)
}

@Stable
internal class RemoteViewportState {
    var scale by mutableFloatStateOf(MIN_REMOTE_ZOOM)
        private set
    var pan by mutableStateOf(Offset.Zero)
        private set

    fun bounds(
        viewport: IntSize,
        remote: IntSize,
        baseInsets: ViewportInsets = ViewportInsets(),
        imeInsetPx: Float = 0f,
        rightRailPxWhenZoomed: Float = 0f,
    ): Rect = computeTransformedBounds(
        viewport = viewport,
        remote = remote,
        scale = scale,
        pan = pan,
        baseInsets = baseInsets,
        imeInsetPx = imeInsetPx,
        rightRailPxWhenZoomed = rightRailPxWhenZoomed,
    ).first

    /**
     * Applies focal-point pinch zoom and simultaneous panning atomically with smooth clamping.
     */
    fun applyTransform(
        viewport: IntSize,
        remote: IntSize,
        baseInsets: ViewportInsets,
        imeInsetPx: Float,
        rightRailPxWhenZoomed: Float,
        centroid: Offset,
        zoomFactor: Float,
        panDelta: Offset,
    ) {
        val (currentBounds, currentPan) = computeTransformedBounds(
            viewport, remote, scale, pan, baseInsets, imeInsetPx, rightRailPxWhenZoomed,
        )
        if (currentBounds.isEmpty) return
        val nextScale = (scale * zoomFactor).coerceIn(MIN_REMOTE_ZOOM, MAX_REMOTE_ZOOM)
        val effectiveZoom = nextScale / scale
        // Keep the point under [centroid] anchored under the user's fingers while zooming.
        val focalShift = (currentBounds.center - centroid) * (effectiveZoom - 1f)
        val rawPan = currentPan + focalShift + panDelta
        val (_, clampedPan) = computeTransformedBounds(
            viewport, remote, nextScale, rawPan, baseInsets, imeInsetPx, rightRailPxWhenZoomed,
        )
        scale = if (abs(nextScale - MIN_REMOTE_ZOOM) < 0.01f) MIN_REMOTE_ZOOM else nextScale
        pan = clampedPan
    }

    /**
     * Shifts the viewport vertically so [anchorRemote] stays comfortably visible above an open IME.
     */
    fun ensureAnchorVisibleAboveIme(
        viewport: IntSize,
        remote: IntSize,
        baseInsets: ViewportInsets,
        imeInsetPx: Float,
        rightRailPxWhenZoomed: Float,
        anchorRemote: Offset,
        marginPx: Float = 24f,
    ) {
        if (imeInsetPx <= 0f || viewport.height <= 0) return
        val (currentBounds, currentPan) = computeTransformedBounds(
            viewport, remote, scale, pan, baseInsets, imeInsetPx, rightRailPxWhenZoomed,
        )
        if (currentBounds.isEmpty) return
        val anchorView = SurfaceMapping(currentBounds, remote).toView(anchorRemote)
        val nextPanY = computeImeShiftPanY(
            currentPanY = currentPan.y,
            viewportHeight = viewport.height.toFloat(),
            imeInsetPx = imeInsetPx,
            anchorViewY = anchorView.y,
            marginPx = marginPx,
        )
        val (_, clampedPan) = computeTransformedBounds(
            viewport, remote, scale, Offset(currentPan.x, nextPanY), baseInsets, imeInsetPx, rightRailPxWhenZoomed,
        )
        pan = clampedPan
    }

    fun reclamp(
        viewport: IntSize,
        remote: IntSize,
        baseInsets: ViewportInsets,
        imeInsetPx: Float,
        rightRailPxWhenZoomed: Float,
    ) {
        val (_, clampedPan) = computeTransformedBounds(
            viewport, remote, scale, pan, baseInsets, imeInsetPx, rightRailPxWhenZoomed,
        )
        pan = clampedPan
    }

    fun reset() {
        scale = MIN_REMOTE_ZOOM
        pan = Offset.Zero
    }
}
