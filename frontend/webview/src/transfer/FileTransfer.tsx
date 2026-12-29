import { useEffect, useRef, useState } from "react";
import type { FileTarget } from "agent-team-wire/protocol/shares";
import { TransferFailure } from "agent-team-wire/protocol/failure";
import {
  transferFile,
  type Download,
  type Progress,
  type TransferConnection,
} from "./file-transfer";
import { formatSize } from "../format";
import { Icon } from "../panels/Icon";

const connectionLabel: Record<TransferConnection, string> = {
  connecting: "Connecting",
  relaying: "Connecting via TURN",
  direct: "P2P connected",
  relay: "TURN connected",
  server: "Center relay",
  reconnecting: "Reconnecting",
};

export function DownloadAction(props: { onClick: () => void; disabled?: boolean }) {
  return (
    <button className="fp-btn fp-download" aria-label="Download" title="Download file" {...props}>
      <Icon name="download" />
      <span>Download</span>
    </button>
  );
}

export function FileTransfer({
  ws,
  hostId,
  path,
  download,
  refresh,
}: {
  ws: FileTarget;
  hostId?: string;
  path: string;
  download?: Download;
  refresh: () => void;
}) {
  const folder = !download;
  const input = useRef<HTMLInputElement>(null);
  const active = useRef<AbortController | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [error, setError] = useState("");
  useEffect(() => () => active.current?.abort(), []);
  useEffect(() => {
    if (!error || folder) return;
    const timeout = setTimeout(() => setError(""), 6000);
    return () => clearTimeout(timeout);
  }, [error, folder]);
  async function run(file?: File) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setProgress({ offset: 0, name: file?.name ?? path.split("/").at(-1)! });
    setError("");
    try {
      await transferFile(ws, hostId, path, file, controller.signal, setProgress, download);
      if (file && !controller.signal.aborted) refresh();
    } catch (e) {
      if (!controller.signal.aborted && !(e instanceof DOMException && e.name === "AbortError"))
        setError(
          e instanceof TransferFailure && e.code === "expired"
            ? "The file may have changed or the transfer expired. Reopen the file and try again."
            : e instanceof Error
              ? e.message
              : String(e),
        );
    } finally {
      active.current = null;
      setProgress(null);
    }
  }
  const size = progress?.size ?? 0;
  const showBytes =
    progress &&
    size > 0 &&
    (progress.offset > 0 ||
      (progress.connection !== "connecting" && progress.connection !== "relaying"));
  return (
    <>
      {folder && (
        <input
          type="file"
          hidden
          ref={input}
          aria-label="File to upload"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void run(file);
          }}
        />
      )}
      {folder ? (
        <button
          className="fp-btn"
          title="Upload to this folder"
          disabled={!!progress}
          onClick={() => input.current?.click()}
        >
          Upload
        </button>
      ) : (
        <DownloadAction disabled={!!progress} onClick={() => void run()} />
      )}
      {progress && (
        <div className="fp-transfer" role="status">
          <span title={progress.name}>
            {progress.finishing
              ? "Finalizing · "
              : progress.connection
                ? connectionLabel[progress.connection] + " · "
                : !progress.size && "Preparing file · "}
            {progress.name}
          </span>
          {showBytes ? (
            <>
              <progress value={progress.offset} max={size} aria-label="Transferred bytes" />
              <span>
                {formatSize(progress.offset)} / {formatSize(size)}
              </span>
            </>
          ) : null}
          <button
            className="fp-btn"
            disabled={progress.finishing}
            onClick={() => active.current?.abort()}
          >
            Cancel
          </button>
        </div>
      )}
      {error && (
        <div role="alert" className={folder ? "fp-transfer file-error" : "fp-toast"}>
          {error}
        </div>
      )}
    </>
  );
}
