import { expect, it } from "vitest";
import { z } from "zod";
import { leadToolset, workerToolset, type PanelApi } from "../core/project/tools";

const project = {
  id: "p1",
  name: "Example",
  root: "/srv/project",
  leadWorkspaceId: "lead",
  createdAt: 0,
};
const api = {} as PanelApi;
const notes = "/notes";
const roles = {
  lead: leadToolset(api, project, notes, ["model-a", "model-b"]),
  worker: workerToolset(api, "worker", project, notes),
  isolated: workerToolset(api, "worker", project, notes, true),
  own: workerToolset(api, "worker", project, notes, false, true),
};

// Reproduce the common model-facing payload without provider-specific framing.
// The byte budget includes all descriptions and schemas, without tool results.
function payload(role: keyof typeof roles) {
  const { instructions, tools } = roles[role];
  const declarations = tools.map(({ name, description, shape }) => {
    const { $schema: _, ...inputSchema } = z.toJSONSchema(z.object(shape));
    return { name, description, inputSchema };
  });
  return { instructions, declarations };
}

it.each([
  ["lead", 22, 15000],
  ["worker", 17, 12200],
  ["isolated", 3, 2300],
  ["own", 9, 5600],
] as const)("keeps the %s prompt compact without reducing its tool count", (role, count, limit) => {
  const { instructions, declarations } = payload(role);
  expect(new Set(declarations.map((tool) => tool.name)).size).toBe(count);
  expect(Buffer.byteLength(instructions + JSON.stringify(declarations))).toBeLessThan(limit);
});

it("retains matching reader definitions across a reporting change", () => {
  const readers = payload("own").declarations.filter((t) => t.name !== "read_objective");
  const worker = payload("worker").declarations;
  expect(readers).toHaveLength(8);
  for (const reader of readers) expect(worker).toContainEqual(reader);
});

it("keeps the role and delegation limits explicit", () => {
  expect(roles.lead.instructions).toContain("only at the user's request");
  expect(roles.lead.instructions).toContain("Retry a failed turn at most once");
  expect(roles.worker.instructions).toContain("until the user requests work");
  expect(roles.worker.instructions).toContain("Ask the user directly");
  expect(roles.own.instructions).toContain("do not report");
  expect(roles.isolated.instructions).toContain("not yours to look at via tools or files");
});
