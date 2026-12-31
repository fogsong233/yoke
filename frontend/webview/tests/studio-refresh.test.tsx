import { createRef, useEffect } from "react";
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { catalog } from "../src/core/catalog";
import { useWorkspaceControllers } from "../src/core/controllers/useWorkspaceControllers";
import { useNavigation } from "../src/core/navigation";
import type { Tab } from "../src/layout";
import { ChangesPanel } from "../src/panels/ChangesTree";
import type { Changes, ChangedFile } from "../src/panels/ChangesView";
import { useTreeRevision, type TreeHandle } from "../src/panels/fileResources";
import { FileTree } from "../src/panels/FileTree";
import { ChangedPreview, FileExplorer } from "../src/panels/PreviewPanes";
import { ReadingContext, useReadings } from "../src/panels/reading";
import { Sessions } from "../src/panels/Sessions";
import { TreeProvider, useDeviceFolds } from "../src/panels/TreeProvider";
import { useServer, type Workspace } from "../src/state/useServer";
import { FakeSocket } from "./fakeSocket";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  history.replaceState(null, "", "#/");
  localStorage.clear();
});

function serve() {
  const requests: {
    path: string;
    signal: AbortSignal;
    complete(value: unknown, status?: number): Promise<void>;
  }[] = [];
  vi.stubGlobal("fetch", (url: string, { signal }: { signal: AbortSignal }) => {
    const parsed = new URL(url, location.href);
    return new Promise<Response>((resolve) => {
      requests.push({
        path: parsed.searchParams.get("path") ?? parsed.pathname,
        signal,
        async complete(value, status = 200) {
          await act(async () => {
            resolve(Response.json(value, { status }));
            await Promise.resolve();
          });
        },
      });
    });
  });
  return requests;
}

const file = (name: string) => ({ name, dir: false, size: 10 });
const folder = (name: string) => ({ name, dir: true, size: 0 });
const listing = (path: string, ...entries: ReturnType<typeof file>[]) => ({
  kind: "dir",
  path,
  entries,
  truncated: false,
});

function watch(container: HTMLElement, ...retained: Element[]) {
  const removed: Element[] = [];
  const flashes: Node[] = [];
  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      for (const node of mutation.removedNodes)
        for (const element of retained) if (node.contains(element)) removed.push(element);
      for (const node of mutation.addedNodes)
        if (node.textContent?.includes("Loading")) flashes.push(node);
    }
  });
  observer.observe(container, { childList: true, subtree: true });
  return () => {
    observer.disconnect();
    expect(removed).toHaveLength(0);
    expect(flashes).toHaveLength(0);
  };
}

it.each(["file", "diff"])(
  "invalidates stale %s quotes on refresh without replacing the reader",
  async (kind) => {
    const requests = serve();
    const ask = vi.fn();
    const path = "source.txt";
    const props = { owner: "w", onOpen: vi.fn(), onAsk: ask };
    const view = (revision: number) =>
      kind === "file" ? (
        <FileExplorer
          {...props}
          hostId="local"
          previewOnly
          target={{ path }}
          onNotify={vi.fn()}
          revision={revision}
        />
      ) : (
        <ChangedPreview
          {...props}
          dir="."
          changes={{ top: "/repo", against: "HEAD" }}
          changed={{ path, added: 1, removed: 0, status: "modified" }}
          revision={revision}
        />
      );
    const body = (content: string) =>
      kind === "file"
        ? { kind: "text", path, content, truncated: false, size: content.length }
        : {
            diff: ["@@ -0,0 +1 @@", "+".concat(content)].join("\n"),
            path,
            binary: false,
            truncated: false,
          };
    const ui = render(view(0));
    await requests[0].complete(body("before"));
    const reader = ui.container.querySelector(kind === "file" ? ".code-view" : ".diff-view")!;
    const check = watch(ui.container, reader);
    const select = () =>
      fireEvent.click(reader.querySelector(kind === "file" ? ".code-gutter" : ".diff-add")!, {
        clientY: 1,
      });
    const button = () => screen.queryByRole<HTMLButtonElement>("button", { name: "Ask in chat" });
    select();
    expect(button()).toBeTruthy();
    ui.rerender(view(1));
    expect(button()!.disabled).toBe(true);
    fireEvent.click(button()!);
    expect(ask).not.toHaveBeenCalled();
    await requests[1].complete(body("before"));
    expect(button()!.disabled).toBe(false);
    ui.rerender(view(2));
    expect(button()!.disabled).toBe(true);
    await requests[2].complete(body("after"));
    expect(button()).toBeNull();
    expect(reader.closest(".yoke-source")?.getAttribute("data-picked")).toBe("false");
    expect(ask).not.toHaveBeenCalled();
    select();
    fireEvent.click(button()!);
    expect(ask).toHaveBeenCalledWith(
      expect.objectContaining({ from: 1, to: 1, text: kind === "file" ? "after" : "+after" }),
    );
    check();
  },
);

