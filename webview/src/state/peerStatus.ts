import type { Route } from "../../../service/src/transport/route";

export type TransferSample = {
  at: number;
  direction: "Download" | "Upload";
  route: Route | "server";
  size: number;
  duration: number;
  rtt?: number;
};

type TransferResult = TransferSample | { at: number; failure: "turn" | "peer" | "incomplete" };
const transfers = new Map<string, TransferResult>();
const listeners = new Set<() => void>();
export const latestTransfer = (workspace: string) => transfers.get(workspace);

export function subscribeTransfers(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function recordTransfer(workspace: string, sample: TransferResult) {
  transfers.delete(workspace);
  transfers.set(workspace, sample);
  if (transfers.size > 32) transfers.delete(transfers.keys().next().value!);
  for (const listener of listeners) listener();
}
