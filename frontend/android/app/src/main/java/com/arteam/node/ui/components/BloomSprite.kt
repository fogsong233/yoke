package com.arteam.node.ui.components

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.arteam.node.data.model.AgentInfo
import com.arteam.node.data.model.ChatMessage
import com.arteam.node.data.model.MessageStatus
import com.arteam.node.data.model.RunState
import com.arteam.node.ui.theme.LocalBloomColors
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.acos
import kotlin.math.atan2
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt
import kotlin.math.tan

internal enum class BloomPhase {
    IDLE,
    THINKING,
    READING,
    WRITING,
    RUNNING,
    WAITING,
    WORKING,
}

internal enum class SpriteShape { CLOVER, FLOWER, STAR }

internal data class SpriteForm(
    val name: String,
    val pace: Double,
    val lobes: Int,
    val angle: Double,
    val profile: DoubleArray,
    val slope: Double,
    val columns: IntArray,
    val shape: SpriteShape,
)

internal data class SpriteBall(val x: Double, val y: Double, val r: Double)

internal data class SpriteFrame(
    val base: DoubleArray,
    val trail: DoubleArray = DoubleArray(0),
    val balls: List<SpriteBall> = emptyList(),
    val split: Double = 0.0,
    val turn: Double = 0.0,
    val satellites: Boolean = false,
    val flow: String? = null, // "row" | "orbit" | null
)

/**
 * Pure-Kotlin 1:1 port of `frontend/webview/src/themes/bloom/spritePoses.ts`.
 * Precomputes 24-frame cubic-bezier contour strips for Kisara (clover), Isla (flower), and Alice (star),
 * interpolates with periodic Catmull-Rom, and renders smooth gather/bloom transitions.
 */
internal object BloomSpriteEngine {
    private const val CLOVER_GAP = 0.4
    private const val TAU = 2.0 * PI

    val forms: List<SpriteForm> = listOf(
        SpriteForm(
            name = "Kisara",
            pace = 1.0,
            lobes = 4,
            angle = PI / 4.0,
            profile = doubleArrayOf(23.4, 7.1, 7.3, 1.9, 15.35, 23.4),
            slope = -0.35,
            columns = intArrayOf(2, 3, 1, 0),
            shape = SpriteShape.CLOVER,
        ),
        SpriteForm(
            name = "Isla",
            pace = 1.09,
            lobes = 3,
            angle = -PI / 6.0,
            profile = doubleArrayOf(13.25, 13.25, 5.5, 5.5, 23.95, 23.95),
            slope = 0.34,
            columns = intArrayOf(1, 2, 0),
            shape = SpriteShape.FLOWER,
        ),
        SpriteForm(
            name = "Alice",
            pace = 0.93,
            lobes = 4,
            angle = 0.0,
            profile = doubleArrayOf(25.0, 10.75, 3.15, 6.9, 10.75, 25.0),
            slope = -0.18,
            columns = intArrayOf(1, 3, 2, 0),
            shape = SpriteShape.STAR,
        ),
    )

    private val unitDisc = outline(2, -PI / 2.0, circle(2, 1.0))
    private val stripCache = HashMap<String, List<SpriteFrame>>()

    fun formIndexFor(name: String, avatar: String? = null): Int {
        val known = forms.indexOfFirst { f ->
            name.equals(f.name, ignoreCase = true) ||
                (avatar != null && avatar.endsWith("/${f.name}.jpg", ignoreCase = true))
        }
        if (known >= 0) return known
        val hash = name.fold(0) { acc, c -> acc + c.code }
        return abs(hash) % forms.size
    }

    // Match the visible outer span of the three idle silhouettes inside the compact stack.
    fun chipScale(index: Int): Float = when (forms[index].shape) {
        SpriteShape.STAR -> .82f
        SpriteShape.FLOWER -> .96f
        else -> 1f
    }

    fun spriteColor(formIndex: Int, dark: Boolean): Color = when (formIndex % forms.size) {
        0 -> if (dark) Color(0xFFC8C7FF) else Color(0xFF5050D9) // Kisara
        1 -> if (dark) Color(0xFF34E5C0) else Color(0xFF007B68) // Isla
        else -> if (dark) Color(0xFFFFB8D4) else Color(0xFFBB306D) // Alice
    }