it("retains expanded file rows through refresh, delayed replies, offline, and compact path changes", async () => {
  const requests = serve();
  const open = vi.fn();
  const view = (revision: number, online = true) => (
    <FileTree
      query="ws=w"
      online={online}
      revision={revision}
      activePath="src/ui/app.ts"
      onOpen={open}
    />
  );
  const ui = render(view(0));
  expect(screen.getByRole("status").textContent).toBe("Loading…");
  await requests[0].complete(listing(".", folder("src"), file("readme")));
  const src = screen.getByTitle("src");
  fireEvent.click(src);
  await requests[1].complete(listing("src", folder("ui")));
  await requests[2].complete(listing("src/ui", file("app.ts")));
  const selected = screen.getByTitle("src/ui/app.ts");
  expect(screen.getByTitle("src/ui")).toBe(src);
  const tree = screen.getByRole("group");
  tree.scrollTop = 71;
  const check = watch(ui.container, tree, src, selected);
  ui.rerender(view(1));
  expect(screen.queryByRole("status")).toBeNull();
  expect(requests.slice(3).map((r) => r.path)).toEqual([".", "src", "src/ui"]);
  ui.rerender(view(2));
  expect(requests[3].signal.aborted).toBe(true);
  await requests[6].complete(listing(".", file("new.md"), folder("src")));
  await requests[3].complete(listing("."));
  await requests[7].complete(listing("src", folder("ui"), file("index.ts")));
  await requests[8].complete(listing("src/ui", file("api.ts"), file("app.ts")));
  expect(screen.getByTitle("src")).toBe(src);
  expect(src.getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByTitle("src/ui").getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByTitle("src/ui/app.ts")).toBe(selected);
  expect(selected.getAttribute("aria-current")).toBe("location");
  expect(screen.queryByTitle("readme")).toBeNull();
  expect(screen.getByTitle("new.md")).toBeTruthy();
  ui.rerender(view(2, false));
  expect(screen.queryByRole("status")).toBeNull();
  ui.rerender(view(3));
  await requests[9].complete({ error: "Unavailable" }, 503);
  const folderRow = screen.getByTitle("src/ui");
  await requests[10].complete(listing("src", folder("ui")));
  expect(screen.getByTitle("src/ui")).toBe(folderRow);
  expect(screen.getByTitle("src/ui/app.ts")).toBe(selected);
  fireEvent.click(selected);
  expect(open).toHaveBeenCalledWith("src/ui/app.ts");
  expect(tree.scrollTop).toBe(71);
  check();
});

it("separates trees by workspace and root, restores folds on return, and expands cached levels", async () => {
  const requests = serve();
  const ref = createRef<TreeHandle>();
  const view = (query: string, root: string) => (
    <TreeProvider>
      <FileTree ref={ref} query={query} root={root} revision={0} onOpen={vi.fn()} />
    </TreeProvider>
  );
  const ui = render(view("ws=a", "/repo"));
  await requests[0].complete(listing("/repo", folder("src")));
  fireEvent.click(screen.getByTitle("/repo/src"));
  await requests[1].complete(listing("/repo/src", file("a.ts")));
  ui.rerender(view("ws=b", "/repo"));
  expect(screen.queryByText("a.ts")).toBeNull();
  await requests[2].complete(listing("/repo", folder("src")));
  expect(screen.getByTitle("/repo/src").getAttribute("aria-expanded")).toBe("false");
  ui.rerender(view("ws=a", "/other"));
  expect(screen.queryByTitle("/repo/src")).toBeNull();
  ui.rerender(view("ws=a", "/repo"));
  expect(screen.getByText("a.ts")).toBeTruthy();
  expect(screen.queryByRole("status")).toBeNull();
  expect(ref.current!.hasExpanded()).toBe(true);
  act(() => ref.current!.collapseAll());
  expect(ref.current!.hasExpanded()).toBe(false);
  expect(screen.queryByText("a.ts")).toBeNull();
  act(() => ref.current!.expandAll());
  expect(ref.current!.hasExpanded()).toBe(true);
  expect(screen.getByText("a.ts")).toBeTruthy();
});

