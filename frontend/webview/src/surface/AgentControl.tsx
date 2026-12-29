import { useContext, useEffect, useState, useRef } from "react";
import { matchesPermissionScope } from "agent-team-wire/protocol/permissions";
import { SurfaceContext } from "./surface-context";
import type { SurfaceInfo } from "./types";

export function AgentControl({
  surface,
  release,
  ready,
}: {
  surface: SurfaceInfo;
  release?: string;
  ready: boolean;
}) {
  const { center, workspace, permissions } = useContext(SurfaceContext);
  const [selected, select] = useState("");
  const [pending, setPending] = useState(false);
  const awaiting = useRef<{ workspaceId: string; agentId: string } | undefined>(undefined);
  const [error, setError] = useState<string>();
  const { hostId, id: surfaceId, controller } = surface;
  const agents =
    workspace && !workspace.portable && !workspace.archivedAt && !workspace.projectLink?.isolated
      ? workspace.agents
      : [];
  const member =
    agents.find((a) => a.id === selected) ?? (agents.length === 1 ? agents[0] : undefined);
  const subject = {
    hostId,
    projectId: workspace?.projectLink?.projectId,
    workspaceId: workspace?.id,
    agentId: member?.id,
  };
  const denied = (action: "view" | "input") =>
    permissions?.rules.some(
      (rule) => rule.modes[action] === "deny" && matchesPermissionScope(rule, subject),
    );
  const blocked = denied("view");
  const readOnly = denied("input");
  const observing =
    controller &&
    permissions?.active.some(
      (grant) =>
        grant.action === "view" &&
        grant.hostId === hostId &&
        grant.target === surfaceId &&
        grant.agentId === controller.agentId &&
        grant.workspaceId === controller.workspaceId,
    );
  useEffect(() => {
    if (!center) return;
    const done = (message?: string) => {
      awaiting.current = undefined;
      setError(message);
      setPending(false);
    };
    const off = center.subscribe(
      (raw) => {
        if (!awaiting.current || !raw || typeof raw !== "object" || !("type" in raw)) return;
        if (
          raw.type === "surface_error" &&
          "hostId" in raw &&
          raw.hostId === hostId &&
          "surfaceId" in raw &&
          raw.surfaceId === surfaceId &&
          "operation" in raw &&
          (raw.operation === "surface_delegate" || raw.operation === "surface_lease_grant")
        ) {
          done(
            "message" in raw && typeof raw.message === "string"
              ? raw.message
              : "Device denied control.",
          );
        }
        if (raw.type === "surface_state" && "surface" in raw) {
          const value = raw.surface as SurfaceInfo | undefined;
          if (
            value?.hostId === hostId &&
            value.id === surfaceId &&
            value.controller?.agentId === awaiting.current.agentId &&
            value.controller.workspaceId === awaiting.current.workspaceId
          )
            done();
        }
      },
      (online) => {
        if (!online && awaiting.current) done("Connection lost");
      },
    );
    return off;
  }, [center, hostId, surfaceId]);
  useEffect(() => {
    if (!pending) return;
    const timer = setTimeout(() => {
      awaiting.current = undefined;
      setError("Waiting for device confirmation timed out. Check control status.");
      setPending(false);
    }, 35000);
    return () => clearTimeout(timer);
  }, [pending]);
  if (controller)
    return (
      <div className="live-viewport-hint" role="status">
        {observing ? "Read-only access for" : "Controlled by"}{" "}
        {controller.workspaceId === workspace?.id
          ? (agents.find((a) => a.id === controller.agentId)?.name ?? controller.agentId)
          : "another conversation"}{" "}
        · {controller.runId.slice(0, 8)}
      </div>
    );
  if (!workspace || !agents.length || !center || (surface.controlMode === "human" && !release))
    return null;
  const disabled =
    !ready || !member || member.busy || blocked || pending || surface.controlMode === "ai";
  const delegate = (observe: boolean) => {
    if (disabled || !member || awaiting.current || (!observe && readOnly)) return;
    const recipient = { workspaceId: workspace.id, agentId: member.id };
    awaiting.current = recipient;
    setPending(true);
    setError(undefined);
    if (
      !center.send({
        type: "surface_delegate",
        ...recipient,
        hostId,
        surfaceId,
        release,
        ttlMs: 300000,
        ...(observe && { readOnly: true }),
      })
    ) {
      setError("Connection lost");
      awaiting.current = undefined;
      setPending(false);
    }
  };
  return (
    <div className="live-viewport-inputs">
      <div className="live-viewport-tools">
        <select
          aria-label="Control agent"
          value={member?.id ?? ""}
          onChange={(event) => {
            setError(undefined);
            select(event.target.value);
          }}
          disabled={!!pending}
        >
          <option value="">Choose agent</option>
          {agents.map((agent) => (
            <option key={agent.id} value={agent.id} disabled={agent.busy}>
              {agent.name} · {workspace.name}
              {agent.busy ? " (busy)" : ""}
            </option>
          ))}
        </select>
        {pending || blocked ? (
          <button type="button" disabled>
            {pending ? "Waiting for approval…" : "Blocked"}
          </button>
        ) : (
          <>
            {permissions && (
              <button
                type="button"
                disabled={disabled}
                title="The agent can observe this target without sending input."
                onClick={() => delegate(true)}
              >
                Allow read-only
              </button>
            )}
            {!readOnly && (
              <button type="button" disabled={disabled} onClick={() => delegate(false)}>
                {release ? "Hand over to agent" : "Allow agent"}
              </button>
            )}
          </>
        )}
      </div>
      <span className="live-viewport-hint">
        {error ??
          (blocked
            ? "Viewing this target is blocked by a permission policy."
            : member?.busy
              ? "Wait for the agent to finish, or choose an idle agent."
              : readOnly
                ? "Read only · The agent can observe this target for up to 5 min on its next turn. Input is blocked by policy."
                : "Next turn · up to 5 min. Send instructions in chat. Closing preview does not stop the agent.")}
      </span>
    </div>
  );
}

export function AddressBar({ navigate }: { navigate: (url: string) => boolean }) {
  const [url, setUrl] = useState("");
  const [error, setError] = useState(false);
  return (
    <form
      className="live-viewport-text"
      onSubmit={(event) => {
        event.preventDefault();
        try {
          const target = new URL(url.includes("://") ? url : "https://" + url);
          if (
            !["http:", "https:"].includes(target.protocol) ||
            target.username ||
            target.password ||
            !target.hostname ||
            !navigate(target.href)
          )
            throw Error();
          setUrl(target.href);
          setError(false);
        } catch {
          setError(true);
        }
      }}
    >
      <input
        placeholder="Enter website address"
        aria-label="Browser address"
        autoComplete="off"
        value={url}
        onChange={(event) => setUrl(event.target.value.trim())}
        maxLength={8192}
      />
      <button type="submit" disabled={!url}>
        Go
      </button>
      {error && <span role="alert">Enter an HTTP or HTTPS address without credentials.</span>}
    </form>
  );
}
