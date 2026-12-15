import type { CSSProperties, ReactNode } from "react";
import { formatTokens } from "../../format";
import type { ContextUsage } from "../../state/useServer";

export function ModelMeter({
  context,
  children,
}: {
  context?: ContextUsage | null;
  children: ReactNode;
}) {
  const pct =
    context && context.window > 0
      ? Math.max(0, Math.min(100, Math.round((context.tokens / context.window) * 100)))
      : null;
  const tone = pct == null ? "" : pct >= 90 ? " ctx-high" : pct >= 70 ? " ctx-warn" : "";
  return (
    <span
      className={"bloom-meter" + tone}
      data-full={pct === 100 ? "" : undefined}
      style={pct === null ? undefined : ({ "--ctx": pct + "%" } as CSSProperties)}
    >
      {children}
      {context && pct !== null && (
        <span
          className="bloom-usage"
          title={`Context: ${context.tokens.toLocaleString()} / ${context.window.toLocaleString()} tokens`}
        >
          {formatTokens(context.tokens)} / {formatTokens(context.window)} <strong>{pct}%</strong>
        </span>
      )}
    </span>
  );
}
