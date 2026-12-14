import type {
  DurableObjectState,
  WebSocketPair as Pair,
  Request as WorkerRequest,
  Response as WorkerResponse,
  Response as ResponseClass,
} from "@cloudflare/workers-types";
import { Center as RealCenter } from "./worker";
export { default } from "./worker";
declare const WebSocketPair: typeof Pair;
declare const Response: typeof ResponseClass;

export class Center extends RealCenter {
  private instance = crypto.randomUUID();
  constructor(
    private probe: DurableObjectState,
    env: ConstructorParameters<typeof RealCenter>[1],
  ) {
    super(probe, env);
  }
  override async fetch(request: WorkerRequest): Promise<WorkerResponse> {
    if (new URL(request.url).searchParams.has("retired")) {
      const [client, socket] = Object.values(new WebSocketPair());
      this.probe.acceptWebSocket(socket, ["retired"]);
      return new Response(null, { status: 101, webSocket: client });
    }
    if (new URL(request.url).pathname !== "/api/probe") return super.fetch(request);
    const sockets = this.probe.getWebSockets();
    return Response.json({
      instance: this.instance,
      count: sockets.length,
      auto: sockets.filter((s) => this.probe.getWebSocketAutoResponseTimestamp(s)).length,
    });
  }
}
