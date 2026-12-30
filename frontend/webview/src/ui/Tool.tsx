import { useState, type ReactNode, type ComponentProps } from "react";
import { Icon } from "./icons";
import { ContextMenu } from "./overlays";

export function Tool({
  label,
  icon,
  children,
  ...props
}: Omit<ComponentProps<"button">, "title"> & {
  label: string;
  icon?: string;
  children?: ReactNode;
}) {
  return (
    <button type="button" className="icon-button" {...props} aria-label={label} title={label}>
      {icon ? <Icon name={icon} size={15} /> : children}
    </button>
  );
}

export function Menu({
  label,
  items,
  icon = "more",
}: { icon?: string } & Pick<ComponentProps<typeof ContextMenu>, "label" | "items">) {
  const [anchor, set] = useState<HTMLElement>();
  return (
    <>
      <Tool
        label={label}
        icon={icon}
        aria-haspopup="menu"
        aria-expanded={!!anchor}
        onClick={(e) => set(anchor ? undefined : e.currentTarget)}
      />
      {anchor && (
        <ContextMenu
          label={label}
          anchor={anchor}
          above={anchor.getBoundingClientRect().top > window.innerHeight / 2}
          below={anchor.getBoundingClientRect().top > window.innerHeight / 2 ? undefined : anchor}
          items={items}
          onClose={() => set(undefined)}
        />
      )}
    </>
  );
}
