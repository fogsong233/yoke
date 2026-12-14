import { createElement, type ComponentPropsWithRef, type JSX } from "react";
import "./surface.css";

type Tag = keyof HTMLElementTagNameMap & keyof JSX.IntrinsicElements;
type SurfaceProps<T extends Tag> = {
  as?: T;
  shape?: "smooth" | "round";
} & Omit<ComponentPropsWithRef<T>, "as" | "shape">;

export function Surface<T extends Tag = "div">({
  as,
  shape = "smooth",
  ...props
}: SurfaceProps<T>) {
  return createElement(as ?? "div", { ...props, "data-surface": shape });
}
