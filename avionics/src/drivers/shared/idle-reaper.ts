// One deadline per eligible live process. A stopped process and a busy
// process need no maintenance timer.
export class IdleReaper {
  private delay = 0;
  private timer?: NodeJS.Timeout;
  private stopping?: Promise<void>;

  constructor(
    private readonly idle: () => boolean,
    private readonly stop: () => Promise<void> | undefined,
  ) {}

  configure(delay: number): void {
    this.delay = delay;
    this.refresh();
  }

  refresh = (): void => {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.delay || !this.idle()) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (!this.idle()) return;
      const stopped = this.stop();
      if (!stopped) return;
      const stopping = stopped.finally(() => {
        if (this.stopping === stopping) this.stopping = undefined;
      });
      this.stopping = stopping;
      void stopping.catch((error: unknown) =>
        console.error("[harness] Could not stop an idle process:", error),
      );
    }, this.delay).unref();
  };

  start<T>(open: () => Promise<T>, current: () => boolean): Promise<T> {
    if (!this.stopping) return open();
    return this.stopping.then(() => {
      if (!current()) throw new Error("Harness startup was cancelled");
      return open();
    });
  }
}
