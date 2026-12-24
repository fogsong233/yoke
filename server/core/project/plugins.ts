import { z } from "zod";
import type { Message } from "../workspace/workspace";
import {
  patchWidget,
  pluginActionResult,
  pluginApproval,
  pluginClientRequest,
  pluginCommandResult,
  pluginCommandText,
  pluginControlResult,
  pluginFetchResult,
  pluginNeedsConfirmation,
  pluginRuntime,
  pluginState,
  pluginSummary,
  pluginTools,
  pluginViewResult,
  roleInquiry,
  webAppActionResult,
  webAppBundle,
  widget,
  widgetPatch,
  walkUi,
  workspaceView,
  type PluginNodeRequest,
  type PluginEvent,
  type PluginScope,
  type PluginTool,
  type PluginSummary,
  type Widget,
  type WorkspaceView,
} from "agent-team-wire/protocol/plugin";
import type { Host } from "agent-team-wire/protocol/host";
import type { Project } from "./project";
import type { Workspace } from "../workspace/workspace";

type Sql = (sql: string, ...params: string[]) => Iterable<{ body?: string }>;
export class PluginStore {
  constructor(private readonly exec: Sql) {
    exec(
      "CREATE TABLE IF NOT EXISTS project_plugin_data (scope TEXT, id TEXT, body TEXT NOT NULL, PRIMARY KEY (scope,id))",
    );
  }

  get<T>(scope: string, id: string, schema: z.ZodType<T>) {
    const row = [
      ...this.exec("SELECT body FROM project_plugin_data WHERE scope=? AND id=?", scope, id),
    ][0];
    return row?.body === undefined ? undefined : schema.parse(JSON.parse(row.body));
  }

  list<T>(scope: string, schema: z.ZodType<T>) {
    return [...this.exec("SELECT body FROM project_plugin_data WHERE scope=?", scope)].map(
      ({ body }) => schema.parse(JSON.parse(body!)),
    );
  }

  set(scope: string, id: string, body: unknown) {
    this.exec(
      "INSERT INTO project_plugin_data VALUES (?,?,?) ON CONFLICT(scope,id) DO UPDATE SET body=excluded.body",
      scope,
      id,
      JSON.stringify(body),
    );
  }

  delete(scope: string, id?: string) {
    if (id === undefined) this.exec("DELETE FROM project_plugin_data WHERE scope=?", scope);
    else this.exec("DELETE FROM project_plugin_data WHERE scope=? AND id=?", scope, id);
  }
}

interface Center {
  host(id: string): Host | undefined;
  project(id: string): Project | undefined;
  workspace(id: string): Workspace | undefined;
  load(w: Workspace): boolean;
  lookup?(w: Workspace, id: string): Message | undefined;
  patchCold?(w: Workspace, id: string, widget: Widget): void;
  save(w: Workspace): void;
  changed(w: Workspace): void;
  rolesChanged?(projectId: string): void;
  emit(body: { type: string; workspaceId?: string; [key: string]: unknown }): void;
}

type HumanRequest = z.infer<typeof pluginClientRequest>;
type Node = Host & Required<Pick<Host, "pluginRequest">>;
const viewRecord = z.object({ binding: workspaceView, widget });
const commandReceipt = z.object({ content: z.string() });
const actionReceipt = z.object({ request: pluginClientRequest, patch: widgetPatch });

export class ProjectPlugins {
  private pending = new Map<string, Promise<unknown>>();
  private liveHosts = new WeakSet<Host>();
  constructor(
    private readonly store: () => PluginStore,
    private readonly center: Center,
  ) {}

  private queue<T>(id: string, run: () => Promise<T>) {
    const task = (this.pending.get(id) ?? Promise.resolve()).then(run);
    const settled = task.catch(() => {});
    this.pending.set(id, settled);
    void settled.then(() => {
      if (this.pending.get(id) === settled) this.pending.delete(id);
    });
    return task;
  }

  private of(workspace: Workspace) {
    const id = workspace.projectLink?.projectId;
    const p = id && !workspace.task ? this.center.project(id) : undefined;
    return p?.root ? p : undefined;
  }

  private node(p: Project) {
    const host = this.center.host(p.hostId ?? "local");
    return host?.connected && host.getInfo().plugins === 1 && host.pluginRequest
      ? (host as Node)
      : undefined;
  }

