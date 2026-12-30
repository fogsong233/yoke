import { tracingChannel } from "node:diagnostics_channel";
import { AsyncLocalStorage } from "node:async_hooks";
export async function launchDaemon<T>(
  launch: () => Promise<T>,
  executable?: string,
  args: readonly string[] = [],
): Promise<T> {
  if (process.platform !== "win32" && !args.length) return launch();
  // SDK 1.0.62 ignores spawnQoderCLIProcess for daemon launches. Node 26
  // publishes the spawn options before reading windowsHide.
  const scope = new AsyncLocalStorage<boolean>();
  const channel = tracingChannel("child_process.spawn").start;
  const hide = (event: unknown) => {
    if (!scope.getStore()) return;
    const { options } = event as {
      options: { windowsHide?: boolean; file: string; args: string[] };
    };
    if (process.platform === "win32") options.windowsHide = true;
    if (
      executable &&
      (options.file === executable ||
        (options.file === process.execPath && options.args[1] === executable))
    ) {
      options.args.push(...args);
    }
  };
  channel.subscribe(hide);
  try {
    return await scope.run(true, launch);
  } finally {
    channel.unsubscribe(hide);
    scope.disable();
  }
}
