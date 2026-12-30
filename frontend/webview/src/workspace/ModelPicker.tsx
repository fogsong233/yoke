import { t as uiText, useLocale } from "../i18n";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import type { ModelOption } from "../state/useServer";

export const BACKEND_GROUPS: Array<{
  backend: ModelOption["backend"];
  label: string;
  defaultFolded?: boolean;
}> = [
  { backend: "agy", label: "Antigravity" },
  { backend: "codex", label: "Codex" },
  { backend: "claude", label: "Claude", defaultFolded: true },
  { backend: "qoder", label: "Qoder CN", defaultFolded: true },
  { backend: "cursor", label: "Cursor", defaultFolded: true },
  {
    backend: "acp",
    get label() {
      return uiText("harnessAddAcpGroup");
    },
  },
];

export function modelsForHost(
  hosts: ReadonlyArray<{ id: string; models?: ModelOption[] }>,
  hostId: string | undefined,
  fallback: ModelOption[],
): ModelOption[] {
  const host = hostId
    ? hosts.find((h) => h.id === hostId)
    : hosts.length === 1
      ? hosts[0]
      : undefined;
  return host?.models ?? fallback;
}

export function defaultModelId(models: ModelOption[]): string {
  for (const g of BACKEND_GROUPS) {
    const first = models.find((m) => m.backend === g.backend);
    if (first) return first.id;
  }
  return models[0]?.id ?? "";
}

export function backendOfModel(model: string, models: ModelOption[] = []): ModelOption["backend"] {
  const known = models.find((m) => m.id === model)?.backend;
  if (known) return known;
  if (model.startsWith("qoder/")) return "qoder";
  if (model.startsWith("agy/")) return "agy";
  if (model.startsWith("cursor/")) return "cursor";
  if (model.startsWith("gpt-")) return "codex";
  return "claude";
}

function initialFolded(): Record<ModelOption["backend"], boolean> {
  return {
    agy: false,
    qoder: true,
    codex: false,
    claude: true,
    cursor: true,
    acp: false,
  };
}

