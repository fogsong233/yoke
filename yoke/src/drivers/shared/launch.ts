import type { DriverLaunchOptions } from "../../session";
import type { McpServerSpec } from "../../types";

export interface NativeLaunch extends DriverLaunchOptions {
  readonly startupTimeoutMs?: number;
  readonly runtimeEnv?: Readonly<Record<string, string>>;
}

type SdkServer =
  | {
      type: "stdio";
      command: string;
      args?: string[];
      env?: Record<string, string>;
    }
  | {
      type: "http";
      url: string;
      headers?: Record<string, string>;
    };

export function sdkMcpServers(
  servers: NativeLaunch["mcpServers"],
): Record<string, SdkServer> | undefined {
  if (!servers) return;
  return Object.fromEntries(
    Object.entries(servers).map(([name, server]): [string, SdkServer] => {
      if (server.transport === "http")
        return [name, { type: "http", url: server.url, headers: server.headers }];
      if (server.transport === "stdio")
        return [
          name,
          {
            type: "stdio",
            command: server.command,
            args: [...(server.args ?? [])],
            env: server.env,
          },
        ];
      throw new Error("Expected a bridged MCP transport");
    }),
  );
}

export function acpStdioServers(servers: Readonly<Record<string, McpServerSpec>> = {}) {
  return Object.entries(servers).map(([name, server]) => {
    if (server.transport !== "stdio") throw new Error("Expected an ACP stdio MCP transport");
    return {
      name,
      command: server.command,
      args: [...(server.args ?? [])],
      env: Object.entries(server.env ?? {}).map(([name, value]) => ({ name, value })),
    };
  });
}
