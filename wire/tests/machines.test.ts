import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import * as codes from "../src/kernel/bindings";
import * as machines from "../src/kernel/machines";

type Value = number | keyof typeof codes;
type Event = [Value, Value[], Value, Record<string, number>?];
const traces = JSON.parse(
  readFileSync(new URL("../rust/scenarios.json", import.meta.url), "utf8"),
) as Record<keyof typeof machines, Event[]>;

function resolve(value: Value) {
  const n = typeof value === "number" ? value : codes[value];
  if (typeof n !== "number") throw Error("Invalid event code: " + value);
  return n;
}

it.each(Object.keys(machines) as (keyof typeof machines)[])(
  "replays the Android %s trace in Wasm",
  (name) => {
    const machine = new machines[name]();
    for (const [event, args, result, fields] of traces[name]) {
      expect(machine.step(resolve(event), ...args.map(resolve)), String(event)).toBe(
        resolve(result),
      );
      for (const [key, expected] of Object.entries(fields ?? {})) {
        expect(Reflect.get(machine, key), name + "." + key).toBe(expected);
      }
    }
  },
);

it("keeps independent snapshots when calls interleave or input is rejected", () => {
  const one = new machines.FileSession();
  const two = new machines.FileSession();
  expect(one.step(codes.FILE_OPEN, 7, 1)).toBe(codes.FILE_READY);
  expect(two.step(codes.FILE_OPEN, 3, 1)).toBe(codes.FILE_READY);
  for (const invalid of [NaN, Number.MAX_SAFE_INTEGER + 1, 1.5]) {
    expect(() => one.step(codes.FILE_BLOCK, invalid)).toThrow(RangeError);
  }
  expect(one.step(codes.FILE_BLOCK, 0, 7, 0, 1)).toBe(codes.FILE_WRITE);
  expect(two.step(codes.FILE_CANCEL)).toBe(codes.FILE_CANCELLED);
  expect(one.step(codes.FILE_COMPLETE, 7)).toBe(codes.FILE_READY);
  expect([one.cursor, two.cursor]).toEqual([7, 0]);
});
