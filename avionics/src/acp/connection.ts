import { JsonRpcClient } from "../transport/json-rpc";

export const ACP_PROTOCOL_VERSION = 1;

interface InitializeResult {
  protocolVersion?: number;
  agentInfo?: { version?: string };
  agentCapabilities?: {
    loadSession?: boolean;
    mcpCapabilities?: { http?: boolean };
    sessionCapabilities?: { resume?: object; close?: object };
    promptCapabilities?: { image?: boolean };
  };
}

export class AcpConnection extends JsonRpcClient {
  handshake(
    client: string | { name: string; version: string } = { name: "yoke", version: "1" },
    options: { signal?: AbortSignal; timeoutMs?: number } = {},
  ) {
    const clientInfo = typeof client === "string" ? { name: client, version: "1" } : client;
    return this.request<InitializeResult>(
      "initialize",
      {
        protocolVersion: ACP_PROTOCOL_VERSION,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo,
      },
      options,
    );
  }

  cancel(sessionId: string | null): void {
    this.notify("session/cancel", { sessionId });
  }
}
