import type { ProjectLink } from "../state/useServer";

// Whether a project session reports to the lead, as the user switches it.
// The lead itself has no switch.
export function ReportSwitch({
  link,
  onSet,
  sheet = false,
  disabled = false,
  className = "btn-ghost ws-report-btn",
}: {
  link?: ProjectLink;
  onSet: (reports: boolean) => void;
  className?: string;
  sheet?: boolean;
  disabled?: boolean;
}) {
  if (link?.role !== "worker") return null;
  const reports = !link.unreported;
  if (sheet) {
    const onHint = "Turning off clears queued requests from the lead.";
    const offHint = "Let the lead send work and receive updates.";
    return (
      <button
        type="button"
        className="drawer-report"
        role="switch"
        aria-label="Report to lead"
        aria-description={reports ? onHint : offHint}
        aria-checked={reports}
        disabled={disabled}
        onClick={() => onSet(!reports)}
      >
        <span className="drawer-report-label">
          Report to lead
          <small aria-hidden={!reports}>{onHint}</small>
          <small aria-hidden={reports}>{offHint}</small>
        </span>
        <span className="drawer-report-track" aria-hidden="true" />
      </button>
    );
  }
  return (
    <button
      className={`${className} report-switch${reports ? " on" : ""}`}
      aria-pressed={reports}
      title={
        reports
          ? "Reports to the project's lead, which may send it work. Click to stop: it keeps reading the board and history"
          : "Your own session: the lead neither hears from it nor sends it work. Click to report to the lead"
      }
      onClick={() => onSet(!reports)}
    >
      {reports ? "Reports to lead" : "Not reporting"}
    </button>
  );
}