    fun periodMs(formIndex: Int, phase: BloomPhase): Double {
        val f = forms[formIndex % forms.size]
        val base = when {
            phase == BloomPhase.IDLE -> 0.0
            phase == BloomPhase.WAITING && f.shape == SpriteShape.STAR -> 4200.0
            phase == BloomPhase.THINKING && f.shape == SpriteShape.STAR -> 2130.0
            phase == BloomPhase.READING -> 2800.0
            phase == BloomPhase.WRITING -> 2360.0
            phase == BloomPhase.RUNNING -> 1840.0
            phase == BloomPhase.THINKING -> 3390.0
            phase == BloomPhase.WAITING -> 3240.0
            else -> 1950.0
        }
        return base * f.pace
    }

    fun spriteFrames(index: Int, phase: BloomPhase): List<SpriteFrame> {
        val idx = index % forms.size
        val key = "$idx:${phase.name}"
        synchronized(stripCache) {
            stripCache[key]?.let { return it }
            val count = if (phase == BloomPhase.IDLE) 1 else 24
            val built = List(count) { i -> pose(forms[idx], phase, i / 24.0) }
            stripCache[key] = built
            return built
        }
    }

    private fun clamp(q: Double) = min(1.0, max(0.0, q))
    private fun lerp(a: Double, b: Double, t: Double) = a + (b - a) * t
    private fun blend(a: DoubleArray, b: DoubleArray, t: Double): DoubleArray =
        DoubleArray(a.size) { i -> lerp(a[i], b[i], t) }
    private fun ease(t: Double) = when {
        t <= 0.0 -> 0.0
        t >= 1.0 -> 1.0
        else -> t * t * (3.0 - 2.0 * t)
    }
    private fun pulse(t: Double): Double {
        val s = sin(PI * t)
        return s * s
    }

    private fun outline(n: Int, angle: Double, profile: DoubleArray): DoubleArray {
        val r = profile[0]
        val neck = profile[1]
        val crown = profile[2]
        val corner = profile[3]
        val shoulder = profile[4]
        val crownHeight = if (profile.size > 5) profile[5] else r

        val out = DoubleArray(2 + n * 12)
        var ptr = 0
        fun put(a: Double, d: Double, offset: Double = 0.0) {
            out[ptr++] = d * sin(a) + offset * cos(a)
            out[ptr++] = offset * sin(a) - d * cos(a)
        }
        put(angle, r)
        for (i in 0 until n) {
            val a = angle + (TAU * i) / n
            val b = a + PI / n
            val c = if (i == n - 1) angle else a + TAU / n
            put(a, crownHeight, crown)
            put(b, shoulder, -corner)
            put(b, neck)
            put(b, shoulder, corner)
            put(c, crownHeight, -crown)
            put(c, r)
        }
        return out
    }

    private fun circle(n: Int, r: Double): DoubleArray {
        val h = (4.0 / 3.0) * r * tan(PI / (4.0 * n))
        return doubleArrayOf(r, r, h, h, r, r)
    }

    private fun home(f: SpriteForm) = outline(f.lobes, f.angle, f.profile)

    private fun petals(f: SpriteForm, reach: Double = 14.95, r: Double = 8.65): List<SpriteBall> =
        List(f.lobes) { i ->
            val a = f.angle + (TAU * i) / f.lobes
            SpriteBall(reach * sin(a), -reach * cos(a), r)
        }

    private fun twinStars(f: SpriteForm, t: Double): SpriteFrame {
        val a = TAU * t
        val round = outline(f.lobes, f.angle, circle(f.lobes, 16.0))
        fun place(path: DoubleArray, x: Double, y: Double, scale: Double) =
            DoubleArray(path.size) { i -> path[i] * scale + if (i % 2 != 0) y else x }
        val z = sin(a)
        val major = 12.7 * cos(a)
        val minor = 11.1 * z
        val x = major * cos(f.slope) - minor * sin(f.slope)
        val y = major * sin(f.slope) + minor * cos(f.slope)
        fun shape(side: Double): DoubleArray {
            val d = z * side
            val reach = side * (1.0 - 0.24 * d)
            val facing = outline(f.lobes, f.angle + d * 0.31, f.profile)
            return place(blend(facing, round, ease(0.35 - d)), x * reach, y * reach, 0.43 + 0.155 * d)
        }
        return SpriteFrame(base = shape(1.0), trail = shape(-1.0))
    }

