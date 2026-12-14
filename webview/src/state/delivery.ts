import type { Message, MessageImage } from "./useServer";

type Outgoing = {
  workspaceId: string;
  content: string;
  target?: string;
  images?: MessageImage[];
  quote?: { messageId: string; agentId: string | null; content: string };
};

const unconfirmed = "Delivery not confirmed. Check the conversation before retrying.";

function localCommand(content: string) {
  const command = content.replace(/(?:^|\s)@\S+\s*/, " ").trim();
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

export class Delivery {
  private readonly pending = new Map<
    string,
    { sent: Outgoing; finish: (ok: boolean, error?: string) => void }
  >();
  constructor(private readonly report: (message: string) => void) {}
  echo(id: string, message: Message) {
    const pending = this.pending.get(id);
    if (pending && matches(pending.sent, message)) pending.finish(true);
  }
  unscopedError() {
    if (this.pending.size === 1) this.cancel(true);
  }
  cancel(silent = false) {
    if (!silent && this.pending.size) this.report(unconfirmed);
    for (const p of this.pending.values()) p.finish(false);
  }
  send(socket: WebSocket, message: Outgoing, waitForEcho: boolean) {
    const { workspaceId } = message;
    if (waitForEcho && this.pending.has(workspaceId)) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let settled = false;
      const finish = (ok: boolean, error?: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (waitForEcho) this.pending.delete(workspaceId);
        if (error) this.report(error);
        resolve(ok);
      };
      if (waitForEcho) {
        this.pending.set(workspaceId, { sent: message, finish });
        timer = setTimeout(() => finish(false, unconfirmed), 20000);
      }
      try {
        socket.send(JSON.stringify({ type: "send_message", ...message }));
        if (socket.readyState !== WebSocket.OPEN) finish(false, unconfirmed);
        else if (!waitForEcho) finish(true);
      } catch {
        finish(false, "The message could not be sent. Try again.");
      }
    });
  }
}