  scope(p: Project): PluginScope {
    return { projectId: p.id, root: p.root };
  }

  supported(p: Project) {
    const host = this.center.host(p.hostId ?? "local");
    return !!host?.pluginRequest;
  }

  canInquire(project: Project, workspace: Workspace) {
    if (
      !project.root ||
      workspace.task ||
      workspace.projectLink?.isolated ||
      workspace.projectLink?.unreported
    )
      return false;
    const caller = this.inquiryCaller(project, workspace);
    const summary = this.store().get("project", project.id, pluginSummary);
    return summary?.plugin?.roleCallers?.includes(caller) === true;
  }

  private inquiryCaller(project: Project, workspace: Workspace) {
    return project.leadWorkspaceId === workspace.id && workspace.projectLink?.role === "lead"
      ? "lead"
      : workspace.id;
  }

  attach(host: Host) {
    host.onPluginEvent = (scope, event) => this.event(host, scope, event);
  }

  resume(host: Host, projects: () => Project[]) {
    if (!host.connected || host.getInfo().plugins !== 1) {
      this.liveHosts.delete(host);
      return;
    }
    if (this.liveHosts.has(host)) return;
    this.liveHosts.add(host);
    for (const project of projects()) {
      if (
        project.root &&
        !project.archivedAt &&
        (project.hostId ?? "local") === host.id &&
        this.store().get("project", project.id, pluginSummary)?.plugin?.triggers?.length
      ) {
        const current = this.center.project(project.id);
        if (current) void this.queue(current.id, () => this.inspect(current)).catch(() => {});
      }
    }
  }

  private call(p: Project, request: PluginNodeRequest) {
    const node = this.node(p);
    if (!node) throw Error("Project plugin device is unavailable");
    return node.pluginRequest(this.scope(p), request);
  }

  private update(p: Project, value: z.infer<typeof pluginRuntime>) {
    if (this.center.project(p.id) !== p) throw Error("Project is no longer available");
    const { summary, approval } = value;
    const store = this.store();
    const before = store.get("project", p.id, pluginSummary);
    store.set("project", p.id, summary);
    const scope = "approvals:" + p.id;
    if (approval) store.set(scope, approval.id, approval);
    for (const card of store.list(scope, pluginApproval)) {
      if (card.state === "pending" && card.id !== approval?.id)
        store.set(scope, card.id, { ...card, state: "superseded", decidedAt: Date.now() });
    }
    if (
      JSON.stringify(before?.plugin?.roleCallers ?? []) !==
      JSON.stringify(summary.plugin?.roleCallers ?? [])
    )
      this.center.rolesChanged?.(p.id);
    return summary;
  }

  private async inspect(p: Project, probe?: true) {
    const store = this.store();
    const saved = store.get("project", p.id, pluginSummary);
    if (!this.node(p)) return saved;
    const result = await this.call(p, { op: "inspect", probe });
    return this.update(p, pluginRuntime.parse(result));
  }

  private assertWorkspace(w: Workspace, p: Project) {
    if (this.center.workspace(w.id) !== w || this.of(w) !== p || w.isArchived || p.archivedAt) {
      throw Error("Workspace or project is no longer active");
    }
  }

