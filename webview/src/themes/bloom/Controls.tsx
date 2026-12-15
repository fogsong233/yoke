import { tones } from "./manifest";
import { useSyncExternalStore, type MouseEvent } from "react";
import { getAppearance, subscribeAppearance, updateAppearance } from "../../appearance";
import { BloomIcon } from "./Art";

function reveal(event: MouseEvent, change: Parameters<typeof updateAppearance>[0]) {
  if (
    !document.startViewTransition ||
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
  ) {
    updateAppearance(change);
    return;
  }
  const box = event.currentTarget.getBoundingClientRect();
  const x = event.detail ? event.clientX : box.left + box.width / 2;
  const y = event.detail ? event.clientY : box.top + box.height / 2;
  const radius = Math.hypot(Math.max(innerWidth - x, x), Math.max(innerHeight - y, y));
  const transition = document.startViewTransition(() => updateAppearance(change));
  void transition.ready.then(
    () => {
      document.documentElement.animate(
        { clipPath: [0, radius].map((r) => `circle(${r}px at ${x}px ${y}px)`) },
        {
          duration: 440,
          easing: "cubic-bezier(.2,.8,.2,1)",
          pseudoElement: "::view-transition-new(root)",
        },
      );
    },
    () => {},
  );
}

export function BloomOptions() {
  const { prefs } = useSyncExternalStore(subscribeAppearance, getAppearance);
  const tone = prefs.tone ?? 0;
  return (
    <>
      <div className="bloom-preview">
        <div className="bloom-colors">
          {tones.map((name, i) => (
            <button
              key={name}
              aria-label={name}
              aria-pressed={tone === i}
              onClick={(e) => reveal(e, { tone: i })}
            >
              <span style={{ background: ["#5351dc", "#007865", "#ae3a78", "#aa5411"][i] }}>
                {tone === i && <BloomIcon name="check" />}
              </span>
            </button>
          ))}
          <span>{tones[tone]}</span>
          <button
            aria-label="Reset color to theme default"
            disabled={prefs.tone === undefined}
            onClick={(e) => reveal(e, { tone: undefined })}
          >
            <BloomIcon name="refresh" />
          </button>
        </div>
      </div>
      <div className="bloom-mode">
        Mode
        <button
          aria-label="Reset mode to theme default"
          disabled={prefs.night === undefined}
          onClick={(e) => reveal(e, { night: undefined })}
        >
          <BloomIcon name="refresh" />
        </button>
        {[false, true].map((night) => (
          <button
            key={String(night)}
            aria-label={night ? "Dark" : "Light"}
            aria-pressed={!!prefs.night === night}
            onClick={(e) => reveal(e, { night })}
          >
            <BloomIcon name={night ? "dark_mode" : "light_mode"} />
          </button>
        ))}
      </div>
    </>
  );
}