it("removes cached files on permission denial and when the workspace leaves the live set", async () => {
  const requests = serve();
  const view = (live: boolean, revision: number) => (
    <TreeProvider workspaces={live ? [session] : []}>
      {live && <FileTree query="ws=a" revision={revision} onOpen={vi.fn()} />}
    </TreeProvider>
  );
  const ui = render(view(true, 0));
  await requests[0].complete(listing(".", folder("private")));
  fireEvent.click(screen.getByTitle("private"));
  await requests[1].complete(listing("private", file("secret")));
  expect(screen.getByTitle("private/secret")).toBeTruthy();
  ui.rerender(view(true, 1));
  await requests[2].complete({ error: "Access denied" }, 403);
  expect(screen.queryByTitle("private")).toBeNull();
  expect(screen.getByRole("status").textContent).toBe("Access denied");
  expect(requests[3].signal.aborted).toBe(true);
  ui.rerender(view(true, 2));
  await requests[4].complete(listing(".", folder("private"), file("other")));
  fireEvent.click(screen.getByTitle("private"));
  expect(screen.queryByTitle("private/secret")).toBeNull();
  expect(screen.getByTitle("other")).toBeTruthy();
  ui.rerender(view(false, 2));
  ui.rerender(view(true, 2));
  expect(screen.queryByTitle("other")).toBeNull();
  expect(screen.getByRole("status").textContent).toBe("Loading…");
});

it("remembers device folds across panel remounts without mixing project, session or device IDs", () => {
  function Group({
    project,
    workspace,
    host,
  }: {
    project?: string;
    workspace: string;
    host: string;
  }) {
    const folds = useDeviceFolds(project, workspace);
    return <button aria-expanded={!folds.collapsed(host)} onClick={() => folds.toggle(host)} />;
  }
  const view = (project?: string, workspace = "a", host = "h") => (
    <TreeProvider>
      <Group key={workspace} project={project} workspace={workspace} host={host} />
    </TreeProvider>
  );
  const ui = render(view("p"));
  fireEvent.click(screen.getByRole("button"));
  const expanded = () => screen.getByRole("button").getAttribute("aria-expanded");
  expect(expanded()).toBe("false");
  ui.rerender(view(undefined, "p"));
  expect(expanded()).toBe("true");
  ui.rerender(view("p", "b", "other"));
  expect(expanded()).toBe("true");
  ui.rerender(view("p", "c"));
  expect(expanded()).toBe("false");
});

const changed = (path: string, added = 1): ChangedFile => ({
  path,
  status: "modified",
  added,
  removed: 0,
});
const changes = (...files: ChangedFile[]): Changes => ({
  top: "/repo",
  branch: "work",
  base: "main",
  against: "HEAD",
  truncated: false,
  files,
});

it("keeps the same collapsed Git row when updates compact and split its directory label", async () => {
  const requests = serve();
  const ref = createRef<TreeHandle>();
  const view = (revision: number) => (
    <ChangesPanel
      ref={ref}
      query="ws=a"
      dir="/repo"
      mode="tree"
      online
      revision={revision}
      onOpen={vi.fn()}
    />
  );
  const ui = render(view(0));
  const app = changed("src/ui/app.ts");
  const index = changed("src/index.ts");
  await requests[0].complete(changes(app, index));
  const row = screen.getByTitle("src");
  expect(ref.current!.hasExpanded()).toBe(true);
  fireEvent.click(row);
  expect(ref.current!.hasExpanded()).toBe(false);
  const check = watch(ui.container, row);
  ui.rerender(view(1));
  await requests[1].complete(changes(app));
  expect(screen.getByTitle("src/ui")).toBe(row);
  expect(row.getAttribute("aria-expanded")).toBe("false");
  ui.rerender(view(2));
  await requests[2].complete(changes(app, index));
  expect(screen.getByTitle("src")).toBe(row);
  expect(screen.queryByTitle(index.path)).toBeNull();
  check();

  fireEvent.click(row);
  const nested = screen.getByTitle("src/ui");
  fireEvent.click(nested);
  const retained = watch(ui.container, row, nested);
  ui.rerender(view(3));
  await requests[3].complete(changes(app));
  expect(screen.getByTitle("src")).toBe(row);
  expect(screen.getByTitle("src/ui")).toBe(nested);
  expect(nested.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByTitle(app.path)).toBeNull();
  retained();
});

