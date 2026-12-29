import type { DeviceConfig } from "agent-team-wire/config";
import type { Host } from "agent-team-wire/protocol/host";
import type { RateLimitSnapshot } from "agent-team-wire/protocol/session";
import type { SearchBinding, SearchFilter } from "agent-team-wire/protocol/task-search";
import type { ModelOption } from "agent-team-wire/presets";
import type { PrivateFiles } from "./platform/files";
import type { DeviceRepository } from "./repo/device-file";
import type { LocalEndpoint } from "./transfer/endpoint";

export interface PortableSource {
  readonly id: string;
  apply(): void;
  close(): void;
  hasLocalAgents(backend: "agy" | "qoder"): boolean;
  setSubscribed(subscribed: boolean): void;
  snapshot(): {
    workspaces: ReadonlyArray<{
      id: string;
      name: string;
      projectLink?: { role: string };
    }>;
    projects: readonly object[];
    issues: object;
  };
  request(input: unknown): Promise<{ tag: string; data?: string }>;
  bindSearch(
    binding: SearchBinding,
    invoke: (filter: SearchFilter) => Promise<string>,
    end: () => void,
  ): () => void;
}

export interface DeviceServices {
  files: PrivateFiles;
  localEndpoint: LocalEndpoint;
  repo: DeviceRepository;
  loadConfig(base: string): DeviceConfig & {
    serverEnabled: boolean;
    node: DeviceConfig["node"] & { idle_reap_sec?: number };
  };
  loadDefaultAccount(base: string): string | null;
  saveDefaultAccount(base: string, account: string | null): void;
  settings(base: string, input: unknown, models: readonly ModelOption[]): unknown;
  system(): { snapshot(): { cpuUsage: number; memUsed: number; memTotal: number } };
  openSource?: (
    base: string,
    publish: (frame: Record<string, unknown>) => void,
    host: Host,
    noteQuota: (limits: RateLimitSnapshot) => void,
  ) => PortableSource;
}
