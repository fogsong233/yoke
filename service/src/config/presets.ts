export interface AgentPreset {
  name: string;
  avatar: string;
  color: string;
}

// Avatar strings also appear as text in agent notices and older clients.
export const AGENT_PRESETS: AgentPreset[] = [
  { name: "Architect", avatar: "✦", color: "#8ab4f8" },
  { name: "Builder", avatar: "⬡", color: "#9aa0a6" },
  { name: "Reviewer", avatar: "△", color: "#81c995" },
  { name: "Explorer", avatar: "⊙", color: "#fdd663" },
];

export * from "yoke/src/drivers/models";