  async control(
    p: Project,
    lead: Workspace,
    name: PluginTool,
    args: Record<string, unknown>,
    allowed: () => void,
    createViewWorkspace: (title: string, view: WorkspaceView) => Workspace,
  ) {
    return this.queue(p.id, async () => {
      const live = () => {
        allowed();
        this.assertWorkspace(lead, p);
        if (p.leadWorkspaceId !== lead.id || lead.projectLink?.role !== "lead") {
          throw Error("Only the Project Lead can manage plugins");
        }
      };
      live();
      if (name === "plugin_bind_workspace") {
        const { workspaceId, title, view } = z
          .strictObject(pluginTools.plugin_bind_workspace.shape)
          .parse(args);
        if (Boolean(workspaceId) === Boolean(title))
          throw Error("Provide either workspaceId to bind a view or title to create a workspace");
        if (!workspaceId && !view) throw Error("A new workspace requires a standalone view");
        const w = workspaceId ? this.center.workspace(workspaceId) : undefined;
        if (workspaceId && !w) throw Error("Select a workspace in this project");
        if (w) this.assertWorkspace(w, p);
        const summary = view ? await this.inspect(p) : undefined;
        live();
        const approved = summary?.plugin?.views.find((v) => v.id === view?.viewId);
        if (view && !approved) throw Error("Select a view in the approved plugin snapshot");
        const binding = view && {
          viewId: view.viewId,
          mode: view.mode ?? approved?.mode ?? (w ? "fullscreen" : "standalone"),
        };
        if (!w) {
          if (!binding || binding.mode !== "standalone")
            throw Error("A new workspace requires a standalone view");
          const created = createViewWorkspace(title!, binding);
          return JSON.stringify({ workspaceId: created.id, view: binding });
        }
        this.assertWorkspace(w, p);
        if (w.projectLink?.role === "lead" && binding && binding.mode !== "launcher")
          throw Error("The Project Lead can only use launcher views");
        if (binding?.mode === "standalone" && w.agents.size > 0)
          throw Error("A standalone view requires a workspace with no agents");
        this.bind(w, binding);
        return JSON.stringify({ workspaceId: w.id, view: binding });
      }
      const data = pluginControlResult.parse(await this.call(p, { op: "control", name, args }));
      live();
      if (data.runtime) {
        this.update(p, data.runtime);
        if (name === "plugin_apply" || name === "plugin_rollback") this.notify(p);
      }
      if (name === "plugin_preview" && args.post === true && data.preview) {
        const { hash, output } = data.preview;
        const id = "plugin-preview:" + crypto.randomUUID();
        this.message(
          lead,
          id,
          "PREVIEW\n\n" + (output.text ?? ""),
          output.ui && {
            id,
            ui: output.ui,
            hash,
            revision: 0,
            preview: true,
          },
        );
      }
      return JSON.stringify({ result: data.result, ...data.runtime, preview: data.preview });
    });
  }

  private bind(w: Workspace, view: WorkspaceView | null) {
    const store = this.store();
    if (view) store.set("binding", w.id, view);
    else store.delete("binding", w.id);
    store.delete("view", w.id);
    w.view = view ?? undefined;
    this.center.save(w);
    this.center.changed(w);
    this.center.emit({ type: "plugin_changed", workspaceId: w.id });
  }

  private notify(p: Project) {
    this.center.emit({ type: "plugin_changed", projectId: p.id });
  }

  async inquire(
    project: Project,
    workspace: Workspace,
    args: Record<string, unknown>,
    allowed: () => void,
  ) {
    return this.queue(project.id, async () => {
      allowed();
      this.assertWorkspace(workspace, project);
      const link = workspace.projectLink;
      if (!link || !this.canInquire(project, workspace)) throw Error("Role inquiry unavailable");
      const caller = this.inquiryCaller(project, workspace);
      const result = await this.call(project, {
        op: "inquire",
        caller,
        inquiry: roleInquiry.parse(args),
      });
      allowed();
      this.assertWorkspace(workspace, project);
      if (workspace.projectLink !== link || !this.canInquire(project, workspace))
        throw Error("Role inquiry permissions changed");
      return JSON.stringify(result);
    });
  }

  private event(host: Host, scope: PluginScope, event: PluginEvent) {
    return this.queue(scope.projectId, async () => {
      const project = this.center.project(scope.projectId);
      const current = () =>
        project &&
        !project.archivedAt &&
        project.root === scope.root &&
        this.center.project(project.id) === project &&
        this.node(project) === host;
      if (!project || !current()) return false;
      const store = this.store();
      const summary = store.get("project", project.id, pluginSummary);
      const trigger = summary?.plugin?.triggerStates?.find(({ id }) => id === event.triggerId);
      if (
        summary?.hash !== event.hash ||
        !trigger?.enabled ||
        JSON.stringify(trigger.target) !== JSON.stringify(event.target)
      )
        return false;
      const { target } = event;
      const id = target.kind === "lead" ? project.leadWorkspaceId : target.workspace_id;
      const w = id ? this.center.workspace(id) : undefined;
      if (!w || this.of(w) !== project || w.isArchived) return false;
      if (event.op === "permit") {
        return (
          target.kind !== "widget" ||
          !!summary.plugin?.views.some((view) => view.id === w.view?.viewId)
        );
      }

      if (target.kind !== "widget") {
        const messageId = "plugin-trigger:" + event.eventId;
        const payload =
          event.result.payload === undefined ? "" : "\n\n" + JSON.stringify(event.result.payload);
        if (!this.center.lookup?.(w, messageId))
          this.message(w, messageId, event.result.summary + payload);
        this.notify(project);
        return true;
      }

      const render = await this.state(w, project);
      if (!current() || this.of(w) !== project || w.isArchived || !w.view) return false;
      const widget = render.view;
      if (!widget || widget.hash !== event.hash) return false;
      if (widget.lastEventId === event.eventId) return true;
      let output = widget.ui;
      if (output.kind === "ui") {
        let accepted = false;
        walkUi(output.tree, (node) => {
          if (node.type === "log_stream" && node.id === target.node_id) accepted = true;
        });
        if (!accepted || !target.node_id) return false;
        output = patchWidget(output, [
          { op: "append_logs", nodeId: target.node_id, lines: [event.result.summary] },
        ]);
      } else {
        output = { ...output, data: { ...event.result, triggerId: event.triggerId } };
      }
      const next = {
        ...widget,
        ui: output,
        revision: widget.revision + 1,
        lastEventId: event.eventId,
      };
      const patch = widgetPatch.parse({
        type: "widget_patch",
        workspaceId: w.id,
        actionId: event.eventId,
        widget: next,
      });
      store.set("view", w.id, { binding: w.view, widget: next });
      this.center.emit(patch);
      this.notify(project);
      return true;
    });
  }

