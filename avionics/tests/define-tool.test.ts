import { expect, it, vi } from "vitest";
import { z } from "zod";
import { bridgeMcpServers, defineTool } from "../src";

it("declares and checks a tool from one schema before running it through the MCP bridge", async () => {
  const run = vi.fn((value: number) => "🚀".repeat(value));
  const tool = defineTool({
    name: "stars",
    description: "Count down",
    shape: { count: z.number().int().positive() },
    maxResultBytes: 23,
    call: ({ count }) => run(count),
  });
  const bridge = await bridgeMcpServers({ local: { transport: "in_process", tools: [tool] } }, [
    "in_process",
  ]);
  try {
    const local = bridge.servers.local;
    if (local.transport !== "in_process") throw new Error("Expected in-process tools");
    const [stars] = local.tools;
    const signal = new AbortController().signal;
    expect(stars.inputSchema).toMatchObject({
      type: "object",
      required: ["count"],
      additionalProperties: false,
    });
    await expect(stars.call({ count: 1, hidden: true }, signal)).rejects.toThrow();
    await expect(stars.call({ count: 0 }, signal)).rejects.toThrow();
    expect(run).not.toHaveBeenCalled();
    expect(await stars.call({ count: 1 }, signal)).toBe("🚀");
    const output = await stars.call({ count: 1000 }, signal);
    expect(Buffer.byteLength(output)).toBeLessThanOrEqual(23);
    expect(output).toBe("🚀🚀\n[truncated]");
    expect(run).toHaveBeenCalledTimes(2);
  } finally {
    await bridge.close();
  }
});

it("rejects invalid budgets and cancels before or during execution", async () => {
  const stop = new AbortController();
  const spec = {
    name: "cancel",
    description: "Cancel",
    shape: {},
    call: vi.fn(() => {
      stop.abort(new Error("stopped"));
      return "ignored";
    }),
  };
  expect(() => defineTool({ ...spec, maxResultBytes: -1 })).toThrow(RangeError);
  const tool = defineTool(spec);
  await expect(tool.call({}, stop.signal)).rejects.toThrow("stopped");
  await expect(tool.call({}, stop.signal)).rejects.toThrow("stopped");
  expect(spec.call).toHaveBeenCalledOnce();
});
