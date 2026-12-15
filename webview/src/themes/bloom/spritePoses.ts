import type { activity } from "./Activity";

type Phase = ReturnType<typeof activity> | "Idle";
type Profile = [
  radius: number,
  neck: number,
  crown: number,
  corner: number,
  shoulder: number,
  crownHeight?: number,
];
type Form = {
  name: string;
  pace: number;
  lobes: number;
  angle: number;
  profile: Profile;
  slope: number;
  columns: number[];
  shape: "clover" | "flower" | "star";
};
const cloverGap = 0.4;
const pi = Math.PI,
  tau = 2 * pi;
export const forms: Form[] = [
  {
    name: "Kisara",
    pace: 1,
    lobes: 4,
    angle: pi / 4,
    profile: [23.4, 7.1, 7.3, 1.9, 15.35],
    slope: -0.35,
    columns: [2, 3, 1, 0],
    shape: "clover",
  },
  {
    name: "Isla",
    pace: 1.09,
    lobes: 3,
    angle: -pi / 6,
    profile: [13.25, 13.25, 5.5, 5.5, 23.95, 23.95],
    slope: 0.34,
    columns: [1, 2, 0],
    shape: "flower",
  },
  {
    name: "Alice",
    pace: 0.93,
    lobes: 4,
    angle: 0,
    profile: [25, 10.75, 3.15, 6.9, 10.75],
    slope: -0.18,
    columns: [1, 3, 2, 0],
    shape: "star",
  },
];

type Ball = { x: number; y: number; r: number };
export type Frame = {
  base: number[];
  trail: number[];
  balls: Ball[];
  split: number;
  turn: number;
  satellites?: boolean;
  flow?: "row" | "orbit";
};
function frame(
  base: number[],
  balls: Ball[] = [],
  split = 0,
  turn = 0,
  trail: number[] = [],
): Frame {
  return { base, balls, split, turn, trail };
}
function orbitFrame(base: number[], balls: Ball[]): Frame {
  return { ...frame(base, balls, 1), flow: "orbit" };
}
const clamp = (q: number) => Math.min(1, Math.max(0, q));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const blend = (a: number[], b: number[], t: number) => a.map((v, i) => lerp(v, b[i], t));
const ease = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
const pulse = (t: number) => Math.sin(pi * t) ** 2;

// One move followed by cubic control points and endpoints, clockwise in screen coordinates.
function outline(
  n: number,
  angle: number,
  [r, neck, crown, corner, shoulder, crownHeight = r]: Profile,
) {
  const point = (a: number, d: number, offset = 0) => [
    d * Math.sin(a) + offset * Math.cos(a),
    offset * Math.sin(a) - d * Math.cos(a),
  ];
  const path = point(angle, r);
  for (let i = 0; i < n; i++) {
    const a = angle + (tau * i) / n,
      b = a + pi / n,
      c = i === n - 1 ? angle : a + tau / n;
    path.push(
      ...point(a, crownHeight, crown),
      ...point(b, shoulder, -corner),
      ...point(b, neck),
      ...point(b, shoulder, corner),
      ...point(c, crownHeight, -crown),
      ...point(c, r),
    );
  }
  return path;
}

function circle(n: number, r: number): Profile {
  const h = (4 / 3) * r * Math.tan(pi / (4 * n));
  return [r, r, h, h, r];
}

function twinStars(f: Form, t: number) {
  const a = tau * t;
  const round = outline(f.lobes, f.angle, circle(f.lobes, 16));
  const place = (path: number[], x: number, y: number, scale: number) =>
    path.map((v, i) => v * scale + (i % 2 ? y : x));
  const z = Math.sin(a),
    major = 12.7 * Math.cos(a),
    minor = 11.1 * z;
  const x = major * Math.cos(f.slope) - minor * Math.sin(f.slope),
    y = major * Math.sin(f.slope) + minor * Math.cos(f.slope);
  const shape = (side: number) => {
    const d = z * side;
    const reach = side * (1 - 0.24 * d);
    const facing = outline(f.lobes, f.angle + d * 0.31, f.profile);
    return place(blend(facing, round, ease(0.35 - d)), x * reach, y * reach, 0.43 + 0.155 * d);
  };
  return { ...frame(shape(1)), trail: shape(-1) };
}