  async receive(
    input: unknown,
    authorized: () => boolean,
    reply: (body: unknown) => void,
    canConfirm = authorized,
  ) {
    if (!authorized()) throw Error("Plugin requests require an authenticated human client");
    const request = pluginClientRequest.parse(input);
    const needsConfirmation = pluginNeedsConfirmation(request);
    if (needsConfirmation && !canConfirm())
      throw Error(
        "Sign in to manage plugin triggers, approve changes or confirm sensitive actions",
      );
    const w = this.center.workspace(request.workspaceId);
    const project = w && this.of(w);
    if (!w || !project) {
      if (request.type === "plugin_state") return;
      throw Error("Workspace has no project plugin");
    }
    if (request.type === "plugin_fetch") {
      const live = () => {
        if (!authorized()) throw Error("Plugin requests require an authenticated human client");
        this.assertWorkspace(w, project);
      };
      try {
        live();
        const page = this.store().get("view", w.id, viewRecord);
        const ui = page?.widget.ui;
        if (
          ui?.kind !== "web_app" ||
          w.view?.viewId !== ui.viewId ||
          page?.widget.id !== request.widgetId ||
          page.widget.hash !== request.hash
        ) {
          throw Error("Web app view is out of date");
        }
        const response = pluginFetchResult.parse(
          await this.call(project, {
            op: "web_app_fetch",
            viewId: ui.viewId,
            hash: request.hash,
            url: request.url,
            method: request.method,
            headers: request.headers,
            body: request.body,
          }),
        );
        live();
        if (w.view?.viewId === ui.viewId) {
          reply({
            type: "plugin_fetch_reply",
            workspaceId: w.id,
            requestId: request.requestId,
            response,
          });
        }
      } catch (error) {
        if (!authorized()) return;
        reply({
          type: "plugin_fetch_error",
          workspaceId: w.id,
          requestId: request.requestId,
          message: error instanceof Error ? error.message.slice(0, 500) : "Network request failed",
        });
      }
      return;
    }
    await this.queue(project.id, async () => {
      const live = () => {
        if (!authorized() || (needsConfirmation && !canConfirm()))
          throw Error("Plugin requests require an authenticated human client");
        this.assertWorkspace(w, project);
      };
      if (request.type !== "plugin_state") live();
      switch (request.type) {
        case "plugin_state":
          return reply(await this.state(w, project, request.probe));
        case "plugin_command":
          w.assertConversation();
          return this.command(w, project, request);
        case "plugin_trigger": {
          const result = await this.call(project, { op: "trigger", request });
          live();
          this.update(project, pluginRuntime.parse(result));
          reply(await this.state(w, project, undefined, false));
          if (request.operation !== "test") this.notify(project);
          return;
        }
        case "plugin_decide": {
          const card = this.store().get("approvals:" + project.id, request.id, pluginApproval);
          if (!card || card.hash !== request.hash || card.state !== "pending")
            throw Error("Plugin approval is no longer current");
          const result = await this.call(project, { op: "decide", request });
          this.update(project, pluginRuntime.parse(result));
          this.notify(project);
          return;
        }
        case "plugin_web_app": {
          const page = this.store().get("view", w.id, viewRecord);
          const ui = page?.widget.ui;
          if (
            ui?.kind !== "web_app" ||
            w.view?.viewId !== ui.viewId ||
            page?.widget.id !== request.widgetId ||
            page.widget.hash !== request.hash
          ) {
            throw Error("Web app view is out of date");
          }
          const bundle = webAppBundle.parse(
            await this.call(project, { op: "web_app", viewId: ui.viewId, hash: request.hash }),
          );
          live();
          if (w.view?.viewId === ui.viewId) reply({ ...request, bundle });
          return;
        }
        case "widget_action":
          try {
            const patch = await this.action(w, project, request);
            if (patch.widget.ui.kind === "web_app") {
              live();
              reply({
                type: "widget_action_reply",
                workspaceId: w.id,
                actionId: request.actionId,
                value: patch.widget.ui.data ?? null,
              });
            }
            return;
          } catch (error) {
            live();
            reply({
              type: "widget_action_error",
              workspaceId: w.id,
              actionId: request.actionId,
              message:
                error instanceof Error ? error.message.slice(0, 500) : "Widget action failed",
            });
            throw error;
          }
      }
    });
  }

