import { ExtractImagesDialog } from "./ExtractImagesDialog";
import type { ShareTarget } from "agent-team-wire/protocol/shares";
import { useEffect, useState } from "react";
import { deviceLabel } from "../core/device-label";
import { formatSize } from "../format";
import { DeviceBrowser } from "../devices/DeviceBrowser";
import type { CodeQuote } from "../panels/FilesPanel";
import type { HostInfo, TaskSearch } from "../state/useServer";
import { TaskSearchDialog } from "./TaskSearchDialog";

export function TaskSearchPanel({
  search,
  hosts,
  agent,
  connected,
  onClose,
  onRetry,
  onExtract,
  onQuote,
}: {
  search: TaskSearch;
  hosts: HostInfo[];
  agent?: string;
  connected: boolean;
  onClose: () => void;
  onQuote?: (quote: CodeQuote) => void;
  onExtract: (search: TaskSearch, device: string, revision: string, destination: string) => void;
  onRetry: (targets: TaskSearch["targets"]) => void;
}) {
  const [extract, select] = useState<{
    device: string;
    label: string;
    revision: string;
    path: string;
    size: number;
  }>();
  const { pdf } = search;
  const busy = pdf?.state === "sending" || pdf?.state === "extracting";
  const candidates = hosts.filter((h) => h.type === "remote" && h.pdfImages && h.peerPool === 1);
  const [file, open] = useState<{ target: ShareTarget; path: string }>();
  const [retry, setRetry] = useState(false);
  const done = search.state === "done";
  const unfinished = search.targets.filter((t) =>
    search.runs.some((r) => r.device === t.device && r.status !== "done"),
  );
  const partial =
    unfinished.length > 0 || search.runs.some((r) => r.status === "done" && r.result.partial);
  const states = {
    requesting: "Requesting permission…",
    ready: "One search allowed next turn",
    searching: "Searching selected folders…",
    done: partial ? "Partial results" : "Search complete",
  };
  const scopes = search.targets.map((target) => {
    const host = hosts.find((h) => h.id === target.device);
    const folder = host?.shares?.find((s) => s.id === target.share && s.version === target.version);
    return {
      target,
      host,
      live: connected && host?.connected && !!folder,
      label: `${host ? deviceLabel(host, hosts) : target.device} · ${folder ? deviceLabel(folder, host?.shares ?? []) : target.share}`,
    };
  });
  const sourceLive = scopes.some(
    (s) => s.target.device === extract?.device && s.live && s.host?.peerPool === 1,
  );
  useEffect(() => {
    if (extract && !sourceLive) select(undefined);
  }, [extract, sourceLive]);
  const destination = hosts.find((h) => h.id === pdf?.destination);
  return (
    <>
      <section className="task-access" aria-label="File search">
        <span role="status">
          {agent} · {states[search.state]}
        </span>
        {done && !busy && unfinished.length > 0 && agent && (
          <button className="btn-inline" onClick={() => setRetry(true)}>
            Retry missing devices
          </button>
        )}
        <button type="button" className="btn-inline" onClick={onClose}>
          {busy ? "Cancel transfer" : done ? "Dismiss" : "Revoke"}
        </button>
        {scopes.length > 0 && (
          <div className="task-results" aria-label="Selected folders" role="group">
            {scopes.map(({ target, host, live, label }) => {
              const run = search.runs.find((r) => r.device === target.device);
              if (run?.status !== "done")
                return (
                  <div key={target.device}>
                    {label}
                    {!live ? " · unavailable" : run ? " · " + run.status : ""}
                  </div>
                );
              const { files, partial } = run.result;
              return (
                <details key={run.device}>
                  <summary>
                    {label} · {files.length} {files.length === 1 ? "match" : "matches"}
                    {partial ? " · incomplete" : ""}
                    {!live ? " · unavailable" : ""}
                  </summary>
                  {files.map((f) => (
                    <div className="task-result" key={f.path}>
                      <button
                        type="button"
                        className="btn-inline"
                        disabled={!live}
                        onClick={() =>
                          open({ target: { ...target, revision: f.revision }, path: f.path })
                        }
                      >
                        <span>{f.path}</span>
                        <small>
                          {formatSize(f.size)} · {new Date(f.modified).toLocaleDateString()}
                        </small>
                      </button>
                      {done &&
                        host?.type === "remote" &&
                        host.peerPool === 1 &&
                        f.size > 0 &&
                        f.size <= 64 * 1024 * 1024 &&
                        /\.pdf$/i.test(f.path) &&
                        candidates.some((h) => h.id !== run.device) &&
                        (run.retained ? (
                          <span className="task-search-note">Search again to extract images</span>
                        ) : (
                          <button
                            type="button"
                            disabled={!live || busy}
                            className="btn-secondary"
                            onClick={() => select({ ...f, device: run.device, label })}
                          >
                            Extract images
                          </button>
                        ))}
                    </div>
                  ))}
                </details>
              );
            })}
            {pdf && (
              <div className="task-output" role="status">
                <span>
                  {scopes.find((s) => s.target.device === pdf.device)?.label ?? pdf.device}
                  {" · "}
                  {pdf.path} → {destination ? deviceLabel(destination, hosts) : pdf.destination}
                </span>
                {pdf.state === "sending"
                  ? "Transferring PDF…"
                  : pdf.state === "extracting"
                    ? "Extracting images…"
                    : pdf.state === "failed"
                      ? "Could not complete extraction. Check the device and search again."
                      : pdf.result?.partial
                        ? "Partial extraction"
                        : pdf.result?.images.length
                          ? "Images ready"
                          : "No embedded images"}
                {pdf.result?.images.map((data, i) => (
                  <a
                    key={i}
                    href={"data:image/png;base64," + data}
                    download={"image-" + (i + 1) + ".png"}
                  >
                    Save image {i + 1}
                  </a>
                ))}
              </div>
            )}
          </div>
        )}
      </section>
      {extract && sourceLive && (
        <ExtractImagesDialog
          file={extract.path}
          size={extract.size}
          source={extract.label}
          destinations={candidates.filter((h) => h.id !== extract.device)}
          onConfirm={(id) => {
            onExtract(search, extract.device, extract.revision, id);
            select(undefined);
          }}
          onClose={() => select(undefined)}
        />
      )}
      {file && (
        <DeviceBrowser
          initial={file}
          onQuote={onQuote}
          hosts={hosts}
          connected={connected}
          onClose={() => open(undefined)}
        />
      )}
      {retry && agent && (
        <TaskSearchDialog
          hosts={hosts.filter((h) => unfinished.some((t) => t.device === h.id))}
          agents={[{ id: search.agentId, name: agent }]}
          initial={{ agentId: search.agentId, targets: unfinished }}
          onGrant={(_, targets) => {
            setRetry(false);
            onRetry(targets);
          }}
          onClose={() => setRetry(false)}
        />
      )}
    </>
  );
}