// Estimate a shared edge gap from the mean chord, then convert each pair's
// chord to an angle. Spread the closure error over the full turn.
function ring(start: number, dots: { reach: number; r: number }[], anchorFirst = false) {
  const n = dots.length;
  const halfChord = Math.sin(pi / n);
  const gap = (2 * dots.reduce((sum, p) => sum + halfChord * p.reach - p.r, 0)) / n;
  const arcs = dots.map(({ reach, r }, i) => {
    const next = dots[(i + 1) % n];
    const chord = r + next.r + gap;
    const cosine = (reach ** 2 + next.reach ** 2 - chord ** 2) / (2 * reach * next.reach);
    return Math.acos(Math.max(-1, Math.min(1, cosine)));
  });
  const scale = tau / arcs.reduce((s, a) => s + a);
  const angles = [0];
  for (let i = 1; i < n; i++) angles.push(angles[i - 1] + arcs[i - 1] * scale);

  // Preserve the group's mean heading unless the waiting star fixes the first slot.
  const shift = anchorFirst ? 0 : angles.reduce((s, a, i) => s + (tau * i) / n - a, 0) / n;
  return dots.map(({ reach, r }, i) => {
    const a = start + shift + angles[i];
    return { x: reach * Math.sin(a), y: -reach * Math.cos(a), r };
  });
}

function orbit(f: Form, t: number) {
  const flower = f.shape === "flower";
  const spin = tau * t * (flower ? -1 : 1);
  const pitch = (flower ? 0.69 : 0.76) + 0.09 * Math.sin(spin);
  const bank = f.slope + 0.115 * Math.sin(spin * 2);
  const dots = Array.from({ length: f.lobes }, (_, i) => {
    const a = f.angle + spin + (tau * i) / f.lobes;
    const z = -Math.cos(a) * Math.sin(pitch);
    return {
      reach: (flower ? 12.7 : 13.35) - 2.65 * z * z - 0.72 * z,
      r: ((flower ? 7.45 : 6.35) * (1 + 0.29 * z)) / (1 - 0.31 * z),
    };
  });
  return ring(f.angle + spin + bank, dots);
}

function reading(f: Form, t: number) {
  const flower = f.shape === "flower";
  const scan = tau * t;
  const pitch = 0.79 * Math.sin(scan);
  const dots = Array.from({ length: f.lobes }, (_, i) => {
    const a = f.angle + (tau * i) / f.lobes;
    const z = Math.sin(a) * Math.sin(pitch) - 0.34 * Math.cos(a) * Math.cos(scan);
    return {
      reach: (flower ? 12.35 : 13.55) - 1.05 * z * z - 0.9 * z,
      r: ((flower ? 7.75 : 6.65) * (1 + 0.23 * z)) / (1 - 0.28 * z),
    };
  });
  return ring(f.angle + 0.18 * Math.cos(scan), dots);
}

function writing(f: Form, t: number) {
  const flower = f.shape === "flower";
  const width = flower ? 42 : 43;
  const row = Array.from({ length: f.lobes }, (_, i) => {
    const phase = tau * t - pi * 0.36 * i;
    return { x: 0, y: -7.1 * Math.sin(phase), r: 1 + 0.25 * Math.cos(phase) };
  });
  const total = row.reduce((s, b) => s + b.r, 0);
  for (const b of row) b.r *= (flower ? 18.1 : 18.9) / total;
  const span = width - row[0].r - row.at(-1)!.r;
  const step = span / (row.length - 1);
  const gaps = row.slice(1).map((p, i) => Math.hypot(step, p.y - row[i].y) - p.r - row[i].r);
  const mean = gaps.reduce((s, g) => s + g) / gaps.length;
  row[0].x = row[0].r - width / 2;
  gaps.forEach((gap, i) => {
    row[i + 1].x = row[i].x + step + mean - gap;
  });
  return f.columns.map((i) => row[i]);
}

