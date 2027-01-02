import { deviceRepository } from "../../scripts/device-runtime";
import fs from "node:fs";
import { mkdtemp, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { deviceFile } from "../../node/src/repo/device-file";
import { RAW_LIMIT, RAW_TOO_LARGE } from "yoke-wire/protocol/files";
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

it("distinguishes adjacent 64-bit Windows NTFS file ids above Number.MAX_SAFE_INTEGER", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "raw-limit-ino-"));
  const configIno = 0x0040_0000_0000_0001n;
  const bookIno = 0x0040_0000_0000_0002n;
  expect(Number(configIno)).toBe(Number(bookIno));
  const configPath = join(cwd, "config.toml");
  const bookPath = join(cwd, query.query.path);
  const realStat = fs.promises.stat.bind(fs.promises);
  const realOpen = fs.promises.open.bind(fs.promises);
  const withIdentity = <T extends fs.Stats | fs.BigIntStats>(
    actual: T,
    target: fs.PathLike,
    bigint: boolean,
  ): T => {
    const ino = String(target) === configPath ? configIno : bookIno;
    if (bigint) {
      const stats = actual as fs.BigIntStats;
      stats.dev = 7n;
      stats.ino = ino;
    } else {
      const stats = actual as fs.Stats;
      stats.dev = 7;
      stats.ino = Number(ino);
    }
    return actual;
  };
  const statSpy = vi.spyOn(fs.promises, "stat").mockImplementation(async (target, options) => {
    const bigint = Boolean(options?.bigint);
    const actual = bigint
      ? await realStat(target, { ...options, bigint: true })
      : await realStat(target, { ...options, bigint: false });
    return actual ? withIdentity(actual, target, bigint) : actual;
  });
  const openSpy = vi.spyOn(fs.promises, "open").mockImplementation(async (target, flags, mode) => {
    const handle = await realOpen(target, flags, mode);
    const realHandleStat = handle.stat.bind(handle);
    handle.stat = (async (options?: fs.StatOptions) => {
      const bigint = Boolean(options?.bigint);
      const actual = bigint
        ? await realHandleStat({ ...options, bigint: true })
        : await realHandleStat({ ...options, bigint: false });
      return withIdentity(actual, target, bigint);
    }) as typeof handle.stat;
    return handle;
  });
  try {
    await writeFile(configPath, "");
    await writeFile(bookPath, "ok");
    await expect(deviceFile({ ...query, cwd }, cwd, deviceRepository)).resolves.toEqual({
      raw: "b2s=",
    });
    await expect(
      deviceFile({ ...query, cwd, query: { path: "config.toml" } }, cwd, deviceRepository),
    ).rejects.toMatchObject({ code: "private_configuration" });
  } finally {
    statSpy.mockRestore();
    openSpy.mockRestore();
    await rm(cwd, { recursive: true, force: true });
  }
});

it("serves byte ranges and HEAD metadata for PDFs above RAW_LIMIT without buffering whole file", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "raw-range-"));
  try {
    await writeFile(join(cwd, "config.toml"), "");
    const book = join(cwd, query.query.path);
    const header = Buffer.from("%PDF-1.7\n");
    await writeFile(book, header);
    const totalSize = 12 * 1024 * 1024;
    await truncate(book, totalSize);

    const head = await deviceFile({ ...query, cwd, head: true }, cwd, deviceRepository);
    expect(head).toMatchObject({ head: true, size: totalSize, isPdf: true });
    expect((head as { etag?: string }).etag).toMatch(/^W\/"12582912-\d+"$/);

    const chunk = await deviceFile(
      { ...query, cwd, range: { start: 0, end: 8 } },
      cwd,
      deviceRepository,
    );
    expect(chunk).toMatchObject({
      size: totalSize,
      start: 0,
      end: 8,
      isPdf: true,
      raw: header.toString("base64"),
    });

    const oob = await deviceFile(
      { ...query, cwd, range: { start: totalSize, end: totalSize + 10 } },
      cwd,
      deviceRepository,
    );
    expect(oob).toMatchObject({ rangeUnsatisfiable: true, size: totalSize, isPdf: true });
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