it("keeps Git folds, scroll, selection and unchanged file references while updating totals", async () => {
  const requests = serve();
  const open = vi.fn<(model: Changes, file: ChangedFile) => void>();
  const view = (revision: number, online = true) => (
    <ChangesPanel
      query="ws=a"
      dir="/repo"
      mode="tree"
      online={online}
      revision={revision}
      activePath="src/app.ts"
      onOpen={open}
    />
  );
  const ui = render(view(0));
  await requests[0].complete(changes(changed("src/app.ts"), changed("doc/readme")));
  const doc = screen.getByTitle("doc");
  const app = screen.getByTitle("src/app.ts");
  fireEvent.click(doc);
  fireEvent.click(app);
  const first = open.mock.calls[0][1];
  const tree = screen.getByRole("group");
  tree.scrollTop = 88;
  const check = watch(ui.container, doc, app, tree);
  ui.rerender(view(1));
  expect(screen.queryByRole("status")).toBeNull();
  ui.rerender(view(1, false));
  ui.rerender(view(2));
  expect(screen.getByTitle("src/app.ts")).toBe(app);
  await requests[2].complete(
    changes(changed("doc/readme", 3), changed("src/app.ts"), changed("index.ts", 5)),
  );
  await requests[1].complete(changes());
  expect(screen.getByText("+9")).toBeTruthy();
  expect(doc.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByText("readme")).toBeNull();
  expect(screen.getByTitle("src/app.ts")).toBe(app);
  expect(app.getAttribute("aria-current")).toBe("location");
  expect(tree.scrollTop).toBe(88);
  fireEvent.click(app);
  expect(open.mock.calls[1][1]).toBe(first);
  ui.rerender(view(3));
  await requests[3].complete({ error: "Timeout" }, 503);
  expect(screen.getByTitle("index.ts")).toBeTruthy();
  check();
});

it("retains a zoomed image while refreshing its metadata", async () => {
  const requests = serve();
  const view = (revision: number) => (
    <FileExplorer
      owner="a"
      hostId="host"
      cwd="/w"
      revision={revision}
      target={{ path: "/w/logo.png" }}
      previewOnly
      onNotify={vi.fn()}
      onOpen={vi.fn()}
    />
  );
  const ui = render(view(0));
  await requests[0].complete({ kind: "image", path: "/w/logo.png", size: 8 });
  fireEvent.click(screen.getByText("1:1"));
  const image = screen.getByAltText("/w/logo.png");
  const check = watch(ui.container, image);
  ui.rerender(view(1));
  await requests[1].complete({ kind: "image", path: "/w/logo.png", size: 10 });
  expect(screen.getByAltText("/w/logo.png")).toBe(image);
  expect(screen.getByText("Fit")).toBeTruthy();
  check();
});

const session: Workspace = {
  id: "a",
  name: "A\tB\nC\u0000D\u0001E",
  project: "P",
  hostId: "local",
  cwd: "/repo",
  agents: [{ id: "x", name: "Agent", model: "m", avatar: "", color: "#abc", isDefault: true }],
  messages: [],
  createdAt: 1,
  projectLink: { projectId: "p", role: "lead" },
  git: { branch: "main", dirty: 1, ahead: 0, behind: 0 },
  pr: null,
};
const archived = {
  ...session,
  id: "b",
  name: "History",
  archivedAt: 2,
  projectLink: { projectId: "p", role: "worker" },
};