function running(f: Form, t: number) {
  const flower = f.shape === "flower";
  const roll = tau * t;
  const dots = Array.from({ length: f.lobes }, (_, i) => {
    const phase = roll - f.angle - (tau * i) / f.lobes;
    const weight = (1 + Math.cos(phase)) / 2;
    return {
      reach: (flower ? 12.15 : 12.8) + 0.85 * Math.sin(phase),
      r: (flower ? 5.95 : 4.45) + 4.9 * weight ** 2,
    };
  });
  return ring(f.angle + roll, dots);
}

function waitingStar(f: Form, t: number) {
  const spin = tau * t - 0.28 * Math.sin(tau * t);
  const a = spin - pi / 4;
  const scale = 0.45 - 0.036 * Math.cos(a);
  const dots = Array.from({ length: 3 }, (_, i) => ({
    reach: 14.15,
    r: 6.25 - 1.15 * Math.cos(a + ((i + 1) * pi) / 2),
  }));
  // A tip takes up more space than a concave side as the upright star orbits.
  const starRadius = scale * lerp(14.8, 24.8, Math.sin(2 * a) ** 2);
  const [center, ...satellites] = ring(a, [{ reach: 13.5, r: starRadius }, ...dots], true);
  const star = home(f).map((v, k) => v * scale + (k % 2 ? center.y : center.x));
  return { ...frame(star, satellites), satellites: true };
}

export function waitOrbit(idle: Frame, strip: Frame[], elapsed: number, period: number) {
  const start = strip[0];
  if (elapsed <= 0) return idle;
  const time = elapsed - 680;
  if (time < 0) {
    return {
      ...start,
      base: blend(idle.base, start.base, ease(elapsed / 390)),
      balls: start.balls.map((b, i) => ({ ...b, r: b.r * ease((elapsed - 185 - i * 95) / 260) })),
    };
  }
  const travel = time < 240 ? (time * time) / 480 : time - 120;
  return sample(strip, travel / period);
}

function home(f: Form) {
  return outline(f.lobes, f.angle, f.profile);
}

function petals(f: Form, reach = 14.95, r = 8.65) {
  return Array.from({ length: f.lobes }, (_, i) => {
    const a = f.angle + (tau * i) / f.lobes;
    return { x: reach * Math.sin(a), y: -reach * Math.cos(a), r };
  });
}

function waiting(f: Form, t: number) {
  if (f.shape === "star") return waitingStar(f, t);
  const flower = f.shape === "flower";
  const sway = 0.17 * Math.sin(tau * t);
  const dots = Array.from({ length: f.lobes }, (_, i) => {
    const wave = Math.cos(tau * (t - i / f.lobes));
    return {
      reach: flower ? 13.05 - 0.56 * wave : 14.95 + 0.8 * wave,
      r: flower ? 8.05 + 1.9 * wave : 7.7 + 1.2 * wave,
    };
  });
  const balls = ring(f.angle + sway, dots);
  return flower
    ? orbitFrame(home(f), balls)
    : frame(home(f), balls, lerp(cloverGap, 0.85, pulse(t)));
}

function pose(f: Form, phase: Phase, t: number): Frame {
  const mark = home(f);

  switch (phase) {
    case "Idle":
      return f.shape === "clover" ? frame(mark, petals(f), cloverGap) : frame(mark);
    case "Thinking":
      return f.shape === "star" ? twinStars(f, t) : orbitFrame(mark, orbit(f, t));
    case "Reading":
      return orbitFrame(mark, reading(f, t));
    case "Writing":
      return { ...frame(mark, writing(f, t), 1), flow: "row" };
    case "Running":
      return orbitFrame(mark, running(f, t));
    case "Waiting":
      return waiting(f, t);
    case "Working":
      return working(f, t);
  }
}