    private data class DotSpec(val reach: Double, val r: Double)

    private fun ring(start: Double, dots: List<DotSpec>, anchorFirst: Boolean = false): List<SpriteBall> {
        val n = dots.size
        val halfChord = sin(PI / n)
        val gap = (2.0 * dots.sumOf { halfChord * it.reach - it.r }) / n
        val arcs = DoubleArray(n) { i ->
            val cur = dots[i]
            val next = dots[(i + 1) % n]
            val chord = cur.r + next.r + gap
            val cosine = (cur.reach * cur.reach + next.reach * next.reach - chord * chord) / (2.0 * cur.reach * next.reach)
            acos(max(-1.0, min(1.0, cosine)))
        }
        val scale = TAU / arcs.sum()
        val angles = DoubleArray(n)
        for (i in 1 until n) angles[i] = angles[i - 1] + arcs[i - 1] * scale
        val shift = if (anchorFirst) 0.0 else (0 until n).sumOf { i -> (TAU * i) / n - angles[i] } / n
        return List(n) { i ->
            val a = start + shift + angles[i]
            SpriteBall(dots[i].reach * sin(a), -dots[i].reach * cos(a), dots[i].r)
        }
    }

    private fun orbit(f: SpriteForm, t: Double): List<SpriteBall> {
        val flower = f.shape == SpriteShape.FLOWER
        val spin = TAU * t * if (flower) -1.0 else 1.0
        val pitch = (if (flower) 0.69 else 0.76) + 0.09 * sin(spin)
        val bank = f.slope + 0.115 * sin(spin * 2.0)
        val dots = List(f.lobes) { i ->
            val a = f.angle + spin + (TAU * i) / f.lobes
            val z = -cos(a) * sin(pitch)
            DotSpec(
                reach = (if (flower) 12.7 else 13.35) - 2.65 * z * z - 0.72 * z,
                r = ((if (flower) 7.45 else 6.35) * (1.0 + 0.29 * z)) / (1.0 - 0.31 * z),
            )
        }
        return ring(f.angle + spin + bank, dots)
    }

    private fun reading(f: SpriteForm, t: Double): List<SpriteBall> {
        val flower = f.shape == SpriteShape.FLOWER
        val scan = TAU * t
        val pitch = 0.79 * sin(scan)
        val dots = List(f.lobes) { i ->
            val a = f.angle + (TAU * i) / f.lobes
            val z = sin(a) * sin(pitch) - 0.34 * cos(a) * cos(scan)
            DotSpec(
                reach = (if (flower) 12.35 else 13.55) - 1.05 * z * z - 0.9 * z,
                r = ((if (flower) 7.75 else 6.65) * (1.0 + 0.23 * z)) / (1.0 - 0.28 * z),
            )
        }
        return ring(f.angle + 0.18 * cos(scan), dots)
    }

    private fun writing(f: SpriteForm, t: Double): List<SpriteBall> {
        val flower = f.shape == SpriteShape.FLOWER
        val width = if (flower) 42.0 else 43.0
        val ys = DoubleArray(f.lobes)
        val rs = DoubleArray(f.lobes)
        var total = 0.0
        for (i in 0 until f.lobes) {
            val phase = TAU * t - PI * 0.36 * i
            ys[i] = -7.1 * sin(phase)
            rs[i] = 1.0 + 0.25 * cos(phase)
            total += rs[i]
        }
        val targetSum = if (flower) 18.1 else 18.9
        for (i in 0 until f.lobes) rs[i] *= targetSum / total
        val span = width - rs[0] - rs[f.lobes - 1]
        val step = span / (f.lobes - 1)
        val gaps = DoubleArray(f.lobes - 1) { i ->
            hypot(step, ys[i + 1] - ys[i]) - rs[i + 1] - rs[i]
        }
        val mean = gaps.average()
        val xs = DoubleArray(f.lobes)
        xs[0] = rs[0] - width / 2.0
        for (i in gaps.indices) xs[i + 1] = xs[i] + step + mean - gaps[i]
        return f.columns.map { col -> SpriteBall(xs[col], ys[col], rs[col]) }
    }