async function openReader(kind: "file" | "diff") {
  const requests = serve();
  const ask = vi.fn();
  const path = "source.txt";
  const props = { owner: session.id, onOpen: vi.fn(), onAsk: ask };
  const changes = { top: session.cwd, against: "HEAD" };
  const changed = { path, added: 1, removed: 0, status: "modified" as const };
  const tabs: Tab[] = [
    kind === "file"
      ? { kind, owner: session.id, id: "1", ref: { path } }
      : { kind, owner: session.id, id: "1", dir: ".", changes, file: changed },
    { kind: "chat", id: "2", owner: session.id },
  ];
  function Reader({
    active,
    compact = false,
    connection = 1,
    manual = 0,
  }: {
    active: string;
    compact?: boolean;
    connection?: number;
    manual?: number;
  }) {
    const readings = useReadings("project", [{ kind: "group", id: 0, active, tabs }], [session]);
    const revision = useTreeRevision(session, connection, manual);
    if (compact || active !== "1") return null;
    return (
      <ReadingContext.Provider value={readings.get("1")}>
        {kind === "file" ? (
          <FileExplorer
            {...props}
            previewOnly
            hostId={session.hostId}
            target={{ path }}
            onNotify={vi.fn()}
            revision={revision}
          />
        ) : (
          <ChangedPreview
            {...props}
            dir="."
            changes={changes}
            changed={changed}
            revision={revision}
          />
        )}
      </ReadingContext.Provider>
    );
  }
  const body = (content: string) =>
    kind === "file"
      ? { kind: "text", path, content, size: content.length, truncated: false }
      : { path, diff: `@@ -0,0 +1 @@\n+${content}`, binary: false, truncated: false };
  const ui = render(<Reader active="1" />);
  await requests[0].complete(body("before"));
  const reader = () => ui.container.querySelector(kind === "file" ? ".code-view" : ".diff-view")!;
  const select = () =>
    fireEvent.click(reader().querySelector(kind === "file" ? ".code-gutter" : ".diff-add")!, {
      clientY: 1,
    });
  const button = () => screen.queryByRole<HTMLButtonElement>("button", { name: "Ask in chat" });
  select();
  return { ask, body, button, reader, Reader, requests, select, ui };
}

it.each(["file", "diff"] as const)(
  "revalidates a revisited %s when an external edit leaves the Git dirty count unchanged",
  async (kind) => {
    const { ask, body, button, reader, Reader, requests, select, ui } = await openReader(kind);
    ui.rerender(<Reader active="1" compact />);
    ui.rerender(<Reader active="1" />);
    expect(requests).toHaveLength(1);
    expect(button()!.disabled).toBe(false);
    for (const [index, content] of ["before", "after!"].entries()) {
      ui.rerender(<Reader active="2" />);
      ui.rerender(<Reader active="1" />);
      expect(reader().textContent).toContain("before");
      const check = watch(ui.container, reader());
      expect(button()!.disabled).toBe(true);
      fireEvent.click(button()!);
      expect(ask).not.toHaveBeenCalled();
      await requests[index + 1].complete(body(content));
      check();
      if (index === 0) expect(button()!.disabled).toBe(false);
    }
    expect(requests).toHaveLength(3);
    expect(reader().textContent).toContain("after!");
    expect(button()).toBeNull();
    select();
    fireEvent.click(button()!);
    expect(ask).toHaveBeenCalledWith(
      expect.objectContaining({ text: kind === "file" ? "after!" : "+after!" }),
    );
  },
);

it.each(["file", "diff"] as const)(
  "blocks a %s quote until the latest manual or reconnect read completes",
  async (kind) => {
    const { ask, body, button, reader, Reader, requests, ui } = await openReader(kind);
    const stable = watch(ui.container, reader());
    ui.rerender(<Reader active="1" manual={1} />);
    expect(button()!.disabled).toBe(true);
    fireEvent.click(button()!);
    expect(ask).not.toHaveBeenCalled();
    ui.rerender(<Reader active="1" manual={2} />);
    expect(requests[1].signal.aborted).toBe(true);
    await requests[1].complete(body("stale!"));
    expect(reader().textContent).toContain("before");
    expect(button()!.disabled).toBe(true);
    await requests[2].complete(body("before"));
    expect(button()!.disabled).toBe(false);
    stable();

    ui.rerender(<Reader active="1" manual={2} compact />);
    ui.rerender(<Reader active="1" manual={2} compact connection={2} />);
    ui.rerender(<Reader active="1" manual={2} connection={2} />);
    expect(button()!.disabled).toBe(true);
    fireEvent.click(button()!);
    expect(ask).not.toHaveBeenCalled();
    await requests[3].complete(body("after!"));
    expect(button()).toBeNull();
  },
);

