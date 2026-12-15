import { useEffect, type RefObject } from "react";
import { bindDesktopDrag } from "./desktopDrag";
import { bindMobileSwipe } from "./mobileSwipe";
import type { SentPull } from "./pull";

export function useDrawerSwipe(
  app: RefObject<HTMLElement | null>,
  enabled: boolean,
  setOpen: (open: boolean) => void,
  setSentOpen?: (open: boolean, pull?: SentPull) => void,
  warmSent?: () => void,
  desktop = false,
) {
  useEffect(() => {
    const root = app.current;
    const drawer = root?.querySelector<HTMLElement>(".sidebar");
    if (!enabled || !root || !drawer) return;
    if (desktop) return setSentOpen && bindDesktopDrag(root, setSentOpen, warmSent);
    return bindMobileSwipe(root, drawer, setOpen, setSentOpen, warmSent);
  }, [app, enabled, setOpen, setSentOpen, warmSent, desktop]);
}
