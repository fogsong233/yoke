import { setImmediate } from "node:timers/promises";
import { describe, expect, it, vi } from "vitest";
import {
  AcpConnection,
  createAcpDriver,
  createAcpServer,
  createAvionics,
  type AcpServerOptions,
  type ApprovalHandler,
} from "../src";

import { pipe } from "./fixtures/acp-pipe";

const spec = { driver: "standin", cwd: process.cwd() };
const create = { cwd: spec.cwd, mcpServers: [] };
const request = (sessionId: string, text: string) => ({
  sessionId,
  prompt: [{ type: "text", text }],
});

function setup(
  config: Pick<AcpServerOptions, "forwardPermissions" | "maxSessions"> = {},
  approve?: ApprovalHandler,
) {
  const link = pipe();
  const messages: unknown[] = [];
  const received: unknown[] = [];
  const peers: AcpConnection[] = [];
  const decisions: unknown[] = [];
  const waiting = new Map<AcpConnection, () => void>();
  const driver = createAcpDriver({
    id: spec.driver,
    command: "local",
    capabilities: {
      steer: "none",
      effort: [],
      fastMode: false,
      attachments: [],
      mcp: [],
      backgroundTasks: false,
      scheduledWake: false,
      autoUpdate: false,
    },
    connect: () => {
      const pair = pipe();
      const peer = new AcpConnection(pair.server, {
        request: async (method, params) => {
          switch (method) {
            case "initialize":
              return { protocolVersion: 1 };
            case "session/new":
              return { sessionId: "actual" };
            case "session/prompt": {
              received.push(params);
              const done = new Promise<void>((resolve) => waiting.set(peer, resolve));
              const update = (update: object) =>
                peer.notify("session/update", { sessionId: "actual", update });
              const toolCall = {
                toolCallId: "t",
                name: "read",
                title: "Reading one",
                rawInput: { file: "one" },
              };
              update({ sessionUpdate: "tool_call", ...toolCall, status: "pending" });
              const result = await peer.request("session/request_permission", {
                sessionId: "actual",
                toolCall,
                options: [
                  { name: "Reject", kind: "reject_once", optionId: "no" },
                  { name: "Allow", kind: "allow_once", optionId: "yes" },
                ],
              });
              decisions.push(result);
              update({ sessionUpdate: "tool_call_update", toolCallId: "t", status: "in_progress" });
              update({
                sessionUpdate: "tool_call_update",
                toolCallId: "t",
                status: "completed",
                rawOutput: { lines: 1 },
              });
              update({
                sessionUpdate: "agent_message_chunk",
                content: { type: "text", text: "response" },
              });
              update({ sessionUpdate: "usage_update", used: 10, size: 100 });
              await done;
              waiting.delete(peer);
              return { stopReason: "end_turn" };
            }
            default:
              throw new Error(method);
          }
        },
        notification(method) {
          if (method === "session/cancel") waiting.get(peer)?.();
        },
        close: () => waiting.get(peer)?.(),
      });
      peers.push(peer);
      return pair.client;
    },
  });
  const avionics = createAvionics({ drivers: [driver], scheduling: { concurrency: 1 }, approve });
  const server = createAcpServer(link.server, { avionics, spec, ...config });
  const permission = vi.fn((_params: unknown): Promise<unknown> =>
    Promise.resolve({ outcome: { outcome: "selected", optionId: "yes" } }),
  );
  const client = new AcpConnection(link.client, {
    notification: (method, params) => messages.push({ method, ...params }),
    request: (method, params) => {
      if (method !== "session/request_permission") return Promise.reject(new Error(method));
      return permission(params);
    },
  });
  const open = async () =>
    (await client.request<{ sessionId: string }>("session/new", create)).sessionId;
  const finish = (index = 0) => waiting.get(peers[index])!();
  return {
    client,
    server,
    open,
    finish,
    peers,
    messages,
    permission,
    received,
    decisions,
    late: link.late,
  };
}