    private fun running(f: SpriteForm, t: Double): List<SpriteBall> {
        val flower = f.shape == SpriteShape.FLOWER
        val roll = TAU * t
        val dots = List(f.lobes) { i ->
            val phase = roll - f.angle - (TAU * i) / f.lobes
            val weight = (1.0 + cos(phase)) / 2.0
            DotSpec(
                reach = (if (flower) 12.15 else 12.8) + 0.85 * sin(phase),
                r = (if (flower) 5.95 else 4.45) + 4.9 * weight * weight,
            )
        }
        return ring(f.angle + roll, dots)
    }

    private fun waitingStar(f: SpriteForm, t: Double): SpriteFrame {
        val spin = TAU * t - 0.28 * sin(TAU * t)
        val a = spin - PI / 4.0
        val scale = 0.45 - 0.036 * cos(a)
        val s2 = sin(2.0 * a)
        val starRadius = scale * lerp(14.8, 24.8, s2 * s2)
        val specs = buildList {
            add(DotSpec(13.5, starRadius))
            for (i in 0 until 3) {
                add(DotSpec(14.15, 6.25 - 1.15 * cos(a + ((i + 1) * PI) / 2.0)))
            }
        }
        val positioned = ring(a, specs, anchorFirst = true)
        val center = positioned[0]
        val satellites = positioned.drop(1)
        val baseHome = home(f)
        val star = DoubleArray(baseHome.size) { k -> baseHome[k] * scale + if (k % 2 != 0) center.y else center.x }
        return SpriteFrame(base = star, balls = satellites, satellites = true)
    }

    private fun waiting(f: SpriteForm, t: Double): SpriteFrame {
        if (f.shape == SpriteShape.STAR) return waitingStar(f, t)
        val flower = f.shape == SpriteShape.FLOWER
        val sway = 0.17 * sin(TAU * t)
        val dots = List(f.lobes) { i ->
            val wave = cos(TAU * (t - i.toDouble() / f.lobes))
            DotSpec(
                reach = if (flower) 13.05 - 0.56 * wave else 14.95 + 0.8 * wave,
                r = if (flower) 8.05 + 1.9 * wave else 7.7 + 1.2 * wave,
            )
        }
        val balls = ring(f.angle + sway, dots)
        return if (flower) {
            SpriteFrame(base = home(f), balls = balls, split = 1.0, flow = "orbit")
        } else {
            SpriteFrame(base = home(f), balls = balls, split = lerp(CLOVER_GAP, 0.85, pulse(t)))
        }
    }

    private fun working(f: SpriteForm, t: Double): SpriteFrame {
        val beat = floor(3.0 * t)
        val u = 3.0 * t - beat
        val x = 0.65 * sqrt(200.0) * u
        val progress = 1.0 - exp(-0.6 * x) * (cos(0.8 * x) + 0.75 * sin(0.8 * x))
        val turn = ((beat + progress + t) * PI) / 2.0
        if (f.shape == SpriteShape.CLOVER) {
            val spread = pulse(t)
            val dots = List(f.lobes) { i ->
                val depth = sin(f.angle + (TAU * i) / f.lobes + turn)
                DotSpec(
                    reach = 14.95 - spread * (1.1 + 0.62 * depth),
                    r = lerp(8.65, 7.1, spread) * (1.0 + 0.14 * depth * spread),
                )
            }
            return SpriteFrame(
                base = home(f),
                balls = ring(f.angle, dots),
                split = lerp(CLOVER_GAP, 1.0, ease(spread * 1.25)),
                turn = turn,
            )
        }
        val flower = f.shape == SpriteShape.FLOWER
        val fold = ease(t / 0.1) * ease((1.0 - t) / 0.12)
        val open = ease((t - 0.085) / 0.225) * ease((0.87 - t) / 0.24)
        val round = outline(f.lobes, f.angle, circle(f.lobes, 18.0))
        val group = petals(f, open * if (flower) 13.45 else 14.05, lerp(18.0, if (flower) 9.1 else 7.6, open))
        return SpriteFrame(
            base = blend(home(f), round, fold),
            balls = group,
            split = open,
            turn = turn,
            flow = "orbit",
        )
    }