  private async state(w: Workspace, project: Project, probe?: true, renderView = true) {
    const store = this.store();
    let summary = store.get("project", project.id, pluginSummary) ?? {};
    let view = store.get("view", w.id, viewRecord);
    const binding = w.view;
    let index: PluginSummary | undefined;
    try {
      if (!w.isArchived && !project.archivedAt) index = await this.inspect(project, probe);
      if (index) summary = index;
    } catch {
      // Cached cards remain available while the execution device is unreachable.
    }
    if (!binding || binding.viewId !== view?.binding.viewId) view = undefined;
    if (
      view?.widget.ui.kind === "web_app" &&
      (view.widget.hash !== summary.hash ||
        !summary.plugin?.views.some(({ id }) => id === binding?.viewId))
    ) {
      view = undefined;
    }
    if (
      renderView &&
      binding &&
      index?.hash &&
      index.plugin?.views.some((v) => v.id === binding.viewId) &&
      view?.widget.hash !== index.hash
    ) {
      try {
        const rendered = pluginViewResult.parse(
          await this.call(project, { op: "render", view: binding, workspaceId: w.id }),
        );
        if (
          this.center.workspace(w.id) === w &&
          this.of(w) === project &&
          w.view === binding &&
          rendered.widget.hash === index.hash
        ) {
          view = { binding, widget: rendered.widget };
          store.set("view", w.id, view);
        }
      } catch {
        // The last successfully rendered page can still be read.
      }
    }
    const approvals = store
      .list("approvals:" + project.id, pluginApproval)
      .sort((a, b) => b.createdAt - a.createdAt);
    return pluginState.parse({
      type: "plugin_state",
      workspaceId: w.id,
      summary,
      approvals,
      view: view?.widget,
    });
  }

  private message(w: Workspace, id: string, content: string, widget?: Widget) {
    if (!this.center.load(w)) throw Error("Workspace history unavailable");
    w.addPluginMessage(id, content, widget);
    this.center.save(w);
  }

  async slash(
    w: Workspace,
    content: string,
    requestId: string = crypto.randomUUID(),
    allowed: () => boolean = () => true,
  ) {
    if (w.view?.mode === "standalone") return false;
    const name = pluginCommandText.exec(content.trim())?.[1];
    const project = name && this.of(w);
    if (!project || !allowed()) return false;
    const store = this.store();
    const prior = store.get("commands:" + w.id, "plugin:" + requestId, commandReceipt);
    const summary = store.get("project", project.id, pluginSummary);
    if (!prior && !summary?.plugin?.commands.some((command) => command.id === name)) return false;
    await this.receive(
      { type: "plugin_command", workspaceId: w.id, content, requestId },
      allowed,
      () => {},
    );
    return true;
  }

