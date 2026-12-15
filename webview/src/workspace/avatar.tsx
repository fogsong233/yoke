import { liveMessage } from "./agents";
import { ThemeSprite } from "../ui/widgets";
import type { AgentInfo, Message, Workspace } from "../state/useServer";

export function isImageAvatar(avatar: string): boolean {
  return (
    avatar.includes("/") ||
    avatar.endsWith(".jpg") ||
    avatar.endsWith(".png") ||
    avatar.endsWith(".webp")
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
