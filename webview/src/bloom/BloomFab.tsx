import { Surface } from "../ui/Surface";
import type { ComponentPropsWithoutRef } from "react";
import { BloomIcon } from "./Art";

export function BloomFab({
  icon,
  className,
  ...props
}: ComponentPropsWithoutRef<"button"> & { icon: "edit" | "search" }) {
  return (
    <Surface
      as="button"
      shape="round"
      type="button"
      className={`bloom-fab ${className ?? ""}`}
      {...props}
    >
      <BloomIcon name={icon} />
    </Surface>
  );
}