function working(f: Form, t: number): Frame {
  const beat = Math.floor(3 * t),
    u = 3 * t - beat;
  // Material 3 LoadingIndicator uses 650 ms beats with damping ratio .6 and stiffness 200.
  const x = 0.65 * Math.sqrt(200) * u;
  const progress = 1 - Math.exp(-0.6 * x) * (Math.cos(0.8 * x) + 0.75 * Math.sin(0.8 * x));
  const turn = ((beat + progress + t) * pi) / 2;
  if (f.shape === "clover") {
    const spread = pulse(t);
    const dots = Array.from({ length: f.lobes }, (_, i) => {
      const depth = Math.sin(f.angle + (tau * i) / f.lobes + turn);
      return {
        reach: 14.95 - spread * (1.1 + 0.62 * depth),
        r: lerp(8.65, 7.1, spread) * (1 + 0.14 * depth * spread),
      };
    });
    return frame(home(f), ring(f.angle, dots), lerp(cloverGap, 1, ease(spread * 1.25)), turn);
  }
  const flower = f.shape === "flower";
  const fold = ease(t / 0.1) * ease((1 - t) / 0.12);
  const open = ease((t - 0.085) / 0.225) * ease((0.87 - t) / 0.24);
  const round = outline(f.lobes, f.angle, circle(f.lobes, 18));
  const group = petals(f, open * (flower ? 13.45 : 14.05), lerp(18, flower ? 9.1 : 7.6, open));
  return { ...frame(blend(home(f), round, fold), group, open, turn), flow: "orbit" };
}

const strips = new Map<string, Frame[]>();
export function spriteFrames(index: number, phase: Phase) {
  const key = index + phase;
  let frames = strips.get(key);
  if (!frames) {
    frames = Array.from({ length: phase === "Idle" ? 1 : 24 }, (_, i) =>
      pose(forms[index], phase, i / 24),
    );
    strips.set(key, frames);
  }
  return frames;
}

export function sample(strip: Frame[], time: number) {
  const pos = (time % 1) * strip.length,
    i = Math.floor(pos),
    t = pos - i;
  if (strip.length === 1 || !t) return strip[i];
  const at = (k: number) => strip[(i + k + strip.length) % strip.length];
  const a = at(-1),
    b = at(0),
    c = at(1),
    d = at(2);
  // Periodic Catmull-Rom keeps the tangent continuous through the loop boundary.
  const prev = (-t * (1 - t) ** 2) / 2,
    next = (-(1 - t) * t * t) / 2,
    u = ease(t);
  const smooth = (v0: number, v1: number, v2: number, v3: number) =>
    lerp(v1, v2, u) + prev * (v0 - v2) + next * (v3 - v1);

  const balls = b.balls.map((v, k) => {
    const value = (key: keyof Ball) =>
      smooth(a.balls[k][key], v[key], c.balls[k][key], d.balls[k][key]);
    return { x: value("x"), y: value("y"), r: value("r") };
  });
  const turn = (offset: number) => at(offset).turn + tau * Math.floor((i + offset) / strip.length);
  return {
    ...b,
    base: b.base.map((v, k) => smooth(a.base[k], v, c.base[k], d.base[k])),
    balls,
    split: clamp(smooth(a.split, b.split, c.split, d.split)),
    turn: strip.at(-1)!.turn ? smooth(turn(-1), b.turn, turn(1), turn(2)) : 0,
    trail: b.trail.map((v, k) => smooth(a.trail[k], v, c.trail[k], d.trail[k])),
  };
}