describe("ACP server", () => {
  it("negotiates v1 and accepts only the host's workspace, tools and text prompts", async () => {
    const { client, server, open, peers } = setup({ maxSessions: 1 });
    try {
      await expect(open()).rejects.toMatchObject({ error: { code: -32600 } });
      await expect(client.request("initialize", { protocolVersion: 2 })).resolves.toEqual({
        protocolVersion: 1,
        agentCapabilities: { sessionCapabilities: { close: {} } },
        authMethods: [],
      });
      await expect(client.request("session/load", {})).rejects.toMatchObject({
        error: { code: -32601 },
      });
      for (const override of [
        { cwd: "." },
        { mcpServers: [{ command: "ignored" }] },
        { additionalDirectories: ["."] },
        { systemPrompt: "unsafe" },
      ])
        await expect(
          client.request("session/new", { ...create, ...override }),
        ).rejects.toMatchObject({ error: { code: -32602 } });
      const sessionId = await open();
      await expect(open()).rejects.toThrow(/limit/);
      await expect(
        client.request("session/prompt", { sessionId, prompt: [{ type: "image" }] }),
      ).rejects.toMatchObject({ error: { code: -32602 } });
      expect(peers).toHaveLength(0);
      await client.request("session/close", { sessionId });
      await client.request("session/close", { sessionId });
      await expect(
        client.request("session/prompt", request(sessionId, "late")),
      ).rejects.toMatchObject({ error: { code: -32002 } });
      expect(await open()).not.toBe(sessionId);
    } finally {
      await server.close();
    }
  });

  it("round-trips structured tool calls and approvals without exposing the driver session id", async () => {
    const { client, open, finish, server, permission, received, decisions, messages } = setup({
      forwardPermissions: true,
    });
    try {
      await client.handshake();
      const sessionId = await open();
      const done = client.request("session/prompt", {
        sessionId,
        prompt: [
          { type: "text", text: "part " },
          { type: "text", text: "two" },
        ],
      });
      await setImmediate();
      expect(received).toEqual([request("actual", "part two")]);
      expect(permission.mock.calls[0]?.[0]).toMatchObject({
        sessionId,
        toolCall: {
          toolCallId: "t",
          name: "read",
          title: "Reading one",
          rawInput: { file: "one" },
        },
      });
      expect(decisions).toEqual([{ outcome: { outcome: "selected", optionId: "yes" } }]);
      finish();
      expect(await done).toEqual({ stopReason: "end_turn" });
      const expected = [
        {
          sessionUpdate: "tool_call",
          toolCallId: "t",
          name: "read",
          title: "Reading one",
          status: "pending",
          rawInput: { file: "one" },
        },
        { sessionUpdate: "tool_call_update", toolCallId: "t", status: "in_progress" },
        {
          sessionUpdate: "tool_call_update",
          toolCallId: "t",
          status: "completed",
          rawOutput: { lines: 1 },
        },
        { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "response" } },
        { sessionUpdate: "usage_update", used: 10, size: 100 },
      ];
      expect(messages).toMatchObject(
        expected.map((update) => ({ method: "session/update", sessionId, update })),
      );
    } finally {
      await server.close();
    }
  });

  it("preserves local decisions, rejects overlapping prompts and cancels queued work without launching another agent", async () => {
    const { client, open, server, permission, peers, received, decisions, finish } = setup(
      {},
      () => ({
        optionId: "no",
      }),
    );
    try {
      await client.handshake();
      const first = await open();
      const second = await open();
      const active = client.request("session/prompt", request(first, "run"));
      const queued = client.request("session/prompt", request(second, "queued"));
      await expect(client.request("session/prompt", request(first, "duplicate"))).rejects.toThrow(
        /busy/,
      );
      client.cancel(second);
      expect(await queued).toEqual({ stopReason: "cancelled" });
      await setImmediate();
      expect(permission).not.toHaveBeenCalled();
      expect(decisions).toEqual([{ outcome: { outcome: "selected", optionId: "no" } }]);
      client.cancel(first);
      expect(await active).toEqual({ stopReason: "cancelled" });
      expect(received).toHaveLength(1);
      const next = client.request("session/prompt", request(first, "again"));
      await setImmediate();
      finish();
      expect(await next).toEqual({ stopReason: "end_turn" });
      expect(received).toHaveLength(2);
      expect(peers).toHaveLength(1);
    } finally {
      await server.close();
    }
  });

  it("isolates delayed permissions when a cancelled turn's tool id is reused", async () => {
    const { client, server, open, permission, decisions, finish } = setup({
      forwardPermissions: true,
    });
    try {
      await client.handshake();
      const sessionId = await open();
      let allow!: () => void;
      let deny!: () => void;
      permission
        .mockReturnValueOnce(
          new Promise((resolve) => {
            allow = () => resolve({ outcome: { outcome: "selected", optionId: "yes" } });
          }),
        )
        .mockReturnValueOnce(
          new Promise((resolve) => {
            deny = () => resolve({ outcome: { outcome: "selected", optionId: "no" } });
          }),
        );
      const pending = client.request("session/prompt", request(sessionId, "first"));
      await setImmediate();
      expect(permission).toHaveBeenCalledTimes(1);
      client.cancel(sessionId);
      expect(await pending).toEqual({ stopReason: "cancelled" });
      expect(decisions).toEqual([{ outcome: { outcome: "cancelled" } }]);
      const next = client.request("session/prompt", request(sessionId, "second"));
      await setImmediate();
      expect(permission).toHaveBeenCalledTimes(2);
      allow();
      await setImmediate();
      expect(decisions).toHaveLength(1);
      deny();
      finish();
      expect(await next).toEqual({ stopReason: "end_turn" });
      expect(decisions[1]).toEqual({ outcome: { outcome: "selected", optionId: "no" } });
    } finally {
      await server.close();
    }
  });

  it("declines an unoffered option and discards delayed approval after the session closes", async () => {
    const { client, server, open, permission, decisions, finish, peers } = setup({
      forwardPermissions: true,
    });
    try {
      await client.handshake();
      const sessionId = await open();
      permission.mockResolvedValueOnce({ outcome: { outcome: "selected", optionId: "unknown" } });
      const first = client.request("session/prompt", request(sessionId, "unknown"));
      await setImmediate();
      expect(decisions).toEqual([{ outcome: { outcome: "cancelled" } }]);
      finish();
      await first;
      let allow!: () => void;
      permission.mockReturnValueOnce(
        new Promise((resolve) => {
          allow = () => resolve({ outcome: { outcome: "selected", optionId: "yes" } });
        }),
      );
      const pending = client.request("session/prompt", request(sessionId, "waiting"));
      await setImmediate();
      expect(permission).toHaveBeenCalledTimes(2);
      await client.request("session/close", { sessionId });
      expect(await pending).toEqual({ stopReason: "cancelled" });
      allow();
      await setImmediate();
      expect(peers[0].closed).not.toBeNull();
      expect(decisions).toHaveLength(1);
    } finally {
      await server.close();
    }
  });

  it("drains disconnected sessions and never writes late replies", async () => {
    const { client, open, server, peers, late } = setup();
    await client.handshake();
    const sessionId = await open();
    const pending = client.request("session/prompt", request(sessionId, "disconnect"));
    await setImmediate();
    const stopped = expect(pending).rejects.toThrow(/closed/);
    client.close();
    await stopped;
    await server.close();
    await setImmediate();
    expect(peers[0].closed).not.toBeNull();
    expect(late).not.toHaveBeenCalled();
  });
});
