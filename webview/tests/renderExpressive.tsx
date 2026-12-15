import { render as mount, type RenderOptions } from "@testing-library/react";
import type { ReactNode } from "react";
import { WidgetsContext } from "../src/ui/widgets";
import views from "../src/themes/bloom/views";
function Wrapper({ children }: { children: ReactNode }) {
  return <WidgetsContext.Provider value={views.widgets}>{children}</WidgetsContext.Provider>;
}
export function render(ui: ReactNode, options?: RenderOptions) {
  return mount(ui, { wrapper: Wrapper, ...options });
}
