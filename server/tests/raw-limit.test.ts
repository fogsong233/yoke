import { deviceRepository } from "../../scripts/device-runtime";
import { mkdtemp, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { deviceFile } from "../../node/src/repo/device-file";
import { RAW_LIMIT, RAW_TOO_LARGE } from "agent-team-wire/protocol/files";
import { requestFile } from "../core/transfer/files";

const query = { op: "/api/file/raw", project: false, cwd: ".", query: { path: "book.pdf" } };

it("checks legacy Raw replies again when the file grows after preview", async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce({ size: 1 })
    .mockResolvedValueOnce({
      raw: Buffer.alloc(RAW_LIMIT).toString("base64"),
    });
  await expect(requestFile({ request }, query)).rejects.toThrow(RAW_TOO_LARGE);
});

it("never asks a legacy node to buffer an oversized Raw reply", async () => {
  const request = vi.fn().mockResolvedValue({ size: 24 * 1024 * 1024 });
  await expect(requestFile({ request }, query)).rejects.toThrow(RAW_TOO_LARGE);
  expect(request.mock.calls).toEqual([["file", { ...query, op: "/api/file" }]]);
});

it("checks the resolved path again after a project suffix match", async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce({ missing: true, candidates: ["a/book.pdf"] })
    .mockResolvedValue({ size: RAW_LIMIT });
  const project = { ...query, project: true };
  const missing = await requestFile({ request }, project);
  await expect(
    requestFile({ request }, { ...project, query: { path: missing.candidates![0] } }),
  ).rejects.toThrow(RAW_TOO_LARGE);
  expect(request.mock.calls.map(([, file]) => (file as typeof query).op)).toEqual([
    "/api/file",
    "/api/file",
  ]);
});

it("bounds Raw on the device even with an old center", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "raw-limit-"));
  try {
    await writeFile(join(cwd, "config.toml"), "");
    const book = join(cwd, query.query.path);
    await writeFile(book, "ok");
    const read = () => deviceFile({ ...query, cwd }, cwd, deviceRepository);
    await expect(read()).resolves.toEqual({ raw: "b2s=" });
    await truncate(book, RAW_LIMIT);
    await expect(read()).rejects.toThrow(RAW_TOO_LARGE);
    await truncate(book, 24 * 1024 * 1024);
    await expect(read()).rejects.toThrow(RAW_TOO_LARGE);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
