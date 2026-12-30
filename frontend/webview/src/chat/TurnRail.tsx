import { t as uiText, useLocale } from "../i18n";
import type { Message } from "../state/useServer";

export function TurnRail({
  turns,
  current,
  onJump,
}: {
  turns: Message[];
  current: string | null;
  onJump: (id: string) => void;
}) {
  useLocale();
  if (turns.length < 2) return null;
  return (
    <nav className="yoke-turn-rail" aria-label={uiText("turns")}>
      {turns.map((turn, index) => {
        const content = turn.content.trim() || turn.forwardRef?.preview || turn.images?.[0]?.name;
        const label = `Turn ${index + 1}${content ? ` · ${content.replace(/\s+/g, " ").slice(0, 80)}` : ""}`;
        return (
          <button
            className="yoke-turn-tick"
            type="button"
            key={turn.id}
            aria-current={turn.id === current || undefined}
            title={label}
            aria-label={label}
            onClick={() => onJump(turn.id)}
          />
        );
      })}
    </nav>
  );
}
