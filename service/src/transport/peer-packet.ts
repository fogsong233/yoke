import type { Respond } from "./multiplex";
import { blockSize } from "./peer";
import { LinkLost } from "./route";

export function encodePeerPacket(header: object, payload?: Uint8Array) {
  const json = new TextEncoder().encode(JSON.stringify(header));
  const size = 4 + json.length + (payload?.length ?? 0);
  if (size > blockSize) return;
  const packet = new Uint8Array(size);
  new DataView(packet.buffer).setUint32(0, json.length);
  packet.set(json, 4);
  if (payload) packet.set(payload, 4 + json.length);
  return packet;
}

export function decodePeerPacket(
  data: Uint8Array,
): { header: unknown; payload?: Uint8Array } | undefined {
  if (data.length < 5) return;
  const boundary = 4 + new DataView(data.buffer, data.byteOffset, 4).getUint32(0);
  if (boundary <= 4 || boundary > data.length) return;
  try {
    const header: unknown = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(data.subarray(4, boundary)),
    );
    return { header, payload: boundary < data.length ? data.subarray(boundary) : undefined };
  } catch {
    return;
  }
}

export function receivePeerPacket(receive: (packet: string | ArrayBuffer) => void): Respond {
  return ({ offset, data }) => {
    if (offset || data.length < 5) throw new LinkLost();
    const boundary = 4 + new DataView(data.buffer, data.byteOffset, 4).getUint32(0);
    if (boundary <= 4 || boundary > data.length) throw new LinkLost();
    receive(new TextDecoder("utf-8", { fatal: true }).decode(data.subarray(4, boundary)));
    if (boundary < data.length) receive(new Uint8Array(data.subarray(boundary)).buffer);
    return Promise.resolve({ offset, data: new Uint8Array() });
  };
}
