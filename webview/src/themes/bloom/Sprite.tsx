import { useLayoutEffect, useRef } from "react";
import type { AgentInfo, Message } from "../../state/useServer";
import { isAgentActive } from "../../workspace/agents";
import { activity } from "./Activity";
import {
  forms,
  paths,
  sample,
  spriteFrames,
  transition,
  waitOrbit,
  type Frame,
} from "./spritePoses";
import "./sprite.css";

export { spriteFrames };

const homes = forms.map((_, i) => paths(spriteFrames(i, "Idle")[0]));

const duration = {
  Idle: 0,
  TwinStars: 2130,
  StarOrbit: 4200,
  Reading: 2800,
  Writing: 2360,
  Running: 1840,
  Thinking: 3390,
  Waiting: 3240,
  Working: 1950,
};

const handoff = 355;
type Wait = { start: number; users: number };
const waits = new Map<string, Wait>();
const loops = new Map<Frame[] | Wait, Frame>();
const outlines = new WeakMap<Frame, string[]>();
const painters = new Set<(now: number) => void>();
const observed = new Map<Element, (visible: boolean) => void>();
let observer: IntersectionObserver | undefined;
let raf = 0;

function tick(now: number) {
  raf = 0;
  loops.clear();
  for (const paint of painters) paint(now);
  if (painters.size) raf = requestAnimationFrame(tick);
}

function watch(el: Element, visible: (value: boolean) => void) {
  if (typeof IntersectionObserver === "undefined") {
    visible(true);
    return;
  }
  observer ??= new IntersectionObserver((entries) => {
    for (const entry of entries) observed.get(entry.target)?.(entry.isIntersecting);
  });
  observed.set(el, visible);
  observer.observe(el);
  return () => {
    observer?.unobserve(el);
    observed.delete(el);
    if (!observed.size) {
      observer?.disconnect();
      observer = undefined;
    }
  };
}

export function BloomSprite({
  agent,
  message,
  size,
}: {
  agent: AgentInfo | Pick<AgentInfo, "name" | "avatar">;
  message?: Message;
  size: number;
}) {
  const known = forms.findIndex(
    ({ name }) => agent.name === name || agent.avatar?.endsWith("/" + name + ".jpg"),
  );
  const index =
    known >= 0
      ? known
      : Array.from(agent.name).reduce((sum, c) => sum + c.charCodeAt(0), 0) % forms.length;
  const info = "id" in agent ? agent : undefined;
  const live = message ? message.status === "streaming" : !!info && isAgentActive(info);
  const phase = live ? activity(info, message) : "Idle";
  const ref = useRef<SVGSVGElement>(null);
  const idle = spriteFrames(index, "Idle")[0];
  const current = useRef<Frame>(idle);
  const home = homes[index];
  const waitId = phase === "Waiting" && forms[index].shape === "star" ? info?.id : undefined;

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || (phase === "Idle" && current.current === idle)) return;
    const layers = el.querySelectorAll("path");
    const drawn = Array.from(layers, (path) => path.getAttribute("d"));
    const strip = spriteFrames(index, phase);
    const media = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const wait = waitId
      ? (waits.get(waitId) ?? {
          start: performance.now() + (current.current === idle ? 0 : handoff),
          users: 0,
        })
      : undefined;
    if (wait && waitId) {
      wait.users++;
      waits.set(waitId, wait);
    }
    const twin = phase === "Thinking" && forms[index].shape === "star";
    const period = duration[wait ? "StarOrbit" : twin ? "TwinStars" : phase] * forms[index].pace;
    let visible = false;
    let began = performance.now();
    let from = current.current;
    function stop() {
      painters.delete(paint);
      if (!painters.size && raf) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
    }
    function paint(now: number) {
      const moving = !media?.matches;
      const t = moving ? Math.max(0, (now - began) / handoff) : 1;
      let next: Frame;
      if (!moving) next = wait ? strip[0] : sample(strip, 0.375);
      else if (wait && now < wait.start && from !== idle)
        next = transition(from, idle, Math.min(t, 1));
      else {
        const key = wait ?? strip;
        let target = loops.get(key);
        if (!target) {
          target = wait
            ? waitOrbit(idle, strip, now - wait.start, period)
            : sample(strip, period ? now / period : 0);
          loops.set(key, target);
        }
        next = !wait && t < 1 ? transition(from, target, t) : target;
      }
      if (next !== current.current) {
        let contours = outlines.get(next);
        if (!contours) {
          contours = paths(next);
          outlines.set(next, contours);
        }
        layers.forEach((path, i) => {
          const d = contours[i];
          if (drawn[i] !== d) {
            path.setAttribute("d", d);
            drawn[i] = d;
          }
        });
        current.current = next;
      }
      if (!moving || (!period && t >= 1)) stop();
    }
    function sync() {
      if (media?.matches) paint(performance.now());
      else if (visible && (period || current.current !== idle)) {
        painters.add(paint);
        if (!raf) raf = requestAnimationFrame(tick);
      } else stop();
    }
    function motionChanged() {
      began = performance.now();
      from = current.current;
      sync();
    }
    media?.addEventListener?.("change", motionChanged);
    const unwatch = watch(el, (value) => {
      visible = value;
      sync();
    });
    if (media?.matches) sync();
    return () => {
      if (wait && waitId && --wait.users === 0) waits.delete(waitId);
      unwatch?.();
      stop();
      media?.removeEventListener?.("change", motionChanged);
    };
  }, [index, phase, idle, waitId]);

  return (
    <span
      className="agent-avatar bloom-sprite"
      data-form={forms[index].name}
      data-current={phase}
      role="img"
      aria-label={agent.name + " · " + phase}
      title={info ? agent.name + " (" + info.model + ")" : agent.name}
      style={{ width: size, height: size }}
    >
      <svg
        className={live ? "sprite-loop" : undefined}
        ref={ref}
        aria-hidden="true"
        viewBox="-26 -26 52 52"
      >
        <path d={home[0]} />
        <path d={home[1]} />
      </svg>
    </span>
  );
}