function gather(shape: Frame, t: number) {
  if (t === 0) return shape;
  const { base, balls, split } = shape;
  if (!shape.flow && split > 0) {
    if (t < 0.16) return { ...shape, split: lerp(split, 1, ease(t / 0.16)) };
    t = (t - 0.16) / 0.84;
  }
  const flow = shape.flow ?? (split > 0 ? "orbit" : undefined);
  const n = (base.length - 2) / 12;
  const angle = Math.atan2(base[0] - base[6 * n], base[6 * n + 1] - base[1]);
  const dot = outline(n, angle, circle(n, 8.5));
  const group = balls.map(({ x, y, r }) => ({
    x: x * (1 - t),
    y: y * (1 - t),
    r: shape.satellites ? r * (1 - t) : lerp(r, 8.5, t),
  }));
  return {
    ...shape,
    base: blend(base, dot, t),
    balls: group,
    flow,
    split: flow ? clamp((shape.flow ? split : 1) * (1 - t)) : 0,
    trail: shape.trail.map((v) => v * (1 - t)),
  };
}

export function transition(from: Frame, to: Frame, t: number) {
  if (t < 0.38) return gather(from, ease(t / 0.38));
  const u = (t - 0.38) / 0.62;
  return gather(to, (1 - u) ** 2 * (1 - 1.3 * u));
}

const unitDisc = outline(2, -pi / 2, circle(2, 1));

// One petal and its ball share four cubic segments. The two inside edges
// meet at the origin when joined, then round off as the petal separates.
function contours({ base, balls, split, satellites, flow }: Frame) {
  if (satellites) return [base, ...balls.filter((b) => b.r > 0.01).map(disc)];
  if (!balls.length || split < 0.012) return [base];
  if (flow && split < 1) {
    const row = flow === "row";
    const order = row ? [...balls].sort((a, b) => a.x - b.x) : balls;
    return order.map((a, i) => {
      const b = order[i + 1] ?? (row ? undefined : order[0]);
      return b ? liquid(a, b) : disc(a);
    });
  }
  const n = balls.length;
  return balls.map(({ x, y, r }, i) => {
    const previous = 12 * ((i + n - 1) % n) + 6;
    const dx = base[i * 12],
      dy = base[i * 12 + 1];
    const scale = r / Math.hypot(dx, dy);
    const c = -dy * scale,
      s = dx * scale;
    const circlePath = unitDisc.map((v, k) =>
      k % 2 ? y + c * v + s * unitDisc[k - 1] : x + c * v - s * unitDisc[k + 1],
    );
    if (split === 1) return circlePath;
    const petal = base.slice(previous, previous + 8).concat(base.slice(i * 12 + 2, i * 12 + 8));
    const [lx, ly] = petal,
      [rx, ry] = petal.slice(-2);
    petal.push(
      rx * 0.66,
      ry * 0.66,
      rx * 0.33,
      ry * 0.33,
      0,
      0,
      lx * 0.33,
      ly * 0.33,
      lx * 0.66,
      ly * 0.66,
      lx,
      ly,
    );
    return blend(petal, circlePath, split);
  });
}

