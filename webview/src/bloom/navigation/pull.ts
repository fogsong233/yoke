export const phase = (distance: number, width: number) => Math.min(1, distance / (width * 0.24));
export const interactive =
  "a,button,input,select,textarea,summary,label,video,audio,img,[contenteditable],[role=button],[role=link],pre,code,table,.code-block,.table-scroll,.diff-view,.code-view";

export type SentPull = { y: number; phase: number; anchor?: string };

export function committed(distance: number, width: number, speed: number) {
  return (distance > width * 0.24 && speed > -0.4) || (speed > 0.58 && distance > 32);
}

export function paintPull(surface: HTMLElement, width: number, distance: number, closing: boolean) {
  if (!closing) surface.style.setProperty("--sent-phase", String(phase(distance, width)));
  const reach = width * (closing ? 0.48 : 0.18);
  const pull = reach * (1 - Math.exp(-distance / reach));
  surface.style.setProperty("--sent-x", pull + "px");
  surface.style.setProperty("--sent-fade", String(1 - (0.45 * pull) / reach));
}
