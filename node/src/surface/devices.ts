import { join } from "node:path";
import { z } from "zod";
import type { DirectSurfaceConfig, LiveBrowserConfig } from "yoke-wire/config";
import { surfaceReleaseMessage } from "yoke-wire/protocol/surface";
import type { PoolLinkCommand } from "yoke-wire/transport/pool-signal";
import type { BrowserOwner } from "yoke-wire/transport/peer-owner";
import { devicePeerPool } from "../transport/device-pool";
import { DesktopDriver } from "../desktop/driver";
import { LiveSurface } from "./live";
import { chromeExecutable } from "../browser/driver";

type Publish = (event: { type: string } & Record<string, unknown>) => void;
const target = z.object({ surfaceId: z.string() });
let desktopStopped = false;

export class DeviceSurfaces {
  private readonly entries = new Map<string, LiveSurface>();
  private readonly pool;
  get media() {
    return this.entries.has("desktop:primary");
  }

  async revokeDesktop() {
    const surface = this.entries.get("desktop:primary");
    this.entries.delete("desktop:primary");
    await surface?.revoke();
  }

  constructor(
    baseDir: string,
    private readonly hostId: string,
    config: LiveBrowserConfig | undefined,
    signal: AbortSignal,
    publish: Publish,
    restrictDirectory: (path: string) => void,
    direct?: { config: DirectSurfaceConfig; origin: string },
  ) {
    this.pool = devicePeerPool(signal);
    if (!config) {
      try {
        chromeExecutable();
      } catch {
        return;
      }
      config = { enabled: true, mode: "isolated" };
    }
    const add = (id: string, title: string, root: string, options: LiveBrowserConfig) => {
      const surface = new LiveSurface(root, hostId, options, signal, publish, restrictDirectory, {
        id,
        title,
        ...(id === "desktop:primary" && direct && { direct }),
        onEmergencyStop: () => {
          desktopStopped = true;
          surface.disable();
        },
      });
      this.entries.set(id, surface);
    };
    if (config.enabled) {
      add(
        "browser:default",
        config.mode === "attach"
          ? config.target_id
            ? "Browser · Shared tab"
            : "Browser · Attached"
          : "Browser",
        baseDir,
        config,
      );
      for (const profile of new Set(config.profiles))
        add("browser:" + profile, "Browser · " + profile, join(baseDir, "profiles", profile), {
          ...config,
          mode: "isolated",
        });
    }
    if (config.desktop && !desktopStopped && DesktopDriver.probe())
      add("desktop:primary", "Desktop", baseDir, config);
  }

  signal(owner: BrowserOwner, command: PoolLinkCommand) {
    return this.pool.negotiate(owner, command);
  }
  announce() {
    for (const surface of this.entries.values()) surface.announce();
  }
  handle(raw: unknown) {
    const surface = this.entries.get(target.parse(raw).surfaceId);
    if (surface) return surface.handle(raw);
    const release = surfaceReleaseMessage.safeParse(raw);
    if (release.success && release.data.hostId === this.hostId) return;
    throw Error("Surface unavailable");
  }
  close() {
    for (const surface of this.entries.values()) surface.close();
    this.entries.clear();
  }
}