    private fun pose(f: SpriteForm, phase: BloomPhase, t: Double): SpriteFrame {
        val mark = home(f)
        return when (phase) {
            BloomPhase.IDLE -> if (f.shape == SpriteShape.CLOVER) SpriteFrame(mark, balls = petals(f), split = CLOVER_GAP) else SpriteFrame(mark)
            BloomPhase.THINKING -> if (f.shape == SpriteShape.STAR) twinStars(f, t) else SpriteFrame(mark, balls = orbit(f, t), split = 1.0, flow = "orbit")
            BloomPhase.READING -> SpriteFrame(mark, balls = reading(f, t), split = 1.0, flow = "orbit")
            BloomPhase.WRITING -> SpriteFrame(mark, balls = writing(f, t), split = 1.0, flow = "row")
            BloomPhase.RUNNING -> SpriteFrame(mark, balls = running(f, t), split = 1.0, flow = "orbit")
            BloomPhase.WAITING -> waiting(f, t)
            BloomPhase.WORKING -> working(f, t)
        }
    }

    fun sample(strip: List<SpriteFrame>, time: Double): SpriteFrame {
        if (strip.size == 1) return strip[0]
        val wrapped = ((time % 1.0) + 1.0) % 1.0
        val pos = wrapped * strip.size
        val i = floor(pos).toInt() % strip.size
        val t = pos - floor(pos)
        if (t == 0.0) return strip[i]
        fun at(k: Int) = strip[(i + k + strip.size) % strip.size]
        val a = at(-1)
        val b = at(0)
        val c = at(1)
        val d = at(2)
        val prev = (-t * (1.0 - t) * (1.0 - t)) / 2.0
        val next = (-(1.0 - t) * t * t) / 2.0
        val u = ease(t)
        fun smooth(v0: Double, v1: Double, v2: Double, v3: Double) =
            lerp(v1, v2, u) + prev * (v0 - v2) + next * (v3 - v1)

        val balls = List(b.balls.size) { k ->
            SpriteBall(
                x = smooth(a.balls[k].x, b.balls[k].x, c.balls[k].x, d.balls[k].x),
                y = smooth(a.balls[k].y, b.balls[k].y, c.balls[k].y, d.balls[k].y),
                r = smooth(a.balls[k].r, b.balls[k].r, c.balls[k].r, d.balls[k].r),
            )
        }
        fun turnAt(offset: Int) = at(offset).turn + TAU * floor((i + offset).toDouble() / strip.size)
        val hasTurn = strip.last().turn != 0.0
        return SpriteFrame(
            base = DoubleArray(b.base.size) { k -> smooth(a.base[k], b.base[k], c.base[k], d.base[k]) },
            trail = DoubleArray(b.trail.size) { k -> smooth(a.trail[k], b.trail[k], c.trail[k], d.trail[k]) },
            balls = balls,
            split = clamp(smooth(a.split, b.split, c.split, d.split)),
            turn = if (hasTurn) smooth(turnAt(-1), b.turn, turnAt(1), turnAt(2)) else 0.0,
            satellites = b.satellites,
            flow = b.flow,
        )
    }

    private fun gather(shape: SpriteFrame, tIn: Double): SpriteFrame {
        if (tIn == 0.0) return shape
        var t = tIn
        if (shape.flow == null && shape.split > 0.0) {
            if (t < 0.16) return shape.copy(split = lerp(shape.split, 1.0, ease(t / 0.16)))
            t = (t - 0.16) / 0.84
        }
        val flow = shape.flow ?: if (shape.split > 0.0) "orbit" else null
        val n = (shape.base.size - 2) / 12
        val angle = atan2(shape.base[0] - shape.base[6 * n], shape.base[6 * n + 1] - shape.base[1])
        val dot = outline(n, angle, circle(n, 8.5))
        val group = shape.balls.map { b ->
            SpriteBall(
                x = b.x * (1.0 - t),
                y = b.y * (1.0 - t),
                r = if (shape.satellites) b.r * (1.0 - t) else lerp(b.r, 8.5, t),
            )
        }
        return shape.copy(
            base = blend(shape.base, dot, t),
            balls = group,
            flow = flow,
            split = if (flow != null) clamp((if (shape.flow != null) shape.split else 1.0) * (1.0 - t)) else 0.0,
            trail = DoubleArray(shape.trail.size) { k -> shape.trail[k] * (1.0 - t) },
        )
    }

