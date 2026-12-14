import { createHash } from "node:crypto";
import type { DurableObjectState } from "@cloudflare/workers-types";
import type { Message } from "../service/src/workspace/workspace";

const retention = 8 * 86400_000;
type Receipt = {
  workspaceId: string;
  clientId: string;
  digest: string;
  done: Promise<void>;
  confirm: () => void;
};

export class Receipts {
  private readonly sql;
  private pending = new Map<string, Receipt>();
  private publishing = new WeakMap<Message, Receipt>();
  private cleanAfter = 0;

  constructor(state: DurableObjectState) {
    this.sql = state.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS send_receipts (
      workspace TEXT NOT NULL, client TEXT NOT NULL, digest TEXT NOT NULL, accepted INTEGER NOT NULL,
      PRIMARY KEY (workspace,client)
    )`);
    this.sql.exec("CREATE INDEX IF NOT EXISTS receipt_age ON send_receipts(accepted)");
  }

  async submit(
    workspaceId: string,
    clientId: string,
    payload: object,
    run: (beforePublish: (message: Message) => void) => Promise<void>,
  ) {
    const key = JSON.stringify([workspaceId, clientId]);
    const digest = createHash("sha256").update(JSON.stringify(payload)).digest("hex");
    const pending = this.pending.get(key);
    const previous =
      pending ??
      this.sql
        .exec<{ digest: string }>(
          "SELECT digest FROM send_receipts WHERE workspace=? AND client=?",
          workspaceId,
          clientId,
        )
        .toArray()[0];
    if (previous) {
      if (digest !== previous.digest)
        throw Error("This send identifier belongs to another message.");
      return pending?.done;
    }
    let confirm!: () => void;
    let fail!: (reason: unknown) => void;
    const done = new Promise<void>((resolve, reject) => {
      confirm = resolve;
      fail = reject;
    });
    const receipt: Receipt = { workspaceId, clientId, digest, done, confirm };
    this.pending.set(key, receipt);
    try {
      // Execution can last an entire model turn. Confirm only the durable user message.
      void run((msg) => this.publishing.set(msg, receipt)).then(
        () => fail(Error("Message was not recorded.")),
        fail,
      );
      await done;
    } finally {
      this.pending.delete(key);
    }
  }

  record(message: Message) {
    const receipt = this.publishing.get(message);
    if (!receipt) return;
    const now = Date.now();
    if (now >= this.cleanAfter) {
      this.sql.exec("DELETE FROM send_receipts WHERE accepted<?", now - retention);
      this.cleanAfter = now + 3600_000;
    }
    this.sql.exec(
      "INSERT INTO send_receipts(workspace,client,digest,accepted) VALUES (?,?,?,?)",
      receipt.workspaceId,
      receipt.clientId,
      receipt.digest,
      now,
    );
  }

  confirm(message: Message) {
    this.publishing.get(message)?.confirm();
    this.publishing.delete(message);
  }

  delete(workspaceId: string) {
    this.sql.exec("DELETE FROM send_receipts WHERE workspace=?", workspaceId);
  }
}
