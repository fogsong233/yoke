import { t as uiText } from "../i18n/runtime";
import type { Message, MessageImage } from "./useServer";

export type MessageDelivery = "steer" | "queue";

export type Outgoing = {
  workspaceId: string;
  content: string;
  target?: string;
  images?: MessageImage[];
  quote?: { messageId: string; agentId: string | null; content: string };
  delivery?: MessageDelivery;
};

const unconfirmed = () => uiText("deliveryNotConfirmedCheckTheConversationBefore");

function localCommand(content: string) {
  const command = content.trim();
  return (
    /^\/(?:usage|cost|context)$/.test(command) ||
    /^\/(?:model|effort|fast|goal)(?: |$)/.test(command)
  );
}

function matches(sent: Outgoing, message: Message) {
  if (message.kind !== "user" || message.from || message.content !== sent.content) return false;
  // Workspace echoes a locally handled command without the input metadata.
  if (
    sent.quote &&
    !sent.images?.length &&
    message.status === "done" &&
    !message.forwardRef &&
    !message.images?.length &&
    localCommand(sent.content)
  )
    return true;
  return (
    (message.status === "done" || message.status === "queued") &&
    message.forwardRef?.messageId === sent.quote?.messageId &&
    (message.images?.length ?? 0) === (sent.images?.length ?? 0) &&
    !sent.images?.some(
      ({ url, name }, i) => message.images?.[i]?.url !== url || message.images?.[i]?.name !== name,
    )
  );
}

type Pending = { sent: Outgoing; clientId?: string; finish: (ok: boolean, error?: string) => void };
export class Delivery {
  private readonly confirmed = new Set<string>();
  private readonly pending = new Map<string, Pending>();
  constructor(private readonly report: (message: string) => void) {}
  echo(id: string, message: Message) {
    const pending = this.pending.get("echo:" + id);
    if (!pending || !matches(pending.sent, message)) return;
    const key = JSON.stringify([id, message.id]);
    if (this.confirmed.has(key)) return;
    this.confirmed.add(key);
    if (this.confirmed.size > 128) this.confirmed.delete(this.confirmed.values().next().value!);
    pending.finish(true);
  }
  acknowledge(frame: Record<string, unknown>) {
    if (typeof frame.clientId !== "string" || typeof frame.ok !== "boolean") return;
    const pending = this.pending.get(frame.clientId);
    if (
      !pending ||
      pending.clientId !== frame.clientId ||
      pending.sent.workspaceId !== frame.workspaceId
    )
      return;
    if (frame.ok) pending.finish(true);
    else
      pending.finish(
        false,
        typeof frame.error === "string" && frame.error
          ? frame.error
          : uiText("theMessageWasRejectedYourDraftWas"),
      );
  }
  unscopedError() {
    if (this.pending.size !== 1) return;
    const only = this.pending.values().next().value;
    if (only && !only.clientId) only.finish(false);
  }
  cancel(silent = false) {
    if (!silent && this.pending.size) this.report(unconfirmed());
    for (const p of this.pending.values()) p.finish(false);
  }
  send(socket: WebSocket, message: Outgoing, waitForEcho: boolean, clientId?: string) {
    const key = clientId ?? (waitForEcho ? "echo:" + message.workspaceId : null);
    if (key && this.pending.has(key)) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let settled = false;
      const finish = (ok: boolean, error?: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (key) this.pending.delete(key);
        if (error) this.report(error);
        resolve(ok);
      };
      if (key) {
        this.pending.set(key, { sent: message, clientId, finish });
        timer = setTimeout(() => finish(false, unconfirmed()), 20000);
      }
      try {
        socket.send(JSON.stringify({ type: "send_message", ...message, clientId }));
        if (socket.readyState !== WebSocket.OPEN) finish(false, unconfirmed());
        else if (!key) finish(true);
      } catch {
        finish(false, uiText("theMessageCouldNotBeSentTry"));
      }
    });
  }
}
