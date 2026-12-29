import { createRequire } from "node:module";
import { delimiter } from "node:path";

type Worker = { port: number; stop(): Promise<void> };
type Wrangler = { unstable_dev(entry: string, options: Record<string, unknown>): Promise<Worker> };

export async function onFetchPort(start: () => Promise<Worker>) {
  for (let attempt = 0; ; attempt++) {
    const worker = await start();
    try {
      // Windows can assign a dynamic port that Fetch rejects before sending any bytes.
      await fetch("http://127.0.0.1:" + worker.port + "/manifest.webmanifest", {
        method: "HEAD",
        redirect: "manual",
        // The first local fetch also starts workerd and indexes static assets.
        // This is a bootstrap deadline, independent of live RPC deadlines.
        signal: AbortSignal.timeout(30_000),
      });
      return worker;
    } catch (error) {
      await worker.stop();
      if (
        attempt >= 2 ||
        !(
          error instanceof TypeError &&
          error.cause instanceof Error &&
          error.cause.message === "bad port"
        )
      )
        throw error;
    }
  }
}

export function startLocalWorker(entry: string, options: Record<string, unknown>) {
  const load = createRequire(__filename);
  const wrangler = load(
    load.resolve("wrangler", { paths: process.env.PATH?.split(delimiter) }),
  ) as Wrangler;
  return onFetchPort(() => wrangler.unstable_dev(entry, options));
}
