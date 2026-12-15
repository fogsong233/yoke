import { Surface } from "../ui/Surface";
import type { ComponentPropsWithoutRef } from "react";
import { ThemeIcon } from "./widgets";

export function FloatingButton({
  icon,
  className,
  ...props
}: ComponentPropsWithoutRef<"button"> & { icon: "edit" | "search" }) {
  return (
    <Surface
      as="button"
      shape="round"
      type="button"
      className={`ui-fab ${className ?? ""}`}
      {...props}
    >
      <ThemeIcon name={icon} />
    </Surface>
  );
}
