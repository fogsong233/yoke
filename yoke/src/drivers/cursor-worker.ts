import { Worker } from "node:worker_threads";
import type { AgentOptions, Run, SDKAgent, SDKCustomTool, SDKJsonValue } from "@cursor/sdk";
import type { CursorAgent, CursorRun } from "./cursor";
import { errorMessage } from "../rpc";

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
let run;
let toolId = 0;
const tools = new Map();
function tool(name, args, context) {
  return new Promise((resolve, reject) => {
    const id = ++toolId;
    tools.set(id, { resolve, reject });
    parentPort.postMessage({ tool: name, id, args, context });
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
        const options = payload.options;
        const customTools = options.local?.customTools;
        for (const [name, definition] of Object.entries(customTools ?? {})) {
          definition.execute = (args, context) => tool(name, args, context);
        }
        options.onDelta = (delta) => parentPort.postMessage({ delta });
        run = await agent.send(payload.input, options);
        break;
      }
      case "wait": value = await run.wait(); break;
      case "cancel": await run.cancel(); break;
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
): Promise<CursorAgent> {
  const worker = new Worker(WORKER, { eval: true, env, workerData: { sdk } });
  const pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();
  let sequence = 0;
  let failure: Error | undefined;
  let updates: SendOptions["onDelta"];
  let tools: Record<string, SDKCustomTool> | undefined;
  const stopped = (error: Error) => {
    failure = error;
    for (const request of pending.values()) request.reject(error);
    pending.clear();
  };
  worker.on("error", stopped);
  worker.on("exit", (code) => stopped(new Error(`Cursor worker exited (${code})`)));
  worker.on("message", (message: Reply) => {
    if (message.delta) void updates?.(message.delta);
    if (message.id === undefined) return;
    if (message.tool) {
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
    const agentId = await request<string>("open", { id, options });
    return {
      agentId,
      async send(input, options): Promise<CursorRun> {
        const { onDelta, local, ...rest } = options ?? {};
        updates = onDelta;
        tools = local?.customTools;
        const definitions =
          tools &&
          Object.fromEntries(
            Object.entries(tools).map(([name, { execute: _, ...definition }]) => [
              name,
              definition,
            ]),
          );
        await request("send", {
          input,
          options: { ...rest, local: { ...local, customTools: definitions } },
        });
        return {
          wait: () => request<Awaited<ReturnType<Run["wait"]>>>("wait"),
          cancel: () => request("cancel"),
        };
      },
      async [Symbol.asyncDispose]() {
        try {
          await request("close");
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