    fun transition(from: SpriteFrame, to: SpriteFrame, t: Double): SpriteFrame {
        if (t < 0.38) return gather(from, ease(t / 0.38))
        val u = (t - 0.38) / 0.62
        return gather(to, (1.0 - u) * (1.0 - u) * (1.0 - 1.3 * u))
    }

    private fun disc(b: SpriteBall): DoubleArray =
        DoubleArray(unitDisc.size) { k -> unitDisc[k] * b.r + if (k % 2 != 0) b.y else b.x }

    private fun pinch(points: List<DoubleArray>, amount: Double): List<DoubleArray> {
        if (amount == 0.0) return points
        fun half(x: DoubleArray, y: DoubleArray) = doubleArrayOf((x[0] + y[0]) / 2.0, (x[1] + y[1]) / 2.0)
        val result = ArrayList<DoubleArray>(points.size * 2)
        result.add(points[0])
        var i = 0
        while (i < points.size - 1) {
            val a = half(points[i], points[i + 1])
            val b = half(points[i + 1], points[i + 2])
            val c = half(points[i + 2], points[i + 3])
            val l = half(a, b)
            val r = half(b, c)
            result.add(a)
            result.add(l)
            result.add(half(l, r))
            result.add(r)
            result.add(c)
            result.add(points[i + 3])
            i += 3
        }
        val depth = amount * result[9][1]
        val weights = doubleArrayOf(0.25, 0.5, 1.0, 1.0, 1.0, 0.5, 0.25)
        for (wIdx in weights.indices) {
            result[wIdx + 6][1] -= weights[wIdx] * depth
        }
        return result
    }

    private fun liquid(a: SpriteBall, b: SpriteBall): DoubleArray {
        val dx = b.x - a.x
        val dy = b.y - a.y
        val d = hypot(dx, dy)
        val gap = d - a.r - b.r
        val reach = min(2.9, 0.4 * min(a.r, b.r))
        if (gap >= reach) return disc(a)
        if (d <= abs(a.r - b.r) + 0.015) return disc(if (b.r > a.r) b else a)

        val stretch = clamp(gap / reach)
        val tension = 0.355 - 0.11 * ease(stretch)
        val recoil = ease((stretch - 0.69) / 0.31)
        fun contact(r: Double, q: Double): Double {
            val meet = min(1.0, (d * d + r * r - q * q) / (2.0 * d * r))
            return acos(max(-1.0, min(1.0, lerp(meet, (r - q) / d, tension))))
        }
        val left = contact(a.r, b.r)
        val right = contact(b.r, a.r)
        val span = d - a.r * cos(left) - b.r * cos(right)
        fun side(x: Double, r: Double, theta: Double, dir: Double): List<DoubleArray> {
            val c = cos(theta)
            val s = sin(theta)
            val length = min(span * 0.395, r * s * 0.765)
            val handle = min(length * 0.34, r * 0.19)
            val inward = (3.0 * handle * handle) / r
            val tip = x + dir * r * c
            val h = r * s
            return listOf(
                doubleArrayOf(tip, h),
                doubleArrayOf(tip + dir * s * handle, h - c * handle),
                doubleArrayOf(tip + dir * (s * length - c * inward), h - c * length - s * inward),
            )
        }
        val (p0, p1, p2) = side(0.0, a.r, left, 1.0)
        val (p5, p4, p3) = side(d, b.r, right, -1.0)
        fun mix(p: DoubleArray, q: DoubleArray, t: Double = 0.5) = doubleArrayOf(lerp(p[0], q[0], t), lerp(p[1], q[1], t))
        val c1 = mix(p1, p2)
        val c2 = mix(p2, p3, 1.0 / 3.0)
        val c3 = mix(p2, p3, 2.0 / 3.0)
        val c4 = mix(p3, p4)
        val neck = pinch(listOf(p0, p1, c1, mix(c1, c2), c2, c3, mix(c3, c4), c4, p4, p5), recoil * 0.94)
        val out = ArrayList<Double>(128)
        fun addAt(x: Double, y: Double) {
            out.add(a.x + (dx * x - dy * y) / d)
            out.add(a.y + (dy * x + dx * y) / d)
        }
        for (pt in neck) addAt(pt[0], -pt[1])
        fun rim(x: Double, r: Double, start: Double, end: Double) {
            val count = max(1, ceil((end - start) / (PI / 2.0)).toInt())
            val step = (end - start) / count
            val h = (4.0 / 3.0) * r * tan(step / 4.0)
            fun addPt(v: Double, t: Double) = addAt(x + r * cos(v) - t * sin(v), r * sin(v) + t * cos(v))
            for (k in 0 until count) {
                val v = start + k * step
                addPt(v, h)
                addPt(v + step, -h)
                addPt(v + step, 0.0)
            }
        }
        rim(d, b.r, right - PI, PI - right)
        for (i in neck.size - 2 downTo 0) addAt(neck[i][0], neck[i][1])
        rim(0.0, a.r, left, TAU - left)
        if (out.size >= 2) {
            out[out.size - 2] = out[0]
            out[out.size - 1] = out[1]
        }
        return out.toDoubleArray()
    }

