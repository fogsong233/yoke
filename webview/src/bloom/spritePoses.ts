import type { activity } from "./Activity";

type Phase = ReturnType<typeof activity> | "Idle";
type Profile = [radius: number, neck: number, crown: number, corner: number, shoulder: number];
type Form = {
  name: string;
  pace: number;
  lobes: number;
  angle: number;
  profile: Profile;
  slope: number;
  columns: number[];
  shape: "clover" | "triangle" | "star";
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
    angle: -pi / 12,
    profile: [23.5, 13.25, 6.3, 6.4, 13.25],
    slope: 0.34,
    columns: [1, 2, 0],
    shape: "triangle",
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
const clamp = (q: number) => Math.min(1, Math.max(0, q));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const blend = (a: number[], b: number[], t: number) => a.map((v, i) => lerp(v, b[i], t));
const ease = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
const pulse = (t: number) => Math.sin(pi * t) ** 2;

// One move followed by cubic control points and endpoints, clockwise in screen coordinates.
function outline(n: number, angle: number, [r, neck, crown, corner, shoulder]: Profile) {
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
      ...point(a, r, crown),
      ...point(b, shoulder, -corner),
      ...point(b, neck),
      ...point(b, shoulder, corner),
      ...point(c, r, -crown),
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

function orbit(f: Form, t: number) {
  const triangle = f.shape === "triangle";
  const spin = tau * t * (triangle ? -1 : 1);
  const pitch = (triangle ? 0.69 : 0.76) + 0.09 * Math.sin(spin);
  const bank = f.slope + 0.21 * Math.sin(spin * 2);
  return Array.from({ length: f.lobes }, (_, i) => {
    const offset = f.angle + (tau * i) / f.lobes;
    const a = offset + spin + 0.12 * Math.sin(spin + offset);
    const z = -Math.cos(a) * Math.sin(pitch);
    const scale = 1 / (1 - 0.31 * z);
    const distance = (triangle ? 13.75 : 14.65) * scale;
    const x = distance * Math.sin(a),
      y = -distance * Math.cos(a) * Math.cos(pitch);
    return {
      x: x * Math.cos(bank) - y * Math.sin(bank),
      y: y * Math.cos(bank) + x * Math.sin(bank),
      r: (triangle ? 7.05 : 5.95) * scale * (1 + 0.29 * z),
    };
  });
}

function reading(f: Form, t: number) {
  const scan = tau * t;
  const pitch = 0.79 * Math.sin(scan);
  const width = Math.cos(pitch);
  return Array.from({ length: f.lobes }, (_, i) => {
    const a = f.angle + (tau * i) / f.lobes;
    const z = Math.sin(a) * Math.sin(pitch) - 0.34 * Math.cos(a) * Math.cos(scan);
    const size = 1 / (1 - 0.28 * z);
    const x = Math.sin(a) * width;
    return {
      x: x * 14.6 * size,
      y: -Math.cos(a) * 15.3 * (1 + 0.18 * z) + 2.5 * x * Math.cos(scan),
      r: (f.shape === "triangle" ? 6.75 : 6.2) * size * (1 + 0.23 * z),
    };
  });
}

function writing(f: Form, t: number) {
  const step = f.shape === "triangle" ? 15.8 : 11.65;
  return f.columns.map((index) => {
    const phase = tau * t - pi * 0.36 * index;
    return {
      x: (index - (f.lobes - 1) / 2) * step,
      y: -7.55 * Math.sin(phase),
      r: (f.shape === "triangle" ? 5.9 : 4.7) * (1 + 0.25 * Math.cos(phase)),
    };
  });
}

function running(f: Form, t: number) {
  const roll = tau * t;
  return Array.from({ length: f.lobes }, (_, i) => {
    const origin = f.angle + (tau * i) / f.lobes;
    const weight = (1 + Math.cos(roll - origin)) / 2;
    const a = origin + roll + 0.24 * Math.sin(roll - origin);
    const reach = 14.45 + 1.85 * Math.sin(roll - origin);
    return {
      x: reach * Math.sin(a),
      y: reach * Math.cos(a) * -0.9,
      r: (f.shape === "triangle" ? 4.6 : 3.6) + 4.95 * weight ** 2,
    };
  });
}

function waitingStar(f: Form, t: number) {
  const spin = tau * t - 0.28 * Math.sin(tau * t);
  const a = spin - pi / 4;
  const x = 13.6 * Math.sin(a),
    y = -13.6 * Math.cos(a);
  const scale = 0.45 - 0.036 * Math.cos(a);
  const star = home(f).map((v, k) => v * scale + (k % 2 ? y : x));
  const satellites = Array.from({ length: 3 }, (_, i) => {
    const b = a + ((i + 1) * pi) / 2;
    return { x: 14.85 * Math.sin(b), y: -14.85 * Math.cos(b), r: 5.9 - 1.2 * Math.cos(b) };
  });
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

function petals(f: Form, reach = 14.95, r = 8.65, turn = 0) {
  return Array.from({ length: f.lobes }, (_, i) => {
    const a = f.angle + (tau * i) / f.lobes + turn;
    return { x: reach * Math.sin(a), y: -reach * Math.cos(a), r };
  });
}

function waiting(f: Form, t: number) {
  if (f.shape === "star") return waitingStar(f, t);
  const triangle = f.shape === "triangle";
  const sway = 0.17 * Math.sin(tau * t);
  const dots = triangle ? petals(f, 14.15, 7.3, sway) : petals(f, 14.95, 8.65, sway);
  const group = dots.map(({ x, y, r }, i) => {
    const wave = Math.cos(tau * (t - i / f.lobes));
    const scale = 1 + 0.09 * wave;
    return { x: x * scale, y: y * scale, r: r * (triangle ? 1 + 0.25 * wave : 0.88 + 0.13 * wave) };
  });
  return frame(home(f), group, triangle ? 1 : lerp(cloverGap, 0.85, pulse(t)));
}

function pose(f: Form, phase: Phase, t: number) {
  const mark = home(f);

  switch (phase) {
    case "Idle":
      return f.shape === "clover" ? frame(mark, petals(f), cloverGap) : frame(mark);
    case "Thinking":
      return f.shape === "star" ? twinStars(f, t) : frame(mark, orbit(f, t), 1);
    case "Reading":
      return frame(mark, reading(f, t), 1);
    case "Writing":
      return frame(mark, writing(f, t), 1);
    case "Running":
      return frame(mark, running(f, t), 1);
    case "Waiting":
      return waiting(f, t);
    case "Working":
      return working(f, t);
  }
}

function working(f: Form, t: number) {
  const beat = Math.floor(3 * t),
    u = 3 * t - beat;
  // Material 3 LoadingIndicator uses 650 ms beats with damping ratio .6 and stiffness 200.
  const x = 0.65 * Math.sqrt(200) * u;
  const progress = 1 - Math.exp(-0.6 * x) * (Math.cos(0.8 * x) + 0.75 * Math.sin(0.8 * x));
  const triangle = f.shape === "triangle";
  const turn = ((beat + progress + t) * pi) / 2;
  if (f.shape === "clover") {
    const spread = pulse(t);
    const group = petals(f).map(({ x, y, r }, i) => {
      const depth = Math.sin(f.angle + (tau * i) / f.lobes + turn);
      const scale = 1 + 0.14 * depth * spread;
      return { x: x * scale, y: y * scale, r: lerp(r, 6.45, spread) * scale };
    });
    return frame(home(f), group, lerp(cloverGap, 1, ease(spread * 1.25)), turn);
  }
  const shapes = [
    home(f),
    outline(f.lobes, f.angle, triangle ? [22, 10, 7.3, 3.7, 13.3] : [22, 11, 7, 2, 16]),
    outline(f.lobes, f.angle, triangle ? circle(3, 18.2) : [22, 9, 4.2, 5.5, 9]),
  ];
  const curve = blend(shapes[beat], shapes[(beat + 1) % 3], progress);
  const spread = ease((t - 0.03) / 0.13) * ease((0.4 - t) / 0.13);
  const beads = petals(f, 13.8, 7.1);
  return frame(curve, beads, spread, turn);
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
    // Loose balls stay round until their centres coincide to subpixel precision.
    split: split === 1 && t < 0.999 ? 1 : split * (1 - ease(t)),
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
function contours({ base, balls, split, satellites }: Frame) {
  if (satellites)
    return [
      base,
      ...balls
        .filter((b) => b.r > 0.01)
        .map(({ x, y, r }) => unitDisc.map((v, k) => v * r + (k % 2 ? y : x))),
    ];
  if (!balls.length || split < 0.012) return [base];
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

export function paths(f: Frame) {
  const { turn, trail } = f;
  const c = Math.cos(turn),
    s = Math.sin(turn);
  const round = (n: number) => Math.round(n * 100) / 100;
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
