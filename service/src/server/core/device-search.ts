type Target<T> = {
  device: string;
  grant: AbortSignal;
  connection: AbortSignal;
  search: (attempt: number, signal: AbortSignal) => Promise<T>;
};

type State<T> =
  { status: "running" | "cancelled" | "failed" | "offline" } | { status: "done"; result: T };

type Run<T> = {
  attempt: number;
  state: State<T>;
  cancel: AbortController;
};

export class DeviceSearch<T> {
  private readonly runs = new Map<string, Run<T>>();
  private readonly devices: string[];
  private started?: Promise<void>;

  constructor(
    devices: readonly string[],
    private readonly session: AbortSignal,
    private readonly acquire: (device: string) => Target<T> | undefined,
    private readonly settled?: () => void,
  ) {
    if (!devices.length || devices.some((id) => !id) || new Set(devices).size !== devices.length)
      throw Error("Invalid search targets");
    this.devices = [...devices];
  }

  start() {
    return (this.started ??= Promise.all(
      this.devices.map((device) => this.dispatch(device, 1).then(this.settled)),
    ).then(() => undefined));
  }

  snapshot() {
    return Array.from(this.runs, ([device, { attempt, state }]) => ({ device, attempt, ...state }));
  }

  cancel(device: string) {
    const run = this.runs.get(device);
    if (run?.state.status === "running") run.cancel.abort();
  }

  async retry(device: string) {
    const run = this.runs.get(device);
    if (
      !run ||
      this.session.aborted ||
      run.state.status === "done" ||
      run.state.status === "running"
    )
      return;
    await this.dispatch(device, run.attempt + 1);
  }

  private async dispatch(device: string, attempt: number) {
    const run: Run<T> = { attempt, state: { status: "running" }, cancel: new AbortController() };
    this.runs.set(device, run);
    if (this.session.aborted) {
      run.state = { status: "cancelled" };
      return;
    }
    let target: Target<T> | undefined;
    try {
      target = this.acquire(device);
    } catch {
      run.state = { status: "failed" };
      return;
    }
    if (!target || target.device !== device) {
      run.state = { status: target ? "failed" : "offline" };
      return;
    }
    const { grant, connection, search } = target;
    const signal = AbortSignal.any([this.session, run.cancel.signal, grant, connection]);
    await new Promise<void>((resolve) => {
      const finish = (state: State<T>) => {
        if (run.state.status !== "running" || this.runs.get(device) !== run) return;
        signal.removeEventListener("abort", stop);
        run.state = state;
        resolve();
      };
      const stop = () => {
        const cancelled = this.session.aborted || grant.aborted || run.cancel.signal.aborted;
        finish({ status: cancelled ? "cancelled" : "offline" });
      };
      if (signal.aborted) return stop();
      signal.addEventListener("abort", stop, { once: true });
      try {
        void search(attempt, signal).then(
          (result) => (signal.aborted ? stop() : finish({ status: "done", result })),
          () => (signal.aborted ? stop() : finish({ status: "failed" })),
        );
      } catch {
        finish({ status: "failed" });
      }
    });
  }
}