    /** Returns raw cubic contour coordinate arrays for a frame (matching `contours()` in `spritePoses.ts`). */
    fun contours(f: SpriteFrame): List<DoubleArray> {
        if (f.satellites) {
            return buildList {
                add(f.base)
                f.balls.filter { it.r > 0.01 }.forEach { add(disc(it)) }
            }
        }
        if (f.balls.isEmpty() || f.split < 0.012) return listOf(f.base)
        if (f.flow != null && f.split < 1.0) {
            val row = f.flow == "row"
            val order = if (row) f.balls.sortedBy { it.x } else f.balls
            return order.mapIndexed { i, a ->
                val b = order.getOrNull(i + 1) ?: if (row) null else order[0]
                if (b != null) liquid(a, b) else disc(a)
            }
        }
        val n = f.balls.size
        return f.balls.mapIndexed { i, ball ->
            val previous = 12 * ((i + n - 1) % n) + 6
            val dx = f.base[i * 12]
            val dy = f.base[i * 12 + 1]
            val scale = ball.r / hypot(dx, dy)
            val c = -dy * scale
            val s = dx * scale
            val circlePath = DoubleArray(unitDisc.size) { k ->
                if (k % 2 != 0) ball.y + c * unitDisc[k] + s * unitDisc[k - 1]
                else ball.x + c * unitDisc[k] - s * unitDisc[k + 1]
            }
            if (f.split >= 1.0) return@mapIndexed circlePath
            val petal = DoubleArray(26)
            var p = 0
            for (k in previous until previous + 8) petal[p++] = f.base[k]
            for (k in i * 12 + 2 until i * 12 + 8) petal[p++] = f.base[k]
            val lx = petal[0]
            val ly = petal[1]
            val rx = petal[12]
            val ry = petal[13]
            petal[p++] = rx * 0.66
            petal[p++] = ry * 0.66
            petal[p++] = rx * 0.33
            petal[p++] = ry * 0.33
            petal[p++] = 0.0
            petal[p++] = 0.0
            petal[p++] = lx * 0.33
            petal[p++] = ly * 0.33
            petal[p++] = lx * 0.66
            petal[p++] = ly * 0.66
            petal[p++] = lx
            petal[p] = ly
            blend(petal, circlePath, f.split)
        }
    }