function Chevron({ rotated = false, size = 12 }: { rotated?: boolean; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 12 12"
      fill="none"
      aria-hidden="true"
      className={rotated ? "rotated" : undefined}
    >
      <path
        d="M3 4.5 6 7.5 9 4.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function RefreshIcon({ spinning = false }: { spinning?: boolean }) {
  return (
    <svg
      width={13}
      height={13}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      className={spinning ? "model-refresh-spin" : undefined}
    >
      <path
        d="M13.5 8a5.5 5.5 0 1 1-1.45-3.73M13.5 2.75v2.75h-2.75"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function ModelPicker({
  models,
  value,
  open,
  onOpenChange,
  onChange,
  onRefresh,
  refreshing = false,
}: {
  models: ModelOption[];
  value: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChange: (modelId: string) => void;
  onRefresh?: () => void;
  refreshing?: boolean;
}) {
  useLocale();
  const [folded, setFolded] = useState<Record<ModelOption["backend"], boolean>>(initialFolded);
  const [menuStyle, setMenuStyle] = useState<CSSProperties | undefined>(undefined);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const prevOpenRef = useRef(open);
  const menuFocusedRef = useRef(false);

  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const el = triggerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const gap = 4;
      const margin = 12;
      const below = window.innerHeight - rect.bottom - margin;
      const above = rect.top - margin;
      if (below >= 220 || below >= above) {
        setMenuStyle({
          left: rect.left,
          width: rect.width,
          top: rect.bottom + gap,
          maxHeight: Math.max(0, Math.min(440, below - gap)),
        });
      } else {
        setMenuStyle({
          left: rect.left,
          width: rect.width,
          bottom: window.innerHeight - rect.top + gap,
          maxHeight: Math.max(0, Math.min(440, above - gap)),
        });
      }
    };
    place();
    const onScroll = (e: Event) => {
      if (menuRef.current?.contains(e.target as Node)) return;
      place();
    };
    const dialog = triggerRef.current?.closest(".dialog");
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(place) : null;
    if (ro && dialog) ro.observe(dialog);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open, value]);

  useEffect(() => {
    if (!open) return;
    menuRef.current
      ?.querySelector<HTMLElement>(".model-picker-option.selected")
      ?.scrollIntoView?.({ block: "nearest" });
  }, [open, value]);

  useEffect(() => {
    if (prevOpenRef.current && !open && menuFocusedRef.current) {
      menuFocusedRef.current = false;
      triggerRef.current?.focus();
    }
    prevOpenRef.current = open;
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        menuFocusedRef.current = false;
        onOpenChange(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [open, onOpenChange]);

  const groups = BACKEND_GROUPS.map((g) => ({
    ...g,
    items: models.filter((m) => m.backend === g.backend),
  })).filter((g) => g.items.length > 0);

  const selected = models.find((m) => m.id === value);
  const selectedGroup = BACKEND_GROUPS.find((g) => g.backend === selected?.backend);

  const visibleIds = groups.flatMap((g) => (folded[g.backend] ? [] : g.items.map((m) => m.id)));

  const stepSelection = (delta: number) => {
    if (visibleIds.length === 0) return;
    const idx = visibleIds.indexOf(value);
    const next =
      idx < 0
        ? delta > 0
          ? visibleIds[0]
          : visibleIds[visibleIds.length - 1]
        : visibleIds[(idx + delta + visibleIds.length) % visibleIds.length];
    onChange(next);
  };

  return (
    <div className="model-picker" ref={rootRef}>
      <div className="model-picker-row">
        <button
          ref={triggerRef}
          type="button"
          className={`model-picker-trigger${open ? " open" : ""}`}
          aria-label={uiText("model")}
          aria-haspopup="listbox"
          aria-expanded={open}
          onClick={() => onOpenChange(!open)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              if (!open) onOpenChange(true);
              else stepSelection(1);
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              if (!open) onOpenChange(true);
              else stepSelection(-1);
            }
          }}
        >
          <span className="model-picker-value clip">{selected?.label ?? value}</span>
          {selectedGroup && (
            <span className={`model-picker-backend mb-${selectedGroup.backend}`}>
              {selectedGroup.label}
            </span>
          )}
          <span className="model-picker-caret" aria-hidden="true">
            <Chevron rotated={open} />
          </span>
        </button>
        {onRefresh && (
          <button
            type="button"
            className="model-picker-refresh"
            aria-label={uiText("refreshModels")}
            title={refreshing ? uiText("refreshingModels") : uiText("refreshModels")}
            disabled={refreshing}
            onClick={onRefresh}
          >
            <RefreshIcon spinning={refreshing} />
          </button>
        )}
      </div>
      {open && (
        <div
          ref={menuRef}
          className="model-picker-menu"
          role="listbox"
          aria-label={uiText("models")}
          style={menuStyle}
          onFocus={() => {
            menuFocusedRef.current = true;
          }}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget)) {
              menuFocusedRef.current = false;
            }
          }}
        >
          {groups.map((g) => {
            const isFolded = folded[g.backend];
            return (
              <div key={g.backend} className="model-picker-group" data-backend={g.backend}>
                <button
                  type="button"
                  className="model-picker-group-head"
                  aria-expanded={!isFolded}
                  onClick={() => setFolded((prev) => ({ ...prev, [g.backend]: !prev[g.backend] }))}
                >
                  <span className="model-picker-arrow" aria-hidden="true">
                    <Chevron rotated={isFolded} size={10} />
                  </span>
                  <span className={`model-picker-group-dot mb-${g.backend}`} aria-hidden="true" />
                  <span className="model-picker-group-label">{g.label}</span>
                  <span className="model-picker-group-count">{g.items.length}</span>
                </button>
                {!isFolded && (
                  <div className="model-picker-options">
                    {g.items.map((m) => {
                      const active = m.id === value;
                      return (
                        <button
                          key={m.id}
                          type="button"
                          role="option"
                          aria-selected={active}
                          data-model={m.id}
                          className={`model-picker-option${active ? " selected" : ""}`}
                          onClick={() => {
                            menuFocusedRef.current = true;
                            onChange(m.id);
                            onOpenChange(false);
                          }}
                        >
                          <span className="clip">{m.label}</span>
                          {active && (
                            <span className="model-picker-check" aria-hidden="true">
                              ✓
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
