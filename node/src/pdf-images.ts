import { execFile } from "node:child_process";
import * as fs from "node:fs";
import path from "node:path";
import { IMAGE_BYTES, pdfResult } from "yoke-wire/protocol/task-pdf";
import type { PrivateFiles } from "./platform/files";

export function pdfProgram(configured?: string) {
  const file = configured ?? process.env.YOKE_PDFIMAGES ?? process.env.AGENT_TEAM_PDFIMAGES;
  if (!file || !path.isAbsolute(file) || !/^pdfimages(?:\.exe)?$/i.test(path.basename(file)))
    return;
  try {
    if (fs.statSync(file).isFile()) return file;
  } catch {
    return;
  }
}

export async function extractPdf(
  read: PrivateFiles["read"],
  program: string,
  root: string,
  input: string,
  signal: AbortSignal,
) {
  const env: NodeJS.ProcessEnv = {
    HOME: root,
    USERPROFILE: root,
    TEMP: root,
    TMPDIR: root,
    TMP: root,
    LC_ALL: "C",
  };
  if (process.platform === "win32") env.SystemRoot = process.env.SystemRoot;
  const execute = (args: string[]) =>
    new Promise<string>((resolve, reject) => {
      signal.throwIfAborted();
      const proc = execFile(
        program,
        args,
        {
          cwd: root,
          windowsHide: true,
          env,
          maxBuffer: 128 * 1024,
          timeout: 5500,
          killSignal: "SIGKILL",
        },
        (err, stdout) => {
          if (err || signal.aborted) reject(Error("PDF processing failed"));
          else resolve(stdout);
        },
      );
      const stop = () => proc.kill("SIGKILL");
      signal.addEventListener("abort", stop, { once: true });
      proc.once("close", () => signal.removeEventListener("abort", stop));
    });
  const list = await execute(["-list", input]);
  const lines = list.split(/\r?\n/).filter((l) => /^\s*\d+\s+/.test(l));
  let pixels = 0;
  for (const line of lines) {
    const [, , , width, height] = line.trim().split(/\s+/);
    if (!/^[1-9]\d*$/.test(width) || !/^[1-9]\d*$/.test(height))
      throw Error("Unsupported PDF image");
    pixels += Number(width) * Number(height);
  }
  if (!lines.length) return { images: [], partial: false };
  if (lines.length > 48 || pixels > 12000000) throw Error("PDF exceeds image processing budget");
  await execute(["-png", input, "image"]);
  const images: string[] = [];
  let remaining = IMAGE_BYTES;
  const entries = fs
    .readdirSync(root)
    .filter((name) => /^image-\d+\.png$/.test(name))
    .sort();
  for (const name of entries) {
    signal.throwIfAborted();
    const file = path.join(root, name);
    if (fs.lstatSync(file).size > remaining || images.length >= 12) continue;
    const png = read(file, remaining);
    remaining -= png.length;
    images.push(png.toString("base64"));
  }
  return pdfResult.parse({ images, partial: images.length < lines.length });
}
