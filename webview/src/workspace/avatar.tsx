import { liveMessage } from "./agents";
import { ThemeSprite } from "../ui/widgets";
import type { AgentInfo, Message, Workspace } from "../state/useServer";
import {
  resolveAgentIdentity,
  usesGeometricAvatar,
  type AgentIdentitySource,
} from "../core/agent-identity";

export function isImageAvatar(avatar: string): boolean {
  return (
    avatar.includes("/") ||
    avatar.endsWith(".jpg") ||
    avatar.endsWith(".png") ||
    avatar.endsWith(".webp")
  );
}

export function AgentGlyph({
  agent,
  size = 16,
  title = agent.name,
  className,
}: {
  agent: AgentIdentitySource;
  size?: number;
  title?: string;
  className?: string;
}) {
  const { glyph, color, path, outline, centerDot } = resolveAgentIdentity(agent);
  return (
    <span
      className={className}
      data-glyph={glyph}
      title={title}
      style={{ display: "inline-flex", flexShrink: 0, verticalAlign: "middle", color }}
    >
      <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
        <path
          d={path}
          fill={outline ? "none" : "currentColor"}
          stroke={outline ? "currentColor" : undefined}
          strokeWidth={1.4}
          strokeLinejoin="round"
        />
        {centerDot && <circle cx={8} cy={8} r={1.5} fill="currentColor" />}
      </svg>
    </span>
  );
}

export function Avatar({
  avatar,
  color,
  name,
  size = 28,
  title,
}: {
  avatar: string;
  color: string;
  name: string;
  size?: number;
  title?: string;
}) {
  if (usesGeometricAvatar(avatar)) {
    return (
      <AgentGlyph agent={{ name, avatar }} size={size} title={title} className="agent-avatar" />
    );
  }
  const isImg = isImageAvatar(avatar);
  return (
    <div
      className="agent-avatar"
      style={{
        width: size,
        height: size,
        background: isImg ? "transparent" : color,
        fontSize: size * 0.5,
      }}
      title={title ?? name}
    >
      {isImg ? (
        <img
          src={avatar}
          alt={name}
          style={{ width: size, height: size, borderRadius: "50%", objectFit: "cover" }}
        />
      ) : (
        avatar
      )}
    </div>
  );
}

export function AgentAvatar({
  agent,
  size = 28,
  expressive,
  message,
  workspace,
}: {
  agent: AgentInfo;
  size?: number;
  expressive?: boolean;
  message?: Message;
  workspace?: Workspace;
}) {
  if (expressive) {
    const source = message ?? (workspace && liveMessage(workspace, agent));
    return <ThemeSprite agent={agent} message={source} size={size} />;
  }
  return (
    <Avatar
      avatar={agent.avatar}
      color={agent.color}
      name={agent.name}
      size={size}
      title={`${agent.name} (${agent.model})`}
    />
  );
}
