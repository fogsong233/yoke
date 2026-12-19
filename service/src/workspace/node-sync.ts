import { z } from "zod";

const nodeMessage = z.object({
  msgId: z.string().min(1).max(256),
  seq: z.int().positive(),
  workspaceId: z.string().min(1).max(256),
  role: z.string().min(1).max(32),
  text: z.string().max(1_000_000),
  timestamp: z.int().nonnegative(),
});
const pullReply = z.object({
  type: z.literal("node_sync_pull"),
  requestId: z.string(),
  result: z.object({ messages: z.array(nodeMessage).max(6) }),
});
const ackReply = z.object({
  type: z.literal("node_sync_ack"),
  requestId: z.string(),
  result: z.object({ acknowledged: z.literal(true) }),
});

type NodeMessage = z.infer<typeof nodeMessage>;
export type PersistNodeMessage = (hostId: string, message: NodeMessage) => void | Promise<void>;
type Sql = (query: string, ...params: (string | number)[]) => Iterable<{ body?: unknown }>;

export class NodeMessageStore {
  constructor(private readonly sql: Sql) {
    sql(`CREATE TABLE IF NOT EXISTS node_messages (
      host TEXT NOT NULL, msg_id TEXT NOT NULL, seq INTEGER NOT NULL, body TEXT NOT NULL,
      PRIMARY KEY(host, msg_id)
    )`);
  }

  record(host: string, message: NodeMessage) {
    const body = JSON.stringify(message);
    this.sql(
      "INSERT INTO node_messages (host,msg_id,seq,body) VALUES (?,?,?,?) ON CONFLICT DO NOTHING",
      host,
      message.msgId,
      message.seq,
      body,
    );
    const [row] = this.sql(
      "SELECT body FROM node_messages WHERE host=? AND msg_id=? AND seq=?",
      host,
      message.msgId,
      message.seq,
    );
    if (row?.body !== body) throw Error("Android message identity changed");
  }
}

export class NodeSync {
  private active?: AbortController;
  private again = false;
  private retry?: ReturnType<typeof setTimeout>;

  constructor(
    private readonly hostId: string,
    private readonly request: (method: string, payload: unknown) => Promise<unknown>,
    private readonly persist: PersistNodeMessage,
  ) {}

  available() {
    clearTimeout(this.retry);
    if (this.active) {
      this.again = true;
      return;
    }
    const run = new AbortController();
    this.active = run;
    void this.sync(run.signal).then(
      () => {
        if (this.active !== run) return;
        this.active = undefined;
        if (this.again) {
          this.again = false;
          this.available();
        }
      },
      () => {
        if (this.active !== run) return;
        this.active = undefined;
        this.retry = setTimeout(() => this.available(), 3000);
      },
    );
  }

  disconnect() {
    this.active?.abort();
    this.active = undefined;
    this.again = false;
    clearTimeout(this.retry);
  }

  private async sync(signal: AbortSignal) {
    let afterSeq = 0;
    while (!signal.aborted) {
      const requestId = crypto.randomUUID();
      const reply = pullReply.parse(await this.request("node_sync_pull", { requestId, afterSeq }));
      signal.throwIfAborted();
      if (reply.requestId !== requestId) throw Error("Mismatched Android sync response");
      const { messages } = reply.result;
      if (!messages.length) return;
      for (const message of messages) {
        if (message.seq <= afterSeq) throw Error("Invalid Android sync sequence");
        await this.persist(this.hostId, message);
        signal.throwIfAborted();
        const requestId = crypto.randomUUID();
        const ack = ackReply.parse(
          await this.request("node_sync_ack", {
            requestId,
            msgId: message.msgId,
            seq: message.seq,
          }),
        );
        signal.throwIfAborted();
        if (ack.requestId !== requestId) throw Error("Mismatched Android sync acknowledgement");
        afterSeq = message.seq;
      }
    }
  }
}