it.each(["file", "diff"] as const)(
  "keeps a failed %s revisit readable and retries validation before quoting",
  async (kind) => {
    const { ask, body, button, reader, Reader, requests, ui } = await openReader(kind);
    ui.rerender(<Reader active="2" />);
    ui.rerender(<Reader active="1" />);
    const retryCheck = watch(ui.container, reader());
    await requests[1].complete({ error: "Unavailable" }, 503);
    expect(reader().textContent).toContain("before");
    expect(button()!.disabled).toBe(true);
    const retry = () => screen.queryByRole("button", { name: "Retry" });
    expect(screen.getByRole("alert").textContent).toContain("Could not verify");
    fireEvent.click(retry()!);
    expect(retry()).toBeNull();
    expect(button()!.disabled).toBe(true);
    await requests[2].complete(body("before"));
    expect(button()!.disabled).toBe(false);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(ask).not.toHaveBeenCalled();
    retryCheck();
  },
);

it("restores a hidden Markdown reader but drops its cached body on denial or workspace changes", async () => {
  const requests = serve();
  const target = { path: "notes.md" };
  function Reader({
    show = true,
    revision = 0,
    cwd = session.cwd,
  }: {
    show?: boolean;
    revision?: number;
    cwd?: string;
  }) {
    const readings = useReadings(
      "project",
      [
        {
          kind: "group",
          id: 1,
          active: "2",
          tabs: [{ kind: "file", owner: session.id, id: "2", ref: target }],
        },
      ],
      [{ ...session, cwd }],
    );
    return show ? (
      <ReadingContext.Provider value={readings.get("2")}>
        <FileExplorer
          owner={session.id}
          hostId={session.hostId}
          cwd={cwd}
          target={target}
          previewOnly
          revision={revision}
          onOpen={vi.fn()}
          onNotify={vi.fn()}
        />
      </ReadingContext.Provider>
    ) : null;
  }
  const ui = render(<Reader />);
  const body = {
    kind: "text",
    path: "notes.md",
    content: "Cached article",
    size: 14,
    truncated: false,
  };
  await requests[0].complete(body);
  const scroll = () => ui.container.querySelector<HTMLElement>(".file-markdown")!;
  scroll().scrollTop = 211;
  ui.rerender(<Reader show={false} />);
  ui.rerender(<Reader />);
  expect(requests).toHaveLength(1);
  expect(scroll().scrollTop).toBe(211);
  ui.rerender(<Reader revision={1} />);
  expect(scroll().textContent).toContain("Cached article");
  await requests[1].complete({ error: "Access denied" }, 403);
  expect(scroll()).toBeNull();
  ui.rerender(<Reader show={false} />);
  ui.rerender(<Reader revision={1} />);
  expect(scroll()).toBeNull();
  await requests[2].complete(body);
  expect(scroll()).toBeTruthy();
  ui.rerender(<Reader cwd="/another" revision={1} />);
  expect(scroll()).toBeNull();
  expect(requests).toHaveLength(4);
});

it("does not restart an in-flight preview for every session receiving the same folder scan", () => {
  const requests = serve();
  const group = Array.from({ length: 24 }, (_, i) => ({ ...session, id: String(i), git: null }));
  function Reader({ scanned }: { scanned: number }) {
    const siblings = group.map((w, index) => (index < scanned ? { ...w, git: session.git } : w));
    const revision = useTreeRevision(siblings[0], 1, 0, siblings);
    return (
      <FileExplorer
        owner="0"
        hostId={session.hostId}
        previewOnly
        target={{ path: "file.ts" }}
        revision={revision}
        onNotify={vi.fn()}
        onOpen={vi.fn()}
      />
    );
  }
  const ui = render(<Reader scanned={1} />);
  for (let n = 2; n <= group.length; n++) ui.rerender(<Reader scanned={n} />);
  expect(requests).toHaveLength(1);
  ui.rerender(<Reader scanned={0} />);
  expect(requests).toHaveLength(2);
});

