export interface AgentIdentitySource {
  name: string;
  glyph?: string | null;
  avatar?: string;
}

interface AgentIdentity {
  readonly glyph: "diamond" | "hex" | "prism" | "star";
  readonly avatar: string;
  readonly color: string;
  readonly path: string;
  readonly outline?: boolean;
  readonly centerDot?: boolean;
}

const identities: readonly AgentIdentity[] = [
  {
    glyph: "diamond",
    avatar: "✦",
    color: "#8ab4f8",
    path: "M8 2.2C8.5 5.4 10.6 7.5 13.8 8C10.6 8.5 8.5 10.6 8 13.8C7.5 10.6 5.4 8.5 2.2 8C5.4 7.5 7.5 5.4 8 2.2Z",
  },
  {
    glyph: "hex",
    avatar: "⬡",
    color: "#9aa0a6",
    path: "M8 2.2L13 5.1v5.8L8 13.8 3 10.9V5.1z",
    outline: true,
    centerDot: true,
  },
  {
    glyph: "prism",
    avatar: "△",
    color: "#81c995",
    path: "M8 2.5L13.5 12H2.5z",
    outline: true,
  },
  {
    glyph: "star",
    avatar: "⊙",
    color: "#fdd663",
    path: "M8 3.5a4.5 4.5 0 1 1 0 9 4.5 4.5 0 1 1 0-9Z",
    outline: true,
    centerDot: true,
  },
];

const legacyPresetAvatar = /^(?:\.?\/)?avatars\/(?:kisara|isla|alice)\.jpg(?:[?#].*)?$/i;

export function usesGeometricAvatar(avatar: string): boolean {
  return (
    !avatar || legacyPresetAvatar.test(avatar) || identities.some((mark) => mark.avatar === avatar)
  );
}

export function resolveAgentIdentity(agent: AgentIdentitySource): AgentIdentity {
  const selected =
    identities.find((mark) => mark.glyph === agent.glyph) ??
    identities.find((mark) => mark.avatar === agent.avatar);
  if (selected) return selected;

  let hash = 2166136261;
  for (let i = 0; i < agent.name.length; i++) {
    hash = Math.imul(hash ^ agent.name.charCodeAt(i), 16777619);
  }
  return identities[(hash >>> 0) % identities.length];
}
