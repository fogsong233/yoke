import { afterEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { BoardPage } from "../src/project/BoardPage";
import { FilesPanel } from "../src/panels/FilesPanel";
import { PHONE } from "../src/viewport/viewport";
import css from "../src/themes/bloom/panels.css?raw";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("shares Bloom panel chrome and scopes full-screen board sizing to phones", () => {
  expect(css.trimStart()).toMatch(/^@media [^{]+\{\s*:root\[data-theme="bloom"\]/);
  expect(css).toContain("@media screen");
  expect(css).toContain("@media " + PHONE);
  expect(css).not.toMatch(/\.(code-view|code-text|diff-inner|diff-row|code-gutter)/);
  expect(css).toMatch(/prefers-reduced-motion: reduce[^]+?\.bn-caret\s*\{\s*transition: none/);
  expect(css).toMatch(/\.bn-item,\s*\.dir-entry\s*\{\s*min-height: 54px/);
  expect(css).toMatch(/\.dir-entry-name,\s*\.bn-name\s*\{[^}]+overflow-wrap: anywhere/);
  expect(css).toContain("env(safe-area-inset-bottom");
});

it("keeps the view switch, linked details, notes tree and back navigation on the grouped board", async () => {
  const ask = vi.fn();
  const note = { kind: "text", path: "notes/plan.md", content: "# Milestones", size: 12 };
  const listing = { kind: "dir", entries: [{ name: "plan.md", dir: false }] };
  vi.stubGlobal("fetch", (url: string) =>
    Promise.resolve(Response.json(url.includes("plan.md") ? note : listing)),
  );
  const { container } = render(
    <BoardPage
      project={{
        id: "p",
        root: "/work",
        name: "Studio",
        leadWorkspaceId: "w",
        createdAt: 0,
        objectives: [
          {
            id: "ui/chat",
            area: "ui",
            title: "Chat",
            goal: "Read messages",
            status: "active",
            priority: "normal",
            dependsOn: [],
            tasks: [{ id: "t1", text: "Measure", state: "doing" }],
            decisions: [],
            sessions: [],
            updatedAt: 0,
          },
        ],
      }}
      issues={[
        {
          id: "reader",
          title: "Reader",
          objectives: [],
          groups: [],
          updatedAt: 0,
          issues: [
            {
              id: "10-01#2",
              state: "open",
              evidence: "R",
              text: "Check wrapping",
              tags: ["phone"],
              objectives: ["ui/chat"],
            },
          ],
        },
      ]}
      sessions={new Map()}
      onClose={vi.fn()}
      onOpenSession={vi.fn()}
      onRename={vi.fn()}
      onDelete={vi.fn()}
      onAskLead={ask}
      onArchive={vi.fn()}
    />,
  );
  try {
    const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
    click("Dependencies");
    expect(container.querySelector(".bp-graph .bp-node")).not.toBeNull();
    click("List");
    fireEvent.click(container.querySelector(".bp-card")!);
    expect(container.querySelector(".bp-section .bp-tasks")?.textContent).toContain("Measure");
    click("Ask the lead");
    expect(ask).toHaveBeenCalledWith("ui/chat");
    click("Back");
    click(/^Issues/);
    const filter = screen.getByText("R", { selector: ".bi-ev" });
    const reveal = vi.fn();
    filter.closest("button")!.scrollIntoView = reveal;
    fireEvent.click(filter);
    expect(reveal).not.toHaveBeenCalled();
    document.documentElement.dataset.theme = "bloom";
    fireEvent.click(filter);
    expect(reveal).toHaveBeenCalledWith({ block: "nearest", inline: "nearest" });
    fireEvent.click(container.querySelector(".bi-row")!);
    expect(container.querySelector(".bp-detail .bi-evidence")?.textContent).toContain("Reproduced");
    expect(container.querySelector(".bp-detail .bp-ref")?.textContent).toContain("Chat");
    click("Back");
    click("Notes");
    fireEvent.click(await screen.findByRole("treeitem", { name: "plan.md" }));
    await screen.findByRole("heading", { name: "Milestones" });
    click("Back");
    expect(container.querySelector(".bn-page.has-file")).toBeNull();
    expect(css).toContain(".bp-views:not(.bp-modes) button::before");
    expect(css).toMatch(/\.bp-section,\s*\.bp-detail > .bp-md\s*\{[^}]*border-radius/);
  } finally {
    delete document.documentElement.dataset.theme;
  }
});

it("keeps file sizes, totals, folding, per-file changes and diff navigation alongside long names", async () => {
  const name = "a-very-long-module-name-for-testing-the-phone-list.ts";
  const file = { path: "src/" + name, status: "modified", added: 13542, removed: 200 };
  const changes = {
    top: "/work",
    base: "main",
    against: "main",
    files: [file, { path: "app.png", status: "added", added: null, removed: null }],
  };
  vi.stubGlobal("fetch", (url: string) => {
    if (url.startsWith("api/diff/file"))
      return Promise.resolve(Response.json({ path: file.path, diff: "@@ -1 +1 @@\n-old\n+new" }));
    if (url.startsWith("api/diff")) return Promise.resolve(Response.json(changes));
    return Promise.resolve(
      Response.json({
        kind: "dir",
        path: "/work",
        entries: [{ name, dir: false, size: 4096 }],
      }),
    );
  });
  const { container } = render(<FilesPanel wsId="w" target={{ path: "." }} roots={[]} />);
  await screen.findByText(name);
  expect(container.querySelector(".dir-entry-size")?.textContent).toContain("KB");
  fireEvent.click(screen.getByTitle("Changes against the base branch"));
  await screen.findByText("binary");
  expect(container.querySelector(".fp-bar .change-count")?.textContent).toContain("+13542");
  const folder = screen.getByTitle("src");
  fireEvent.click(folder);
  expect(screen.queryByText(name)).toBeNull();
  fireEvent.click(folder);
  expect(container.querySelector(".change-entry .diff-minus")?.textContent).toContain("200");
  fireEvent.click(screen.getByText(name));
  await waitFor(() => expect(container.querySelector(".diff-inner")).not.toBeNull());
  fireEvent.click(screen.getByTitle("All changes"));
  expect(screen.getByText(name)).toBeTruthy();
  expect(css).toMatch(/\.changes \.dir-entry\s*\{[^}]*min\(14vw, var\(--depth/);
  expect(css).toContain(".fp-bar:has(.fp-download, .change-count + .fp-btn)");
});
