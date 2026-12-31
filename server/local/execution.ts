import type { BrowserConfig, LiveBrowserConfig, NodeConfig } from "yoke-wire/config";
import type { QuotaEntry } from "yoke-wire/protocol/device";
import type { Host } from "yoke-wire/protocol/host";
import type { RateLimitSnapshot } from "yoke-wire/protocol/session";
import type { ShareRef, SharedRead } from "yoke-wire/protocol/shares";
import type { TransferEndpoint } from "yoke-wire/protocol/transfer";
import type { SurfacePeerEndpoint } from "../core/transport/browser-peers";
import type { ShareSearch } from "../core/search/tasks";
import type { IceProvider } from "yoke-wire/transport/signal";
import type { AppConfig } from "./config/config";
import type { HarnessConfig, HarnessStatus } from "yoke-wire/protocol/harness";
import type { LibraryTarget } from "../core/library-execution";

export type LocalExecution = {
  shares: ShareSearch & {
    configure(shares: NodeConfig["shares"], connection: AbortSignal): void;
    read(query: SharedRead): Promise<unknown>;
    endpoint(
      ref: ShareRef,
      principal: string,
      connection: AbortSignal,
      ice: IceProvider,
    ): TransferEndpoint;
  };
  endpoint: (cwd: string, id?: string, principal?: string) => TransferEndpoint;
  libraryTarget?(host: Host): LibraryTarget;
  host(id: string, label: string): Host & { setIdleReapSeconds?(seconds: number): void };
  models: { refresh(): Promise<unknown>; close(): void };
  harnesses?: {
    statuses(config?: Record<string, HarnessConfig>): Promise<HarnessStatus[]>;
    install(id: string): boolean;
    reconcile(): void;
    close(): void;
  };
  quota: {
    readonly entries: QuotaEntry[];
    noteCodex(limits: RateLimitSnapshot): void;
    refreshIfStale(): void;
    invalidate(): void;
  };
  browser: {
    init(config: BrowserConfig | null): Promise<void>;
    apply(config: BrowserConfig | null): Promise<void>;
    close(): void;
  };
  openSurface(
    hostId: string,
    config: LiveBrowserConfig | undefined,
    publish: (message: Record<string, unknown>) => void,
  ): {
    signal: SurfacePeerEndpoint["pool"];
    readonly media?: boolean;
    revokeDesktop(): Promise<void>;
    announce(): void;
    close(): void;
    handle(message: unknown): Promise<unknown> | void;
  };
};

export type LocalExecutionFactory = (context: {
  baseDir: string;
  scope: AbortSignal;
  ice: IceProvider;
  config: () => AppConfig;
  modelsChanged: () => void;
  hasLocalAgents: (backend: "agy" | "qoder") => boolean;
}) => LocalExecution;
