import { kernel } from "../kernel/runtime";

// Wasm i32 arguments silently wrap floats and large offsets. Validate before crossing the ABI.
function checked(n: number) {
  return (n | 0) === n && n >= 0 ? n : -1;
}

export function windowEnd(size: number, cursor: number, width = 1) {
  const end = kernel().windowEnd(checked(size), checked(cursor), checked(width));
  if (end < 0) throw Error("Invalid transfer window");
  return end;
}

export function blockCount(size: number, cursor: number, width: number) {
  const count = kernel().blockCount(checked(size), checked(cursor), checked(width));
  if (count < 0) throw Error("Invalid transfer window");
  return count;
}

export function writeEnd(size: number, cursor: number, offset: number, bytes: number) {
  return kernel().writeEnd(checked(size), checked(cursor), checked(offset), checked(bytes));
}

export function readEnd(
  size: number,
  cursor: number,
  width: number,
  offset: number,
  bytes: number,
  tag?: string,
) {
  return kernel().readEnd(
    checked(size),
    checked(cursor),
    checked(width),
    checked(offset),
    checked(bytes),
    Number(tag !== undefined),
  );
}

export function validAck(
  expected: number,
  block: { offset: number; data: Uint8Array; tag?: string },
) {
  return (
    kernel().validAck(
      checked(expected),
      checked(block.offset),
      checked(block.data.length),
      Number(block.tag !== undefined),
    ) === 1
  );
}

export function resumeOffset(size: number, confirmed: number, reader = 0, writer = 0) {
  return kernel().resumeOffset(checked(size), checked(confirmed), checked(reader), checked(writer));
}

export function frameEnd(size: number, cursor: number, bytes: number) {
  return kernel().frameEnd(checked(size), checked(cursor), checked(bytes));
}