// Make the neck from three cubics of a clamped, uniform B-spline. Matching
// the normal offset of the second handle to the circle keeps its curvature at the join.
function liquid(a: Ball, b: Ball) {
  const dx = b.x - a.x,
    dy = b.y - a.y;
  const d = Math.hypot(dx, dy);
  const gap = d - a.r - b.r;
  const reach = Math.min(2.9, 0.4 * Math.min(a.r, b.r));
  if (gap >= reach) return disc(a);
  if (d <= Math.abs(a.r - b.r) + 0.015) return disc(b.r > a.r ? b : a);
  // Narrow the waist first. Keep the shoulders on the spheres until just before release.
  const stretch = clamp(gap / reach);
  const tension = 0.355 - 0.11 * ease(stretch);
  const recoil = ease((stretch - 0.69) / 0.31);
  function contact(r: number, q: number) {
    const meet = Math.min(1, (d * d + r * r - q * q) / (2 * d * r));
    return Math.acos(lerp(meet, (r - q) / d, tension));
  }
  const left = contact(a.r, b.r),
    right = contact(b.r, a.r);
  const span = d - a.r * Math.cos(left) - b.r * Math.cos(right);
  const side = (x: number, r: number, theta: number, dir: number) => {
    const c = Math.cos(theta),
      s = Math.sin(theta);
    const length = Math.min(span * 0.395, r * s * 0.765);
    const handle = Math.min(length * 0.34, r * 0.19);
    const inward = (3 * handle * handle) / r;
    const tip = x + dir * r * c,
      h = r * s;
    return [
      [tip, h],
      [tip + dir * s * handle, h - c * handle],
      [tip + dir * (s * length - c * inward), h - c * length - s * inward],
    ];
  };
  const [p0, p1, p2] = side(0, a.r, left, 1),
    [p5, p4, p3] = side(d, b.r, right, -1);
  const mix = (p: number[], q: number[], t = 0.5) => [lerp(p[0], q[0], t), lerp(p[1], q[1], t)];
  const c1 = mix(p1, p2),
    c2 = mix(p2, p3, 1 / 3),
    c3 = mix(p2, p3, 2 / 3),
    c4 = mix(p3, p4);
  const neck = pinch([p0, p1, c1, mix(c1, c2), c2, c3, mix(c3, c4), c4, p4, p5], recoil * 0.94);
  const at = (x: number, y: number) => [a.x + (dx * x - dy * y) / d, a.y + (dy * x + dx * y) / d];
  const path = neck.flatMap(([x, y]) => at(x, -y));
  function rim(x: number, r: number, start: number, end: number) {
    const count = Math.ceil((end - start) / (pi / 2));
    const step = (end - start) / count,
      h = (4 / 3) * r * Math.tan(step / 4);
    const point = (v: number, t: number) =>
      at(x + r * Math.cos(v) - t * Math.sin(v), r * Math.sin(v) + t * Math.cos(v));
    for (let k = 0; k < count; k++) {
      const v = start + k * step;
      path.push(...point(v, h), ...point(v + step, -h), ...point(v + step, 0));
    }
  }
  rim(d, b.r, right - pi, pi - right);
  for (let i = neck.length - 2; i >= 0; i--) path.push(...at(neck[i][0], neck[i][1]));
  rim(0, a.r, left, tau - left);
  path[path.length - 2] = path[0];
  path[path.length - 1] = path[1];
  return path;
}

// Subdivide the three neck cubics before applying a compact cubic B-spline.
// Its value and first two derivatives vanish at both ends of the affected span.
function pinch(points: number[][], amount: number) {
  if (!amount) return points;
  const half = (x: number[], y: number[]) => [(x[0] + y[0]) / 2, (x[1] + y[1]) / 2];
  const result = [points[0]];
  for (let i = 0; i < points.length - 1; i += 3) {
    const a = half(points[i], points[i + 1]),
      b = half(points[i + 1], points[i + 2]),
      c = half(points[i + 2], points[i + 3]);
    const l = half(a, b),
      r = half(b, c);
    result.push(a, l, half(l, r), r, c, points[i + 3]);
  }
  const depth = amount * result[9][1];
  for (const [i, weight] of [0.25, 0.5, 1, 1, 1, 0.5, 0.25].entries())
    result[i + 6][1] -= weight * depth;
  return result;
}

function disc({ x, y, r }: Ball) {
  return unitDisc.map((v, k) => v * r + (k % 2 ? y : x));
}

export function paths(f: Frame) {
  const { turn, trail } = f;
  const c = Math.cos(turn),
    s = Math.sin(turn);
  const precision = f.flow && f.split < 1 ? 1000 : 100;
  const round = (n: number) => Math.round(n * precision) / precision;
  function d(p: number[]) {
    if (!p.length) return "";
    let path = "";
    for (let i = 0; i < p.length; i += 2) {
      path +=
        (i === 0 ? "M" : i === 2 ? "C" : " ") +
        round(p[i] * c - p[i + 1] * s) +
        " " +
        round(p[i] * s + p[i + 1] * c);
    }
    return path + "Z";
  }
  const pieces = contours(f);
  const pair = ["", d(trail)];
  pieces.forEach((path, i) => {
    pair[i % 2] += d(path);
  });
  return pair;
}
