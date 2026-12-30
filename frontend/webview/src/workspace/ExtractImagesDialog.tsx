import { t as uiText, useLocale } from "../i18n";
import { deviceLabel } from "../core/device-label";
import { formatSize } from "../format";
import { useRef, useState } from "react";
import { useDialogKeys, useOverlayDismiss } from "./dialogs";

export function ExtractImagesDialog({
  source,
  file,
  size,
  destinations,
  onConfirm,
  onClose,
}: {
  source: string;
  file: string;
  size: number;
  destinations: readonly { id: string; label: string; connected: boolean }[];
  onConfirm: (id: string) => void;
  onClose: () => void;
}) {
  useLocale();
  const readRef = useRef<HTMLInputElement>(null);
  useDialogKeys(readRef, onClose);
  const overlay = useOverlayDismiss(onClose);
  const [destId, setDestId] = useState("");
  const [allowRead, setAllowRead] = useState(false);
  const [allowExtract, setAllowExtract] = useState(false);

  // Only online devices are offered. A pick that dropped out (offline, or
  // gone from the list) stays as a checked, disabled row: the selection is
  // never switched behind the user's back.
  const rows: { id: string; label: string; connected: boolean }[] = [
    ...destinations.filter((d) => d.connected),
    ...(destId && !destinations.some((d) => d.id === destId && d.connected)
      ? [destinations.find((d) => d.id === destId) ?? { id: destId, label: "", connected: false }]
      : []),
  ];
  const dest = destinations.find((d) => d.id === destId);
  const valid = !!dest && dest.connected && allowRead && allowExtract;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!valid || !dest) return;
    onConfirm(dest.id);
  };

  return (
    <div className="dialog-overlay" {...overlay}>
      <form
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-label={uiText("extractImages")}
        onClick={(e) => e.stopPropagation()}
        onSubmit={handleSubmit}
      >
        <div className="dialog-title">{uiText("extractImages")}</div>
        <p className="dialog-body">
          {uiText("extractTheEmbeddedImagesOf") + " "}
          <b style={{ overflowWrap: "anywhere" }}>{file}</b> ({formatSize(size)}
          {uiText("from") + " "}
          <b>{source}</b>.
        </p>
        <div className="dialog-field">
          <span>{uiText("targetDevice")}</span>
          {rows.map((row) => (
            <label key={row.id} className="dialog-check">
              <input
                type="radio"
                name="destination"
                checked={destId === row.id}
                disabled={!row.connected}
                onChange={() => setDestId(row.id)}
              />
              <span style={{ overflowWrap: "anywhere" }}>
                {deviceLabel(row, destinations)}
                {row.connected ? "" : uiText("unavailable")}
              </span>
            </label>
          ))}
          {rows.length === 0 && <p role="status">{uiText("noOnlineDevices")}</p>}
        </div>
        <label className="dialog-check">
          <input
            ref={readRef}
            type="checkbox"
            checked={allowRead}
            onChange={(e) => setAllowRead(e.target.checked)}
          />
          {uiText("allowReadingAndTransferringThisPdf")}
        </label>
        <label className="dialog-check">
          <input
            type="checkbox"
            checked={allowExtract}
            onChange={(e) => setAllowExtract(e.target.checked)}
          />
          {uiText("allowTheTargetDeviceToReceiveIt")}
        </label>
        <p
          style={{
            fontSize: "calc(var(--font-size) * 12 / 13)",
            color: "var(--text-muted)",
            lineHeight: 1.5,
            margin: "4px 0",
          }}
        >
          {uiText("temporaryCopiesAreRemovedWhenExtractionFinishes")}
        </p>
        <div className="dialog-actions">
          <button type="button" className="btn-secondary" onClick={onClose}>
            {uiText("cancel")}
          </button>
          <button type="submit" className="btn-primary" disabled={!valid}>
            {uiText("extractImages")}
          </button>
        </div>
      </form>
    </div>
  );
}