it("revalidates only on same-device, same-folder activity or an explicit refresh", () => {
  const sibling: Workspace = { ...session, id: "b" };
  const remote: Workspace = { ...session, id: "c", hostId: "remote" };
  const other: Workspace = { ...session, id: "d", cwd: "/other" };
  const busy = (w: Workspace) => ({
    ...w,
    agents: w.agents.map((agent) => ({ ...agent, busy: true })),
  });
  const { result, rerender } = renderHook(
    ({ workspaces, manual }) => useTreeRevision(session, 1, manual, workspaces),
    {
      initialProps: { workspaces: [session, sibling, remote, other], manual: 0 },
    },
  );
  const original = result.current;
  rerender({ workspaces: [busy(other), busy(remote), sibling, session], manual: 0 });
  expect(result.current).toBe(original);
  rerender({ workspaces: [session, busy(sibling)], manual: 0 });
  const running = result.current;
  expect(running).not.toBe(original);
  rerender({ workspaces: [session, sibling], manual: 0 });
  const settled = result.current;
  expect(settled).not.toBe(running);
  rerender({ workspaces: [session, sibling], manual: 1 });
  expect(result.current).not.toBe(settled);
});
const init = {
  type: "init",
  workspaces: [session, archived],
  projects: [
    { id: "p", name: "P\tQ\nR", root: "/repo", leadWorkspaceId: "a", createdAt: 1, objectives: [] },
  ],
  hosts: [{ id: "local", type: "local", label: "Station", connected: true }],
  config: { presets: [], models: [], commands: [], hosts: {} },
};
function setup() {
  FakeSocket.instances = [];
  vi.stubGlobal("WebSocket", FakeSocket);
  history.replaceState(null, "", "#/workspace/a");
}
function current() {
  return FakeSocket.instances.at(-1)!;
}

it("refreshes visible portable history when its library reconnects independently of the executor", () => {
  setup();
  const { result } = renderHook(() => {
    const server = useServer();
    const { nav } = useNavigation("a");
    const {
      controllers: { session },
    } = useWorkspaceControllers(server, nav, true, false);
    const { ensureLatest, activeWs } = session;
    useEffect(() => {
      if (activeWs) ensureLatest(activeWs);
    }, [activeWs, ensureLatest]);
    return session;
  });
  const hosts = (desktop: boolean, phone: boolean) => [
    { id: "desktop", label: "Desktop", type: "remote", connected: desktop },
    { id: "phone", label: "Phone", type: "remote", connected: phone },
  ];
  const loadCount = () =>
    current()
      .frames()
      .filter((frame) => frame.type === "load_messages").length;
  act(() => {
    current().open();
    current().receive({
      ...init,
      hosts: hosts(true, true),
      workspaces: [{ ...session, hostId: "phone", libraryHostId: "desktop", portable: true }],
    });
    current().receive({
      type: "workspace_messages",
      workspaceId: session.id,
      messages: [],
      hasMore: false,
    });
  });
  expect(loadCount()).toBe(1);
  act(() => current().receive({ type: "hosts_update", hosts: hosts(true, false) }));
  expect(result.current.portableOffline).toBe(false);
  act(() => current().receive({ type: "hosts_update", hosts: hosts(true, true) }));
  expect(loadCount()).toBe(1);
  act(() => current().receive({ type: "hosts_update", hosts: hosts(false, true) }));
  expect(result.current.portableOffline).toBe(true);
  act(() => current().receive({ type: "hosts_update", hosts: hosts(true, true) }));
  expect(loadCount()).toBe(2);
});