  private async command(
    w: Workspace,
    p: Project,
    request: Extract<HumanRequest, { type: "plugin_command" }>,
  ) {
    const id = "plugin:" + request.requestId;
    const bucket = "commands:" + w.id;
    const receipt = this.store().get(bucket, id, commandReceipt);
    if (receipt) {
      if (receipt.content !== request.content) throw Error("Plugin command ID is already in use");
      return;
    }
    const result = await this.call(p, { op: "command", ...request });
    if (!result) throw Error("Unknown project plugin command");
    const answer = pluginCommandResult.parse(result);
    this.assertWorkspace(w, p);
    const { text, ui, silentToAgent, hash } = answer;
    const lines: string[] = [];
    if (!text && ui)
      walkUi(ui.tree, (node) => {
        if ("title" in node && node.title) lines.push(node.title);
        if (node.type === "markdown" || node.type === "diff") lines.push(node.text);
        if (node.type === "kv")
          lines.push(...node.items.map(({ label, value }) => label + ": " + String(value ?? "—")));
        if (node.type === "table")
          lines.push(
            node.columns.join(" | "),
            ...node.rows.slice(0, 20).map((row) => row.join(" | ")),
          );
        if (node.type === "log_stream") lines.push(...node.lines.slice(-20));
      });
    const content = text ?? (lines.join("\n").slice(0, 6000) || request.content);
    this.message(w, id, content, ui ? { id, revision: 0, hash, ui } : undefined);
    this.store().set(bucket, id, { content: request.content });
    if (!silentToAgent)
      void w.sendMessage("Plugin reply to " + request.content + "\n\n" + content).catch(() => {});
  }

  private async action(
    w: Workspace,
    p: Project,
    request: Extract<HumanRequest, { type: "widget_action" }>,
  ) {
    const store = this.store();
    const bucket = "actions:" + w.id;
    const saved = store.get(bucket, request.actionId, actionReceipt);
    if (saved) {
      if (JSON.stringify(saved.request) !== JSON.stringify(request))
        throw Error("Widget action ID is already in use");
      this.center.emit(saved.patch);
      return saved.patch;
    }
    const isCard = request.widgetId.startsWith("plugin:");
    if (isCard && !this.center.lookup && !this.center.load(w))
      throw Error("Workspace history unavailable");
    const hot = isCard ? w.messages.find((m) => m.id === request.widgetId) : undefined;
    const message = hot ?? (isCard ? this.center.lookup?.(w, request.widgetId) : undefined);
    const page = store.get("view", w.id, viewRecord);
    const current =
      message?.widget ?? (page?.widget.id === request.widgetId ? page.widget : undefined);
    if (current?.lastActionId === request.actionId) {
      const patch = widgetPatch.parse({
        type: "widget_patch",
        workspaceId: w.id,
        messageId: message?.id,
        actionId: request.actionId,
        widget: current,
      });
      this.center.emit(patch);
      return patch;
    }
    const revisionOk =
      current?.ui.kind === "web_app"
        ? request.revision <= current.revision
        : current?.revision === request.revision;
    if (!current || !revisionOk || current.preview) throw Error("Widget is out of date");
    const result = await this.call(p, { op: "action", request, widget: current });
    this.assertWorkspace(w, p);
    const next = {
      ...current,
      revision: current.revision + 1,
      lastActionId: request.actionId,
      ui:
        current.ui.kind === "web_app"
          ? { ...current.ui, data: webAppActionResult.parse(result).data }
          : patchWidget(current.ui, pluginActionResult.parse(result).operations),
    };
    const patch = widgetPatch.parse({
      type: "widget_patch",
      workspaceId: w.id,
      messageId: message?.id,
      actionId: request.actionId,
      widget: next,
    });
    if (message) {
      if (hot) {
        hot.widget = next;
        w.touch([hot.id]);
        this.center.save(w);
      } else this.center.patchCold?.(w, message.id, next);
    } else if (page) store.set("view", w.id, { binding: page.binding, widget: next });
    store.set(bucket, request.actionId, { request, patch });
    this.center.emit(patch);
    return patch;
  }

  restore(w: Workspace) {
    const saved = this.store().get("binding", w.id, workspaceView) ?? w.view;
    w.view =
      this.of(w) && (w.projectLink?.role !== "lead" || saved?.mode === "launcher")
        ? saved
        : undefined;
  }

  forgetWorkspace(id: string) {
    const store = this.store();
    store.delete("binding", id);
    store.delete("view", id);
    store.delete("commands:" + id);
    store.delete("actions:" + id);
  }

  forgetProject(id: string) {
    const store = this.store();
    store.delete("project", id);
    store.delete("approvals:" + id);
  }
}
