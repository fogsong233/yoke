import { render } from "@testing-library/react";
import { expect, it } from "vitest";
import { AGENT_PRESETS } from "../../service/src/config/presets";
import { resolveAgentIdentity } from "../src/core/agent-identity";
import type { AgentInfo } from "../src/state/useServer";
import { AgentAvatar, AgentGlyph, Avatar } from "../src/workspace/avatar";
import { render as renderExpressive } from "./renderExpressive";

const legacyAgent: AgentInfo = {
  id: "agent",
  name: "Alice",
  model: "claude-opus-5-5",
  avatar: "avatars/Alice.jpg",
  color: "#F0D264",
  isDefault: true,
};

it.each([
  ["Architect", "diamond"],
  ["Builder", "hex"],
  ["Reviewer", "prism"],
  ["Explorer", "star"],
])("renders the %s preset as %s after a custom name is chosen", (name, glyph) => {
  const preset = AGENT_PRESETS.find((preset) => preset.name === name)!;
  const agent = { ...preset, name: "Custom agent" };
  const { container, getByTitle } = render(<Avatar {...agent} size={20} />);
  const mark = getByTitle(agent.name);
  expect(mark.dataset.glyph).toBe(glyph);
  expect(mark.style.background).toBe("");
  expect(mark.querySelector("svg")?.getAttribute("width")).toBe("20");
  expect(resolveAgentIdentity(agent).color).toBe(preset.color);
  expect(container.querySelector("img")).toBeNull();
});

it("uses a recognized glyph before a saved preset and falls back by name", () => {
  expect(resolveAgentIdentity({ name: "Architect", avatar: "✦", glyph: "hex" }).glyph).toBe("hex");
  expect(resolveAgentIdentity({ name: "Architect", avatar: "✦", glyph: "unknown" }).glyph).toBe(
    "diamond",
  );
  const name = "评审员";
  const fallback = resolveAgentIdentity({ name });
  expect(resolveAgentIdentity({ name, glyph: null, avatar: "avatars/Alice.jpg" })).toEqual(
    fallback,
  );
  expect(resolveAgentIdentity({ name, glyph: "unknown" })).toEqual(fallback);
  expect(resolveAgentIdentity({ name: "Renamed" }).glyph).not.toBe(fallback.glyph);
});

it.each(["avatars/Kisara.jpg", "./avatars/Isla.jpg", "/avatars/Alice.jpg?v=1"])(
  "renders the saved preset path %s without an image request",
  (avatar) => {
    const { container, getByTitle } = render(<AgentAvatar agent={{ ...legacyAgent, avatar }} />);
    const mark = getByTitle(`Alice (${legacyAgent.model})`);
    expect(mark.dataset.glyph).toBe(resolveAgentIdentity({ name: "Alice" }).glyph);
    expect(mark.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    expect(container.querySelector("img")).toBeNull();
  },
);

it("keeps custom images in Avatar and lets Workbench render the same agent as a badge", () => {
  const agent = { ...legacyAgent, avatar: "https://example.test/avatars/Alice.jpg" };
  const { container, getByRole, getByTitle, rerender } = render(<Avatar {...agent} />);
  expect(getByRole("img", { name: agent.name }).getAttribute("src")).toBe(agent.avatar);

  rerender(<AgentGlyph agent={agent} size={14} />);
  expect(getByTitle(agent.name).querySelector("svg")?.getAttribute("height")).toBe("14");
  expect(container.querySelector("img")).toBeNull();
});

it("passes legacy agents through to Bloom's animated sprite in expressive mode", () => {
  const { getByRole, rerender } = renderExpressive(<AgentAvatar agent={legacyAgent} expressive />);
  expect(getByRole("img", { name: "Alice · Idle" }).getAttribute("data-form")).toBe("Alice");
  rerender(<AgentAvatar agent={{ ...legacyAgent, busy: true, activity: "Read" }} expressive />);
  expect(
    getByRole("img", { name: "Alice · Reading" }).querySelector("svg.sprite-loop"),
  ).not.toBeNull();
});
