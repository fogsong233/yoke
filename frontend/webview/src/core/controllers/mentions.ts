import type { AgentInfo } from "../../state/useServer";

export function addressedTo(text: string) {
  return text.match(/(?:^|\s)@(\S+)/)?.[1] ?? null;
}

export function resolveMention(agents: AgentInfo[], token: string) {
  return agents.find((agent) => agent.name === token || agent.id === token);
}

export function mentionToken(agents: AgentInfo[], agent: AgentInfo) {
  const { name, id } = agent;
  return name &&
    !/\s/.test(name) &&
    !agents.some((other) => other.id !== id && (other.name === name || other.id === name))
    ? name
    : id;
}
