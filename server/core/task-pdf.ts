import { randomUUID } from "node:crypto";
import {
  extractImages,
  pdfResult,
  selectedPdf,
  type PdfResult,
  type SearchReceipt,
} from "agent-team-wire/protocol/task-pdf";
import {
  rtcResponse,
  transferReply,
  type TransferEndpoint,
} from "agent-team-wire/protocol/transfer";
import { copyFile } from "./workspace/transfer";
import type { RemoteHost } from "./remote";
import { iceProvider } from "agent-team-wire/transport/ice";

function endpoint(host: RemoteHost, id: string): TransferEndpoint {
  const call: TransferEndpoint = async (request) =>
    transferReply.parse(await host.request("pdf_job", { id, op: "transfer", request }));
  call.peer = {
    device: host,
    ice: host.ice ?? iceProvider({}),
    command: () => Promise.reject(Error("Device pool required")),
    pool: async (owner, command) =>
      rtcResponse.parse(await host.request("pdf_job", { id, op: "pool", owner, command })),
  };
  return call;
}

type Receipt = SearchReceipt & { live: () => boolean; expires: number };
export type PdfProgress = {
  type: "task_pdf_status";
  requestId: number;
  state: "sending" | "extracting" | "done" | "failed";
  destination: string;
  result?: PdfResult;
};

export class TaskPdfs {
  private receipts = new WeakMap<object, Receipt & { completed: Set<string> }>();
  private running = new Map<object, { stop: () => void; revalidate: () => void }>();
  constructor(private remote: (id: string) => RemoteHost | undefined) {}
  remember(socket: object, receipt: Receipt) {
    this.receipts.set(socket, { ...receipt, completed: new Set() });
  }
  changed() {
    for (const job of this.running.values()) job.revalidate();
  }
  close(socket?: object) {
    if (socket) {
      this.receipts.delete(socket);
      this.running.get(socket)?.stop();
    } else {
      this.receipts = new WeakMap();
      for (const job of this.running.values()) job.stop();
    }
  }
  run(socket: object, raw: unknown, send: (e: PdfProgress) => void) {
    const request = extractImages.parse(raw);
    const { requestId, workspaceId, agentId, device, destination, revision } = request;
    const status = (state: PdfProgress["state"], result?: PdfResult) =>
      send({ type: "task_pdf_status", requestId, state, destination, result });
    const receipt = this.receipts.get(socket);
    const source = this.remote(device),
      target = this.remote(destination);
    const run = receipt?.runs.find((r) => r.device === device);
    const selection = receipt?.targets.find((t) => t.device === device);
    const file =
      run?.status === "done" ? run.result.files.find((f) => f.revision === revision) : undefined;
    const selectionKey = JSON.stringify([device, destination, revision]);
    if (this.running.has(socket)) return;
    const selected = selectedPdf.safeParse({
      path: file?.path,
      size: file?.size,
      ref: { share: selection?.share, version: selection?.version, revision },
    });
    if (
      !receipt ||
      receipt.requestId !== requestId ||
      receipt.workspaceId !== workspaceId ||
      receipt.agentId !== agentId ||
      !source ||
      !target ||
      source === target ||
      !target.settings.pdfImages ||
      !selected.success ||
      receipt.completed.has(selectionKey)
    ) {
      status("failed");
      return;
    }
    const id = randomUUID();
    const expires = Math.min(receipt.expires, Date.now() + 300000);
    const devices = [source, target];
    const live = () =>
      Date.now() < expires &&
      receipt.live() &&
      target.settings.pdfImages &&
      devices.every((h) => this.remote(h.id) === h && h.connected && h.settings.peerPool === 1) &&
      source.settings.shares?.some(
        (s) => s.id === selection?.share && s.version === selection.version,
      );
    const check = () => {
      if (this.running.get(socket) !== job || !live()) throw Error("PDF grant expired");
    };
    const stop = () => {
      if (this.running.get(socket) !== job) return;
      this.running.delete(socket);
      for (const host of devices)
        if (host.connected) host.channel.notify("pdf_job", { id, op: "close" }, { replay: false });
    };
    const job = {
      stop,
      revalidate: () => {
        if (live()) return;
        stop();
        status("failed");
      },
    };
    this.running.set(socket, job);
    const process = async () => {
      try {
        check();
        status("sending");
        await Promise.all([
          source.request("pdf_job", { id, op: "prepare", expires, source: selected.data }),
          target.request("pdf_job", { id, op: "prepare", expires }),
        ]);
        await copyFile(
          endpoint(source, id),
          endpoint(target, id),
          selected.data.path,
          check,
          "peer-only",
        );
        check();
        status("extracting");
        const result = pdfResult.parse(await target.request("pdf_job", { id, op: "extract" }));
        check();
        receipt.completed.add(selectionKey);
        status("done", result);
      } catch {
        if (this.running.get(socket) === job) status("failed");
      } finally {
        stop();
      }
    };
    void process();
  }
}
