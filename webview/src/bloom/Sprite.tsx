import { useLayoutEffect, useRef } from "react";
import type { AgentInfo, Message } from "../state/useServer";
import { isAgentActive } from "../workspace/agents";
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
const waits = new Map<string, { start: number; users: number }>();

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
    let raf = 0;
    function start() {
      cancelAnimationFrame(raf);
      const moving = !media?.matches;
      const began = performance.now();
      const twin = phase === "Thinking" && forms[index].shape === "star";
      const period = duration[wait ? "StarOrbit" : twin ? "TwinStars" : phase] * forms[index].pace;
      const from = current.current;
      function paint(now: number) {
        const t = moving ? Math.max(0, (now - began) / handoff) : 1;
        let next: Frame;
        if (wait) {
          if (!moving) next = strip[0];
          else if (now < wait.start && from !== idle) next = transition(from, idle, Math.min(t, 1));
          else next = waitOrbit(idle, strip, now - wait.start, period);
        } else {
          const target = sample(strip, moving && period ? now / period : 0.375);
          next = t < 1 ? transition(from, target, t) : target;
        }
        if (next !== current.current) {
          const contours = paths(next);
          layers.forEach((p, i) => p.setAttribute("d", contours[i]));
          current.current = next;
        }
        if (moving && (period || t < 1)) raf = requestAnimationFrame(paint);
        else if (!period) media?.removeEventListener?.("change", start);
      }
      if (moving) raf = requestAnimationFrame(paint);
      else paint(began);
    }
    media?.addEventListener?.("change", start);
    start();
    return () => {
      if (wait && waitId && --wait.users === 0) waits.delete(waitId);
      cancelAnimationFrame(raf);
      media?.removeEventListener?.("change", start);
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
