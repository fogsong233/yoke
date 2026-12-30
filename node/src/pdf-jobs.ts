import { parseInbox } from "yoke-wire/state-names";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { z } from "zod";
import { PDF_BYTES, preparePdf, type SelectedPdf } from "yoke-wire/protocol/task-pdf";
import { transferRequest, type TransferEndpoint } from "yoke-wire/protocol/transfer";
import { peerOwner, poolCommand } from "yoke-wire/transport/pool-signal";
import type { LocalEndpoint } from "./transfer/endpoint";
import { sameFile } from "./scoped-folder";
import type { PrivateFiles } from "./platform/files";
import type { DeviceShares } from "./shares";
import { extractPdf, pdfProgram } from "./pdf-images";

function staging(files: PrivateFiles) {
  const parent = fs.realpathSync(tmpdir());
  const root = fs.mkdtempSync(path.join(parent, "yoke-pdf-"));
  const stat = fs.lstatSync(root, { bigint: true });
  if (process.platform === "win32") files.restrictDirectory(root);
  return {
    root,
    async clean() {
      const current = fs.lstatSync(root, { bigint: true, throwIfNoEntry: false });
      if (!current?.isDirectory() || !sameFile(current, stat) || path.dirname(root) !== parent)
        throw Error("Staging directory changed");
      await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 6 });
    },
  };
}

type Job = {
  files: TransferEndpoint;
  source?: SelectedPdf;
  stop: () => Promise<void>;
  signal: AbortSignal;
  stage?: ReturnType<typeof staging>;
  started?: boolean;
  file?: string;
  processing?: Promise<unknown>;
};

export class PdfJobs {
  private jobs = new Map<string, Job>();
  constructor(
    private base: string,
    private shares: DeviceShares,
    private files: PrivateFiles,
    private localEndpoint: LocalEndpoint,
    private readonly pdfimages?: () => string | undefined,
  ) {}
  get program() {
    return pdfProgram(this.pdfimages?.());
  }
  private prepare(input: unknown, connection: AbortSignal) {
    const { id, source, expires } = preparePdf.parse(input);
    const ms = expires - Date.now();
    if (
      ms <= 0 ||
      ms > 310000 ||
      this.jobs.size >= 3 ||
      this.jobs.has(id) ||
      (!source && !this.program)
    )
      throw Error("PDF job unavailable");
    connection.throwIfAborted();
    const controller = new AbortController();
    const signal = controller.signal;
    const stage = source ? undefined : staging(this.files);
    const files = source
      ? this.shares.endpoint(source.ref, id, connection, undefined, signal)
      : this.localEndpoint(
          this.base,
          stage!.root,
          connection,
          undefined,
          id,
          id,
          true,
          undefined,
          signal,
        );
    const timer = setTimeout(() => void stop(), ms);
    timer.unref();
    const interrupt = () => void stop();
    const stop = async () => {
      const job = this.jobs.get(id);
      if (!job || job.files !== files) return;
      this.jobs.delete(id);
      clearTimeout(timer);
      connection.removeEventListener("abort", interrupt);
      controller.abort();
      await job.processing?.catch(() => undefined);
      await stage
        ?.clean()
        .catch(() => console.error("[files] Could not remove temporary PDF directory"));
    };
    this.jobs.set(id, { stop, signal, files, source, stage });
    connection.addEventListener("abort", interrupt, { once: true });
  }
  async handle(input: unknown, connection: AbortSignal) {
    const body = z.object({ id: z.uuid(), op: z.string() }).passthrough().parse(input);
    if (body.op === "prepare") {
      const { op: _, ...rest } = body;
      return this.prepare(rest, connection);
    }
    const job = this.jobs.get(body.id);
    if (body.op === "close") return job?.stop();
    if (!job || job.processing) throw Error("Unknown PDF job");
    job.signal.throwIfAborted();
    if (body.op === "pool") {
      const owner = peerOwner.parse(body.owner);
      if (owner.kind !== "device") throw Error("Invalid PDF transfer owner");
      return job.files.peer!.pool!(owner, poolCommand.parse(body.command));
    }
    const program = this.program;
    if (body.op === "extract" && job.stage && job.file && program) {
      const result = extractPdf(this.files.read, program, job.stage.root, job.file, job.signal);
      job.processing = result;
      try {
        return await result;
      } finally {
        await job.stop();
      }
    }
    if (body.op !== "transfer") throw Error("Invalid PDF job action");
    const request = transferRequest.parse(body.request);
    if (request.op === "cancel") return job.files(request);
    if (request.op === "open" && !job.started && job.source?.path === request.path) {
      job.started = true;
      const opened = await job.files(request);
      if (opened.op !== "open" || opened.size !== job.source.size || !opened.rtc)
        throw Error("PDF transfer unavailable");
      return opened;
    }
    if (
      request.op === "create" &&
      job.stage &&
      !job.started &&
      request.size > 0 &&
      request.size <= PDF_BYTES &&
      /\.pdf$/i.test(request.name) &&
      parseInbox(request.dir) !== undefined
    ) {
      job.started = true;
      const created = await job.files(request);
      if (created.op !== "create" || !created.rtc) throw Error("PDF transfer unavailable");
      return created;
    }
    if (request.op === "commit" && job.stage && !job.file && request.sha256) {
      const saved = await job.files(request);
      if (saved.op !== "commit") throw Error("PDF delivery failed");
      job.file = path.join(job.stage.root, saved.path);
      return saved;
    }
    throw Error("PDF job only accepts one peer transfer");
  }
}
