import { t as uiText, useLocale } from "../i18n";
import { useEffect, useRef, useState } from "react";
import type { FileTarget } from "yoke-wire/protocol/shares";
import { TransferFailure } from "yoke-wire/protocol/failure";
import {
  transferFile,
  type Download,
  type Progress,
  type TransferConnection,
} from "./file-transfer";
import { formatSize } from "../format";
import { Icon } from "../panels/Icon";

const connectionLabel: Record<TransferConnection, string> = {
  get connecting() {
    return uiText("connecting");
  },
  get relaying() {
    return uiText("connectingViaTurn");
  },
  get direct() {
    return uiText("p2pConnected");
  },
  get relay() {
    return uiText("turnConnected");
  },
  get server() {
    return uiText("centerRelay");
  },
  get reconnecting() {
    return uiText("reconnecting");
  },
};

export function DownloadAction(props: { onClick: () => void; disabled?: boolean }) {
  useLocale();
  return (
    <button
      className="fp-btn fp-download"
      aria-label={uiText("download")}
      title={uiText("downloadFile")}
      {...props}
    >
      <Icon name="download" />
      <span>{uiText("download")}</span>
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
  useLocale();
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
            ? uiText("theFileMayHaveChangedOrThe")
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
          aria-label={uiText("fileToUpload")}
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
          title={uiText("uploadToThisFolder")}
          disabled={!!progress}
          onClick={() => input.current?.click()}
        >
          {uiText("upload")}
        </button>
      ) : (
        <DownloadAction disabled={!!progress} onClick={() => void run()} />
      )}
      {progress && (
        <div className="fp-transfer" role="status">
          <span title={progress.name}>
            {progress.finishing
              ? uiText("finalizing")
              : progress.connection
                ? connectionLabel[progress.connection] + " · "
                : !progress.size && uiText("preparingFile")}
            {progress.name}
          </span>
          {showBytes ? (
            <>
              <progress
                value={progress.offset}
                max={size}
                aria-label={uiText("transferredBytes")}
              />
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
            {uiText("cancel")}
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
