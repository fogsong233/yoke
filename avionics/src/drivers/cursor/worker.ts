import { Worker } from "node:worker_threads";
import type { AgentOptions, Run, SDKAgent, SDKCustomTool, SDKJsonValue } from "@cursor/sdk";
import type { CursorAgent, CursorRun } from "./session";
import { errorMessage } from "../../transport/json-rpc";
import { abortable } from "../../lifetime";

type SendOptions = NonNullable<Parameters<SDKAgent["send"]>[1]>;
type Updates = Parameters<NonNullable<SendOptions["onDelta"]>>[0];

const WORKER = `
const { parentPort, workerData } = require("node:worker_threads");
const { setGlobalProxyFromEnv } = require("node:http");
setGlobalProxyFromEnv();
const { Agent, Cursor } = require(workerData.sdk);
if (process.env.HTTPS_PROXY || process.env.https_proxy) {
  Cursor.configure({ local: { useHttp1ForAgent: true } });
}
let agent;
let active;
let toolId = 0;
const tools = new Map();
function tool(turn, name, args, context) {
  return new Promise((resolve, reject) => {
    const id = ++toolId;
    tools.set(id, { resolve, reject });
    parentPort.postMessage({ tool: name, turn, id, args, context });
  });
}
parentPort.on("message", async (message) => {
  const { id, method, payload, toolResult, error } = message;
  if (toolResult) {
    const pending = tools.get(id);
    tools.delete(id);
    if (pending) error ? pending.reject(new Error(error.message)) : pending.resolve(message.value);
    return;
  }
  try {
    let value;
    switch (method) {
      case "open":
        agent = payload.id ? await Agent.resume(payload.id, payload.options) : await Agent.create(payload.options);
        value = agent.agentId;
        break;
      case "send": {
        const { options, turn } = payload;
        const customTools = options.local?.customTools;
        for (const [name, definition] of Object.entries(customTools ?? {})) {
          definition.execute = (args, context) => tool(turn, name, args, context);
        }
        options.onDelta = (delta) => parentPort.postMessage({ turn, delta });
        active = { turn, run: await agent.send(payload.input, options) };
        break;
      }
      case "wait":
      case "cancel": {
        const run = active?.turn === payload.turn && active.run;
        if (!run) throw new Error("Cursor turn is no longer active");
        value = method === "wait" ? await run.wait() : await run.cancel();
        break;
      }
      case "close": await agent?.[Symbol.asyncDispose](); break;
    }
    parentPort.postMessage({ id, value });
  } catch (failure) {
    parentPort.postMessage({ id, error: {
      name: failure?.name, message: failure?.message ?? String(failure), code: failure?.code,
    } });
  }
});
`;

interface Reply {
  id?: number;
  turn?: number;
  value?: unknown;
  error?: { message: string; name?: string; code?: string };
  delta?: Updates;
  tool?: string;
  args?: Record<string, SDKJsonValue>;
  context?: Parameters<SDKCustomTool["execute"]>[1];
}

export async function cursorWorker(
  options: AgentOptions,
  env: NodeJS.ProcessEnv,
  id?: string,
  sdk = require.resolve("@cursor/sdk"),
  signal?: AbortSignal,
): Promise<CursorAgent> {
  signal?.throwIfAborted();
  const worker = new Worker(WORKER, { eval: true, env, workerData: { sdk } });
  const pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();
  let sequence = 0;
  let failure: Error | undefined;
  let nextTurn = 0;
  let active:
    | { id: number; updates?: SendOptions["onDelta"]; tools?: Record<string, SDKCustomTool> }
    | undefined;
  const stopped = (error: Error) => {
    failure = error;
    for (const request of pending.values()) request.reject(error);
    pending.clear();
  };
  worker.on("error", stopped);
  worker.on("exit", (code) => stopped(new Error(`Cursor worker exited (${code})`)));
  worker.on("message", (message: Reply) => {
    const turn = active?.id === message.turn ? active : undefined;
    if (message.delta) void turn?.updates?.(message.delta);
    if (message.id === undefined) return;
    if (message.tool) {
      const tools = turn?.tools;
      const tool = tools && Object.hasOwn(tools, message.tool) ? tools[message.tool] : undefined;
      const run = async () => {
        if (!tool) throw new Error("Unknown Cursor tool");
        return tool.execute(message.args ?? {}, message.context ?? {});
      };
      void run().then(
        (value) => {
          if (!failure) worker.postMessage({ id: message.id, toolResult: true, value });
        },
        (error: unknown) => {
          if (!failure)
            worker.postMessage({
              id: message.id,
              toolResult: true,
              error: { message: errorMessage(error) },
            });
        },
      );
      return;
    }
    const request = pending.get(message.id);
    pending.delete(message.id);
    if (message.error)
      request?.reject(Object.assign(new Error(message.error.message), message.error));
    else request?.resolve(message.value);
  });
  function request<T>(method: string, payload?: unknown): Promise<T> {
    if (failure) return Promise.reject(failure);
    const id = ++sequence;
    return new Promise<T>((resolve, reject) => {
      pending.set(id, { resolve: (value) => resolve(value as T), reject });
      try {
        worker.postMessage({ id, method, payload });
      } catch (error) {
        pending.delete(id);
        reject(new Error(errorMessage(error)));
      }
    });
  }
  try {
    const opening = request<string>("open", { id, options });
    const agentId = await (signal ? abortable(opening, signal) : opening);
    return {
      agentId,
      async send(input, options): Promise<CursorRun> {
        const { onDelta, local, ...rest } = options ?? {};
        if (active) throw new Error("Cursor already has an active turn");
        const turn = ++nextTurn;
        const tools = local?.customTools;
        const definitions =
          tools &&
          Object.fromEntries(
            Object.entries(tools).map(([name, { execute: _, ...definition }]) => [
              name,
              definition,
            ]),
          );
        const finish = () => {
          if (active?.id === turn) active = undefined;
        };
        active = { id: turn, updates: onDelta, tools };
        try {
          await request("send", {
            turn,
            input,
            options: { ...rest, local: { ...local, customTools: definitions } },
          });
        } catch (error) {
          finish();
          throw error;
        }
        return {
          wait: () => request<Awaited<ReturnType<Run["wait"]>>>("wait", { turn }).finally(finish),
          cancel: () => request("cancel", { turn }),
        };
      },
      async [Symbol.asyncDispose]() {
        try {
          await abortable(request("close"), AbortSignal.timeout(5_000));
        } finally {
          await worker.terminate();
        }
      },
    };
  } catch (error) {
    await worker.terminate();
    throw error;
  }
}
