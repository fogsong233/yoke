import { DIRECT, RELAY } from "../kernel/bindings";
import { kernel } from "../kernel/runtime";
import {
  failureStatus,
  LinkLost,
  PeerFailure,
  readFailure,
  TransferFailure,
} from "../protocol/failure";
export { LinkLost, PeerFailure, type PeerFailureCode } from "../protocol/failure";

export type Route = "direct" | "relay";
export type ConnectionStatus = "connecting" | "relaying" | Route;
export type StatusCallback = (status: ConnectionStatus) => void;
export type IceServer = { urls: string[]; username?: string; credential?: string };
export type Quality = { rtt: number; bytesPerSecond: number };
export interface Path {
  route: Route;
  probe(): Promise<Quality>;
  close(): void;
}

// A missing gateway response says nothing about the health of a shared peer link.
export class GatewayUnavailable extends Error {}

// HTTP is an adapter boundary. Display text may be localized or untrusted.
// A retryable body must agree with the status issued by the center.
export function readPeerFailure(
  status: number,
  body: unknown,
  fallback = "Peer negotiation failed",
): Error {
  if (body == null && (status | 0) === status && kernel().retryEmptyHttp(status) === 1)
    return new GatewayUnavailable(fallback);
  const data = body && typeof body === "object" ? body : {};
  const message = "error" in data && typeof data.error === "string" ? data.error : fallback;
  if (status === 401 || status === 403) return new PeerFailure("denied", message);
  const failure = readFailure("code" in data ? data.code : undefined, message);
  if (failure instanceof TransferFailure) return failure;
  if (failure instanceof PeerFailure && failure.code === "denied") return failure;
  if (status === 410) return new TransferFailure("expired", message);
  if (failure instanceof PeerFailure) {
    if (failure.code === "offline" && status === 504) return failure;
    if (failureStatus[failure.code] !== status) return new TransferFailure("failed", message);
  }
  return failure;
}

function retryDirect(error: unknown) {
  const retryable = error instanceof LinkLost || error instanceof GatewayUnavailable;
  return kernel().recoverRoute(DIRECT, Number(retryable), 0, 0, 1) === RELAY;
}

const maxRtt = 250;
const minRate = 512 * 1024;
function better(direct: Quality, relay: Quality) {
  const faster = relay.bytesPerSecond > direct.bytesPerSecond * 1.25;
  const quicker = relay.rtt < direct.rtt * 0.75;
  return (
    (direct.rtt > maxRtt && quicker && relay.bytesPerSecond >= direct.bytesPerSecond * 0.9) ||
    (direct.bytesPerSecond < minRate && faster && relay.rtt <= direct.rtt + 50)
  );
}

export class AdaptivePath<P extends Path> {
  private active?: P;
  private slow = 0;
  private trials = 0;
  private retryAfter = 0;
  private closed = false;
  constructor(
    private dial: (route: Route) => Promise<P>,
    private changed?: (route: Route) => void,
    private now = () => performance.now(),
  ) {}

  private async open(route: Route) {
    if (this.closed) throw new LinkLost();
    const path = await this.dial(route);
    if (this.closed) {
      path.close();
      throw new LinkLost();
    }
    return path;
  }

  private select(path: P) {
    this.active?.close();
    this.active = path;
    this.slow = 0;
    this.changed?.(path.route);
    return path;
  }

  private async connect() {
    try {
      return this.select(await this.open("direct"));
    } catch (error) {
      if (!retryDirect(error)) throw error;
      return this.select(await this.open("relay"));
    }
  }

  private async compare(direct: P) {
    this.slow = 0;
    this.retryAfter = this.now() + 30000;
    let relay: P | undefined;
    try {
      const current = await direct.probe();
      if (current.rtt <= maxRtt && current.bytesPerSecond >= minRate) return direct;
      this.trials++;
      relay = await this.open("relay");
      const alternate = await relay.probe();
      if (this.closed) throw new LinkLost();
      if (better(current, alternate)) return this.select(relay);
    } catch {
      // A failed quality probe must not discard a working connection.
    }
    relay?.close();
    return direct;
  }

  async run<T>(bytes: number, send: (path: P) => Promise<T>): Promise<T> {
    let path = this.active ?? (await this.connect());
    if (
      path.route === "direct" &&
      this.slow >= 3 &&
      this.trials < 4 &&
      this.now() >= this.retryAfter
    )
      path = await this.compare(path);
    if (this.closed) throw new LinkLost();
    const start = this.now();
    try {
      const result = await send(path);
      const elapsed = this.now() - start;
      const low = bytes >= 32768 && bytes * 1000 < minRate * elapsed;
      this.slow = elapsed > maxRtt || low ? this.slow + 1 : 0;
      return result;
    } catch (error) {
      if (path.route === "relay" || this.closed || !retryDirect(error)) throw error;
      return send(this.select(await this.open("relay")));
    }
  }

  close() {
    this.closed = true;
    this.active?.close();
    this.active = undefined;
  }
}