    fun appendContourToPath(
        coords: DoubleArray,
        turn: Double,
        centerX: Float,
        centerY: Float,
        scale: Float,
        dest: Path,
    ) {
        if (coords.size < 2) return
        val c = cos(turn)
        val s = sin(turn)
        fun tx(x: Double, y: Double) = centerX + ((x * c - y * s) * scale).toFloat()
        fun ty(x: Double, y: Double) = centerY + ((x * s + y * c) * scale).toFloat()

        dest.moveTo(tx(coords[0], coords[1]), ty(coords[0], coords[1]))
        var i = 2
        while (i + 5 < coords.size) {
            dest.cubicTo(
                tx(coords[i], coords[i + 1]),
                ty(coords[i], coords[i + 1]),
                tx(coords[i + 2], coords[i + 3]),
                ty(coords[i + 2], coords[i + 3]),
                tx(coords[i + 4], coords[i + 5]),
                ty(coords[i + 4], coords[i + 5]),
            )
            i += 6
        }
        dest.close()
    }
}

/**
 * Live animated Bloom Sprite (Kisara 4-lobe clover / Isla 3-lobe flower / Alice 4-point star).
 * Pauses frame loop automatically when [phase] is [BloomPhase.IDLE] so idle chats cost zero CPU/battery.
 */
@Composable
internal fun BloomSprite(
    agentName: String,
    avatar: String? = null,
    phase: BloomPhase = BloomPhase.IDLE,
    modifier: Modifier = Modifier,
    size: Dp = 40.dp,
    tintOverride: Color? = null,
) {
    val bloom = LocalBloomColors.current
    val formIndex = remember(agentName, avatar) { BloomSpriteEngine.formIndexFor(agentName, avatar) }
    val tint = tintOverride ?: BloomSpriteEngine.spriteColor(formIndex, bloom.isDark)
    val idleFrame = remember(formIndex) { BloomSpriteEngine.spriteFrames(formIndex, BloomPhase.IDLE)[0] }
    var currentFrame by remember(formIndex) { mutableStateOf(idleFrame) }

    LaunchedEffect(formIndex, phase) {
        if (phase == BloomPhase.IDLE && currentFrame === idleFrame) return@LaunchedEffect
        val strip = BloomSpriteEngine.spriteFrames(formIndex, phase)
        val period = BloomSpriteEngine.periodMs(formIndex, phase)
        val from = currentFrame
        val handoffMs = 355.0
        var startNanos = -1L

        while (true) {
            val done = withFrameNanos { frameNanos ->
                if (startNanos < 0L) startNanos = frameNanos
                val elapsedMs = (frameNanos - startNanos) / 1_000_000.0
                val t = (elapsedMs / handoffMs).coerceIn(0.0, 1.0)
                val target = if (period > 0.0) {
                    BloomSpriteEngine.sample(strip, (frameNanos / 1_000_000.0) / period)
                } else {
                    idleFrame
                }
                currentFrame = if (t < 1.0) BloomSpriteEngine.transition(from, target, t) else target
                period <= 0.0 && t >= 1.0
            }
            if (done) {
                currentFrame = idleFrame
                break
            }
        }
    }

    val fgPath = remember { Path() }
    val bgPath = remember { Path() }

    val compact = size <= 18.dp
    Canvas(modifier = modifier.size(size)) {
        val cx = this.size.width / 2f
        val cy = this.size.height / 2f
        val scale = this.size.minDimension / 50f * if (compact) BloomSpriteEngine.chipScale(formIndex) else 1f
        val frame = currentFrame
        val pieces = BloomSpriteEngine.contours(frame)

        fgPath.reset()
        bgPath.reset()
        if (frame.trail.isNotEmpty()) {
            BloomSpriteEngine.appendContourToPath(frame.trail, frame.turn, cx, cy, scale, bgPath)
        }
        pieces.forEachIndexed { idx, contour ->
            BloomSpriteEngine.appendContourToPath(
                coords = contour,
                turn = frame.turn,
                centerX = cx,
                centerY = cy,
                scale = scale,
                dest = if (idx % 2 == 0) fgPath else bgPath,
            )
        }
        if (!bgPath.isEmpty) drawPath(bgPath, color = tint)
        if (!fgPath.isEmpty) drawPath(fgPath, color = tint)
    }
}

internal fun resolveBloomPhase(agent: AgentInfo?, message: ChatMessage? = null): BloomPhase {
    val live = when {
        message != null -> message.status == MessageStatus.STREAMING
        agent != null -> agent.state == RunState.WORKING || agent.state == RunState.WAITING
        else -> false
    }
    if (!live) return BloomPhase.IDLE
    return classifyActivityPhase(agent, message)
}