it("keeps the real session rows and archive toggle mounted across a socket reconnect and workspace edits", () => {
  setup();
  function Panel() {
    const { workspaces, projects, hosts } = useServer();
    return (
      <aside>
        <Sessions
          group={catalog(workspaces, projects)[0]}
          hosts={hosts}
          selected="a"
          open={vi.fn()}
          startDrag={vi.fn()}
        />
      </aside>
    );
  }
  const ui = render(<Panel />);
  act(() => {
    current().open();
    current().receive(init);
  });
  const toggle = screen.getByRole("button", { name: /Archived/ });
  fireEvent.click(toggle);
  const item = screen.getByText("History").closest("button")!;
  const selected = ui.container.querySelector("[aria-current]")!;
  const list = ui.container.querySelector("aside")!;
  list.scrollTop = 131;
  const check = watch(ui.container, toggle, item, selected);
  act(() => current().drop());
  expect(item.isConnected).toBe(true);
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(FakeSocket.instances).toHaveLength(2);
  act(() => {
    current().open();
    current().receive(init);
  });
  act(() =>
    current().receive({ type: "workspace_updated", workspace: { ...session, name: "Updated" } }),
  );
  expect(screen.getByText("Updated").closest("button")).toBe(selected);
  expect(screen.getByText("History").closest("button")).toBe(item);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(list.scrollTop).toBe(131);
  check();
});

it("preserves structured names, membership, history, draft and identity when metadata is unchanged", async () => {
  setup();
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const { result } = renderHook(() => {
    const server = useServer();
    const { nav } = useNavigation("a");
    const {
      controllers: { session, inspector },
      drafts,
    } = useWorkspaceControllers(server, nav, true, false);
    const { markVisibleConversation } = session;
    useEffect(() => markVisibleConversation(), [markVisibleConversation]);
    const revision = useTreeRevision(session.activeWs, server.connectionGeneration, 0);
    return { server, session, inspector, drafts, revision };
  });
  await act(async () => {
    current().open();
    current().receive(init);
    current().receive({
      type: "workspace_messages",
      workspaceId: "a",
      messages: [{ id: "1", kind: "user", content: "Hello", status: "done", timestamp: 1 }],
      hasMore: false,
    });
    await Promise.resolve();
  });
  const before = result.current;
  const markers = () =>
    current()
      .frames()
      .filter((f) => f.type === "mark_seen");
  expect(markers()).toHaveLength(1);
  before.drafts.inputMapRef.current.set("a", "draft");
  expect(before.session.sessionLinks.nameOf("a")).toBe(session.name);
  expect(before.session.sessionLinks.nameOf("p")).toBe(init.projects[0].name);
  expect(before.inspector.boardSessions.get("a")?.name).toBe(session.name);
  act(() => {
    current().receive({ type: "workspace_updated", workspace: session });
    current().receive({
      type: "workspace_git_update",
      workspaceId: "a",
      git: session.git,
      pr: null,
    });
    current().receive(init);
  });
  expect(result.current.server.workspaces).toBe(before.server.workspaces);
  expect(result.current.server.projects).toBe(before.server.projects);
  expect(result.current.server.workspaces[0].messages[0].content).toBe("Hello");
  act(() =>
    current().receive({
      type: "agent_activity",
      workspaceId: "a",
      agentId: "x",
      activity: "Reading",
    }),
  );
  expect(result.current.drafts.workspaceIds).toBe(before.drafts.workspaceIds);
  expect(result.current.inspector.boardSessions).toBe(before.inspector.boardSessions);
  expect(result.current.session.sessionLinks).toBe(before.session.sessionLinks);
  expect(result.current.session.settledAgents).toBe(before.session.settledAgents);
  expect(result.current.revision).toBe(before.revision);
  expect(markers()).toHaveLength(1);
  act(() => current().receive({ type: "agent_busy", workspaceId: "a", agentId: "x" }));
  const running = result.current.revision;
  expect(result.current.inspector.boardSessions.get("a")?.state).toBe("working");
  act(() => current().receive({ type: "agent_idle", workspaceId: "a", agentId: "x" }));
  expect(result.current.revision).not.toBe(running);
  expect(markers()).toHaveLength(3);
  expect(result.current.drafts.inputMapRef.current.get("a")).toBe("draft");
  act(() =>
    current().receive({
      type: "agent_updated",
      workspaceId: "a",
      agent: { ...session.agents[0], color: "#def" },
    }),
  );
  expect(result.current.session.settledAgents).not.toBe(before.session.settledAgents);
  expect(result.current.session.settledAgents[0].color).toBe("#def");
});
