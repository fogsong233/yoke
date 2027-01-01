import type { DeviceConfig } from "yoke-wire/config";
import type { Host } from "yoke-wire/protocol/host";
import type { RateLimitSnapshot } from "yoke-wire/protocol/session";
import type { SearchBinding, SearchFilter } from "yoke-wire/protocol/task-search";
import type { ModelOption } from "yoke-wire/presets";
import type { PrivateFiles } from "./platform/files";
import type { DeviceRepository } from "./repo/device-file";
import type { LocalEndpoint } from "./transfer/endpoint";
import type { HarnessConfig, HarnessStatus } from "yoke-wire/protocol/harness";
import type { UsageDelivery, fingerprintRunProgress } from "yoke-wire/protocol/usage";

export interface PortableSource {
  readonly id: string;
  apply(): void;
  close(): void;
  hasLocalAgents(backend: "agy" | "qoder"): boolean;
  setSubscribed(subscribed: boolean): void;
  connectDevices(
    input: unknown,
    call: (method: string, payload: unknown, timeoutMs?: number) => Promise<unknown>,
  ): void;
  session(input: unknown): unknown;
  permissionEnded(input: unknown): void;
  surface(
    input: unknown,
    call: (method: string, payload: unknown) => Promise<unknown>,
  ): Promise<void>;
  usage(
    message: unknown,
    signal: AbortSignal,
    sendProgress?: (frame: ReturnType<typeof fingerprintRunProgress.parse>) => void,
  ): Promise<unknown>;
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
  settings(
    base: string,
    input: unknown,
    models: readonly ModelOption[],
    harnesses?: {
      editable: boolean;
      statuses(config?: Record<string, HarnessConfig>): Promise<HarnessStatus[]>;
      install(id: string): boolean;
    },
  ): Promise<unknown>;
  system(): { snapshot(): { cpuUsage: number; memUsed: number; memTotal: number } };
  usageOutbox?: (base: string) => {
    record(center: string, entry: UsageDelivery): void;
    next(center: string, after: number): { position: number; entry: UsageDelivery } | undefined;
    confirm(center: string, id: string): void;
  };
  closeUsageOutbox?: (base: string) => void;
  openSource?: (
    base: string,
    publish: (frame: Record<string, unknown>) => void,
    host: Host,
    noteQuota: (limits: RateLimitSnapshot) => void,
  ) => PortableSource;
}
