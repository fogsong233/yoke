import { statePath, storageLayout } from "../platform/state-storage";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import type { McpServerSpec } from "avionics";
import { z } from "zod";
import {
  isPluginTool,
  patchWidget,
  pluginActionResult,
  pluginCommandText,
  pluginControlResult,
  pluginManifest,
  pluginNodeRequest,
  pluginOutput,
  pluginTools,
  pluginUi,
  webAppActionResult,
  webAppAssetLimit,
  webAppAssetTypes,
  webAppPackageLimit,
  webAppView,
  uiComponentTypes,
  walkUi,
  type PluginApproval,
  type PluginControlResult,
  type PluginEvent,
  type PluginNodeRequest,
  type PluginScope,
  type PluginSummary,
  type UiNode,
  type Widget,
  type WorkspaceView,
} from "yoke-wire/protocol/plugin";
import {
  canonical,
  checkWidget,
  compareSnapshots,
  containsSecrets,
  digest,
  hash,
  loadSnapshot,
  readWidget,
  referenceNames,
  stagePath,
  type Draft,
  type Package,
  type Snapshot,
  writeAtomic,
} from "./snapshot";
import {
  materialize,
  proxySecrets,
  resolvePluginProxyConfig,
  runScript,
  serverSpec,
  testProbe,
  type PluginProxyConfig,
} from "./runner";
import { webAppFetch } from "./fetch";
import { webAssets } from "./web-app";
import { TriggerEngine } from "./triggers";
import { runReadonly } from "./readonly";

type Pending = { card: PluginApproval; candidate: Snapshot };
type Stored = {
  active?: Snapshot;
  previous?: Snapshot;
  draft: Draft;
  pending?: Pending;
  decision?: PluginApproval;
};
type Probe = NonNullable<NonNullable<PluginSummary["plugin"]>["probes"]>[number];
const empty = () => ({ draft: {} });

function errorMessage(
  error: unknown,
  extraSecrets?: readonly (string | undefined)[],
  allowlist?: readonly string[],
) {
  const message =
    error instanceof z.ZodError
      ? error.issues.map((i) => i.path.join(".") + " " + i.message).join("\n")
      : error instanceof Error
        ? error.message
        : "Plugin operation failed";
  return containsSecrets(message, extraSecrets, allowlist)
    ? "Plugin content contains an environment secret"
    : message.slice(0, 3000);
}

export class ProjectPlugin {
  private stored: Stored;
  private error?: string;
  private health = new Map<string, Probe>();
  private probeWork?: Promise<void>;
  private timer?: ReturnType<typeof setInterval>;
  private closed = false;
  private order: Promise<unknown> = Promise.resolve();
  private activeFetches = 0;
  private readonly stateFile;
  private readonly triggers: TriggerEngine;

  constructor(
    readonly scope: PluginScope,
    private readonly dir: string,
    publish: (event: PluginEvent) => Promise<boolean>,
    private readonly proxy?: () => PluginProxyConfig | undefined,
    private readonly envAllowlist?: () => readonly string[] | undefined,
  ) {
    this.stateFile = path.join(dir, "approved.json");
    this.triggers = new TriggerEngine(dir, publish, envAllowlist);
    try {
      const parsed = JSON.parse(fs.readFileSync(this.stateFile, "utf8")) as Stored;
      for (const snap of [parsed.active, parsed.previous, parsed.pending?.candidate]) {
        if (snap && snap.hash !== digest(snap.plugin)) throw Error("Plugin snapshot hash mismatch");
      }
      this.stored = parsed;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        throw Error("Cannot read the approved plugin state");
      this.stored = empty();
    }
    this.triggers.activate(this.stored.active);
    this.startProbes();
  }

  private commit(next: Stored) {
    writeAtomic(this.stateFile, JSON.stringify(next));
    const changed = this.stored.active?.hash !== next.active?.hash;
    this.stored = next;
    if (changed) {
      this.health.clear();
      this.triggers.activate(next.active);
      this.startProbes();
    }
  }

  private startProbes() {
    clearInterval(this.timer);
    this.timer = undefined;
    if (!this.stored.active?.plugin?.manifest.probes?.length) return;
    void this.probe(true);
    this.timer = setInterval(() => void this.probe(false), 5000);
    this.timer.unref();
  }

  close() {
    this.closed = true;
    clearInterval(this.timer);
    this.triggers.close();
  }

  private currentProxyConfig(): { proxy?: string; noProxy?: readonly string[] } {
    try {
      return resolvePluginProxyConfig(this.proxy?.());
    } catch {
      return {};
    }
  }

  private currentProxy(): PluginProxyConfig | undefined {
    const resolved = this.currentProxyConfig();
    if (!resolved.proxy) return false;
    return resolved.noProxy ? { url: resolved.proxy, noProxy: resolved.noProxy } : resolved.proxy;
  }

  private currentAllowlist() {
    return this.envAllowlist?.();
  }

  private probe(force: boolean) {
    if (this.probeWork) return this.probeWork;
    const snapshot = this.stored.active;
    const pkg = snapshot?.plugin;
    if (!snapshot || !pkg) return Promise.resolve();
    const work = (pkg.manifest.probes ?? []).filter(
      (p) =>
        force ||
        (this.health.get(p.id)?.checkedAt ?? 0) + (p.interval_sec ?? 30) * 1000 <= Date.now(),
    );
    const proxy = this.currentProxy();
    const allowlist = this.currentAllowlist();
    const running = Promise.all(
      work.map(async (p) => {
        const checkedAt = Date.now();
        const up = await testProbe(
          p,
          pkg,
          () => materialize(this.dir, snapshot),
          proxy,
          allowlist,
        ).catch(() => false);
        if (!this.closed && this.stored.active === snapshot) {
          const status = up ? "up" : "down";
          const latencyMs = Date.now() - checkedAt;
          this.health.set(p.id, {
            id: p.id,
            label: p.label,
            checkedAt,
            latencyMs,
            status,
          });
          try {
            this.triggers.observe(p.id, status, checkedAt, latencyMs);
          } catch (error) {
            this.error = errorMessage(error);
          }
        }
      }),
    )
      .then(() => {})
      .finally(() => {
        this.probeWork = undefined;
      });
    this.probeWork = running;
    return running;
  }

  private summary(): PluginSummary {
    const m = this.stored.active?.plugin?.manifest;
    const roles = pluginManifest.shape.roles.safeParse(m?.roles).data ?? {};
    const callers = new Set(
      Object.values(roles).flatMap(({ queries }) =>
        Object.values(queries ?? {}).flatMap((query) => query.from),
      ),
    );
    let triggerStates: ReturnType<TriggerEngine["summary"]> | undefined;
    try {
      triggerStates = this.triggers.summary();
    } catch (error) {
      this.error = errorMessage(error);
    }
    return {
      hash: this.stored.active?.hash,
      previousHash: this.stored.previous?.hash,
      error: this.error,
      plugin: m && {
        id: m.id,
        title: m.title,
        version: m.version,
        hideAgentCommands: m.hide_agent_commands ?? false,
        commands: (m.commands ?? []).map(({ id, description, silent_to_agent }) => ({
          id,
          description,
          silentToAgent: silent_to_agent !== false,
        })),
        views: (m.views ?? []).map(({ id, title, kind, mode }) => ({ id, title, kind, mode })),
        probes: (m.probes ?? []).map(
          (p) =>
            this.health.get(p.id) ?? {
              id: p.id,
              label: p.label,
              status: "unknown",
            },
        ),
        roles: Object.keys(roles),
        roleCallers: [...callers]
          .sort()
          .flatMap((id) => (Object.hasOwn(roles, id) ? [roles[id].workspace_id] : [])),
        triggerStates,
        triggers: (m.triggers ?? []).flatMap((trigger) =>
          typeof trigger.id === "string" ? [trigger.id] : [],
        ),
      },
    };
  }

  private runtime() {
    return { summary: this.summary(), approval: this.stored.pending?.card ?? this.stored.decision };
  }

  async handle(request: PluginNodeRequest): Promise<unknown> {
    if (request.op === "inspect") {
      if (request.probe) await this.probe(true);
      return this.runtime();
    }
    if (request.op === "web_app_fetch") {
      if (this.activeFetches >= 16) throw Error("Too many concurrent network requests");
      const snapshot = this.stored.active;
      const pkg = snapshot?.plugin;
      const view = pkg?.manifest.views?.find(({ id }) => id === request.viewId);
      if (!pkg || snapshot?.hash !== request.hash || view?.kind !== "web_app") {
        throw Error("Approved web app is out of date");
      }
      const resolvedProxy = this.currentProxyConfig();
      const extraSecrets = proxySecrets(resolvedProxy.proxy);
      const allowlist = this.currentAllowlist();
      this.activeFetches++;
      try {
        return await webAppFetch(
          view,
          {
            url: request.url,
            method: request.method,
            headers: request.headers,
            body: request.body,
          },
          {
            proxy: resolvedProxy.proxy
              ? { url: resolvedProxy.proxy, noProxy: resolvedProxy.noProxy }
              : false,
            envAllowlist: allowlist,
          },
        );
      } catch (error) {
        throw Error(errorMessage(error, extraSecrets, allowlist));
      } finally {
        this.activeFetches--;
      }
    }
    const work = this.order.then(async () => {
      try {
        switch (request.op) {
          case "control":
            return await this.control(request);
          case "decide":
            return this.decide(request.request);
          case "command":
            return await this.command(request);
          case "render":
            return this.render(request.view);
          case "action":
            return await this.action(request.request, request.widget);
          case "trigger":
            await this.triggers.control(
              request.request.hash,
              request.request.triggerId,
              request.request.operation,
            );
            return this.runtime();
          case "inquire":
            return await this.inquire(request);
          case "web_app": {
            const snapshot = this.stored.active;
            const pkg = snapshot?.plugin;
            const view = pkg?.manifest.views?.find(({ id }) => id === request.viewId);
            if (!pkg || snapshot?.hash !== request.hash || view?.kind !== "web_app")
              throw Error("Approved web app is out of date");
            return webAssets(pkg, view);
          }
        }
      } catch (error) {
        throw Error(
          errorMessage(
            error,
            proxySecrets(this.currentProxyConfig().proxy),
            this.currentAllowlist(),
          ),
        );
      }
    });
    this.order = work.catch(() => {});
    return work;
  }

  private async inquire({ caller, inquiry }: Extract<PluginNodeRequest, { op: "inquire" }>) {
    const pkg = this.stored.active?.plugin;
    const roles = pluginManifest.shape.roles.safeParse(pkg?.manifest.roles).data;
    if (!pkg || !roles || !Object.hasOwn(roles, inquiry.role))
      throw Error("Role inquiry unavailable");
    const sender = Object.entries(roles).find(([, role]) => role.workspace_id === caller)?.[0];
    const queries = roles[inquiry.role].queries;
    const query =
      queries && Object.hasOwn(queries, inquiry.query) ? queries[inquiry.query] : undefined;
    if (!sender || !query?.from.includes(sender)) throw Error("Role inquiry not allowed");
    return runReadonly(
      pkg,
      query.run,
      {
        type: "inquiry",
        from: sender,
        role: inquiry.role,
        query: inquiry.query,
        input: inquiry.input,
        config: pkg.manifest.config ?? {},
      },
      undefined,
      this.currentAllowlist(),
    );
  }

  private validate() {
    const allowlist = this.currentAllowlist();
    try {
      const candidate = loadSnapshot(this.scope, this.stored.draft, allowlist);
      const diff = compareSnapshots(this.stored.active, candidate, allowlist);
      this.error = undefined;
      return { candidate, diff };
    } catch (error) {
      this.error = errorMessage(error, undefined, allowlist);
      throw error;
    }
  }

  private activate(candidate: Snapshot, card?: PluginApproval) {
    this.commit({
      ...this.stored,
      active: candidate,
      previous: this.stored.active,
      pending: undefined,
      decision: card ?? this.supersede(),
    });
    this.error = undefined;
    return this.runtime();
  }

  private supersede() {
    const card = this.stored.pending?.card;
    return card
      ? { ...card, state: "superseded" as const, decidedAt: Date.now() }
      : this.stored.decision;
  }

  private decide(request: Extract<PluginNodeRequest, { op: "decide" }>["request"]) {
    const pending = this.stored.pending;
    if (!pending) {
      const result = this.stored.decision;
      if (
        result?.id === request.id &&
        result.hash === request.hash &&
        result.state === (request.decision === "approve" ? "approved" : "rejected")
      )
        return this.runtime();
    }
    if (
      !pending ||
      pending.card.id !== request.id ||
      pending.card.hash !== request.hash ||
      pending.card.base !== this.stored.active?.hash
    )
      throw Error("This plugin approval is no longer current");
    const card = { ...pending.card, decidedAt: Date.now() };
    if (request.decision === "approve")
      return this.activate(pending.candidate, { ...card, state: "approved" });
    this.commit({ ...this.stored, pending: undefined, decision: { ...card, state: "rejected" } });
    return this.runtime();
  }

  private async control(
    request: Extract<PluginNodeRequest, { op: "control" }>,
  ): Promise<PluginControlResult> {
    const { name, args } = request;
    if (!isPluginTool(name)) throw Error("Unknown plugin tool");
    switch (name) {
      case "plugin_schema":
        return {
          result: {
            manifest: z.toJSONSchema(pluginManifest, { io: "input", unrepresentable: "any" }),
            widget: z.toJSONSchema(pluginUi, { io: "input", unrepresentable: "any" }),
            components: uiComponentTypes,
            root: storageLayout(this.scope.root).name + "/",
            workspace_views: {
              binding: z.toJSONSchema(z.strictObject(pluginTools.plugin_bind_workspace.shape)),
              launcher: "Open the view from the workspace toolbar, including on the Project Lead.",
              standalone:
                "Full-screen view in an agentless workspace. Create it with title and view.",
              fullscreen: "Full-screen view with a View | Chat switch.",
              split: "Show the view beside the conversation.",
              default_mode:
                "Use the view's manifest mode if omitted. With no manifest mode, a new workspace defaults to standalone and an existing workspace defaults to fullscreen.",
            },
            web_app: {
              assets: webAppAssetTypes,
              maxAssetBytes: webAppAssetLimit,
              maxPackageBytes: webAppPackageLimit,
              browser:
                "Approved classic scripts run in an isolated document with native DOM, Canvas and events. window.fetch reads approved bundle assets only.",
              network:
                "Declare exact public https:// origins in allow_origins (triggers SHA-256 approval) to call window.yoke.fetch(url, init?) via the host and node proxy with strict SSRF, header, redirect, timeout (15s) and response size (512 KiB) enforcement. Scripts, MCP and non-loopback HTTP probes inherit the node's configured proxy automatically.",
              resources:
                "Declare local scripts and stylesheet links in the entry. Dynamic resource hints, child frames and document writes are disabled.",
              bridge: {
                object: "window.yoke",
                alias: "window.arteam",
                concurrency: "Up to 16 concurrent call/fetch requests tracked by request ID.",
                call: "call(action, payload?) → Promise<JSON> (supports concurrent calls)",
                fetch:
                  "fetch(url, {method?, headers?, body?}) → Promise<ResponseLike>. Host-proxied HTTPS requests restricted to approved view allow_origins with SSRF protection and node proxy support.",
                onPatch: "onPatch(fn) → unsubscribe. fn receives {revision, data, actionId?}.",
                sendChat:
                  "sendChat(text, {send?: boolean}) → Promise<void>. Draft by default. Unavailable in standalone workspaces.",
                theme:
                  "{mode, tokens: {background, surface, surface2, text, secondary, muted, border, accent, ok, danger, warn}, subscribe(fn)}",
              },
            },
            triggers: {
              cron: "Five fields in UTC, with ranges, lists, steps, month and weekday names.",
              gate: "Read JSON from stdin. Return {trigger:false} or {trigger:true, summary?, payload?}.",
              worker:
                "Declare analyze(input) in a .mjs file under scripts/. Return {summary, payload?}.",
              analyzer:
                "Synchronous JavaScript, JSON input and output. No IO, environment or tools.",
              roleInquiry:
                "role_inquire({role, query, input?}) requires an approved source workspace and a query allowlist.",
            },
          },
        };
      case "plugin_inspect":
        return {
          runtime: this.runtime(),
          result: { env_refs: referenceNames(this.currentAllowlist()) },
        };
      case "plugin_stage_write": {
        const { files } = z.strictObject(pluginTools.plugin_stage_write.shape).parse(args);
        const staged = new Map(Object.entries(this.stored.draft));
        const root = fs.realpathSync(this.scope.root);
        const allowlist = this.currentAllowlist();
        for (const { path: file, content } of files) {
          const relative = stagePath(root, file);
          if (containsSecrets(content ?? "", undefined, allowlist))
            throw Error("Plugin file contains an environment secret");
          staged.set(relative, content);
        }
        const draft = Object.fromEntries(staged);
        if (Buffer.byteLength(JSON.stringify(draft)) > 4 * 1024 * 1024)
          throw Error("Plugin staging exceeds its size limit");
        this.commit({ ...this.stored, draft });
        return { result: { staged: files.map(({ path }) => path) } };
      }
      case "plugin_validate": {
        const { candidate, diff } = this.validate();
        return {
          runtime: this.runtime(),
          result: {
            hash: candidate.hash,
            risk: diff.risk,
            reasons: diff.reasons,
            files: diff.files.map(({ path, before, after }) => ({ path, before, after })),
          },
        };
      }
      case "plugin_preview": {
        const { command, view } = z.strictObject(pluginTools.plugin_preview.shape).parse(args);
        if (!!command === !!view) throw Error("Select one command or view to preview");
        const { candidate, diff } = this.validate();
        const result = view
          ? await this.viewOutput(candidate, view, true)
          : await this.commandOutput(candidate, command!, true);
        if (!result) throw Error("Unknown slash command");
        const output = pluginOutput.parse({
          ui: result.ui?.kind === "ui" ? result.ui : undefined,
          text: "text" in result ? result.text : undefined,
        });
        return {
          preview: { hash: candidate.hash, output },
          result: { risk: diff.risk, hash: candidate.hash },
        };
      }
      case "plugin_apply": {
        const { hash } = z.strictObject(pluginTools.plugin_apply.shape).parse(args);
        const { candidate, diff } = this.validate();
        if (hash && hash !== candidate.hash)
          throw Error("The staged snapshot changed after validation");
        if (this.stored.active?.hash === candidate.hash)
          return { runtime: this.runtime(), result: "Already active" };
        if (diff.risk === "auto") return { runtime: this.activate(candidate), result: "Applied" };
        if (this.stored.pending?.candidate.hash === candidate.hash)
          return { runtime: this.runtime() };
        const card: PluginApproval = {
          kind: "plugin_approval",
          id: randomUUID(),
          base: this.stored.active?.hash,
          hash: candidate.hash,
          reasons: diff.reasons,
          files: diff.files,
          state: "pending",
          createdAt: Date.now(),
        };
        this.commit({
          ...this.stored,
          pending: { card, candidate },
          decision: this.supersede(),
        });
        return { runtime: this.runtime(), result: "Waiting for human approval" };
      }
      case "plugin_rollback":
        if (!this.stored.previous) throw Error("No previous approved snapshot");
        return { runtime: this.activate(this.stored.previous), result: "Rolled back" };
      case "plugin_bind_workspace":
        throw Error("Workspace bindings are managed by the Center");
      default:
        return pluginControlResult.parse({});
    }
  }

  private async commandOutput(snapshot: Snapshot, content: string, preview: boolean) {
    const match = pluginCommandText.exec(content.trim());
    const pkg = snapshot.plugin;
    const entry = pkg?.manifest.commands?.find(({ id }) => id === match?.[1]);
    if (!pkg || !entry) return;
    let result = entry.content;
    if (entry.run) {
      if (preview && snapshot.hash !== this.stored.active?.hash)
        throw Error("Preview can execute only approved scripts");
      if (preview) throw Error("Choose a static command or view to preview");
      result = pluginOutput.parse(
        await runScript(
          materialize(this.dir, snapshot),
          entry.run,
          pkg,
          {
            type: "command",
            args: match?.[2] ?? "",
            config: pkg.manifest.config ?? {},
          },
          false,
          { proxy: this.currentProxy(), envAllowlist: this.currentAllowlist() },
        ),
      );
    }
    if (!result) throw Error("Command has no output");
    if (result.ui) result = { ...result, ui: this.confirmations(pkg, result.ui, false) };
    return {
      ...result,
      hash: snapshot.hash,
      command: entry.id,
      silentToAgent: entry.silent_to_agent !== false,
    };
  }

  private command(request: Extract<PluginNodeRequest, { op: "command" }>) {
    const snapshot = this.stored.active;
    if (!snapshot?.plugin) return;
    return this.commandOutput(snapshot, request.content, false);
  }

  private async viewOutput(snapshot: Snapshot, binding: WorkspaceView, preview = false) {
    const pkg = snapshot.plugin;
    const view = pkg?.manifest.views?.find(({ id }) => id === binding.viewId);
    if (!pkg || !view) throw Error("Plugin view unavailable");
    if (view.kind === "web_app") {
      if (preview) return { text: view.title + " · " + view.entry, ui: undefined };
      const actions = (view.actions ?? []).map((id) => ({
        id,
        confirm: pkg.manifest.actions?.find((action) => action.id === id)?.confirm,
      }));
      return {
        ui: webAppView.parse({
          kind: "web_app",
          viewId: view.id,
          actions,
          ...(view.allow_origins?.length ? { allowOrigins: view.allow_origins } : {}),
        }),
      };
    }
    let ui = view.ui;
    if (view.widget) ui = readWidget(pkg, view.widget);
    if (view.run) {
      if (preview) throw Error("Choose a static command or view to preview");
      ui = pluginUi.parse(
        await runScript(
          materialize(this.dir, snapshot),
          view.run,
          pkg,
          {
            type: "view",
            config: pkg.manifest.config ?? {},
          },
          false,
          { proxy: this.currentProxy(), envAllowlist: this.currentAllowlist() },
        ),
      );
    }
    if (!ui) throw Error("View has no native UI");
    return { ui: this.confirmations(pkg, ui, true) };
  }

  private confirmations(pkg: Package, ui: z.infer<typeof pluginUi>, chat: boolean) {
    checkWidget(pkg, ui, chat, this.currentAllowlist());
    const next = structuredClone(ui);
    walkUi(next.tree, (node) => {
      if ("action" in node)
        node.confirm ??= pkg.manifest.actions?.find((action) => action.id === node.action)?.confirm;
    });
    return next;
  }

  private async render(view: WorkspaceView) {
    const snapshot = this.stored.active;
    if (!snapshot) throw Error("Plugin has no approved snapshot");
    const { ui } = await this.viewOutput(snapshot, view);
    if (!ui) throw Error("Plugin view unavailable");
    return { widget: { id: "view:" + randomUUID(), hash: snapshot.hash, revision: 0, ui } };
  }

  private async action(
    request: Extract<PluginNodeRequest, { op: "action" }>["request"],
    widget: Widget,
  ) {
    const receipt = path.join(this.dir, "actions", request.actionId + ".json");
    const fingerprint = hash(canonical({ request, widget }));
    try {
      const saved = JSON.parse(fs.readFileSync(receipt, "utf8")) as {
        fingerprint: string;
        result?: unknown;
      };
      if (saved.fingerprint !== fingerprint) throw Error("Widget action ID is already in use");
      if (!saved.result) throw Error("Widget action outcome is unknown. Refresh the workspace.");
      return (widget.ui.kind === "web_app" ? webAppActionResult : pluginActionResult).parse(
        saved.result,
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const snapshot = this.stored.active;
    const pkg = snapshot?.plugin;
    const revisionOk =
      widget.ui.kind === "web_app"
        ? request.revision <= widget.revision
        : request.revision === widget.revision;
    if (
      !snapshot ||
      !pkg ||
      widget.preview ||
      widget.hash !== snapshot.hash ||
      !revisionOk ||
      request.widgetId !== widget.id
    )
      throw Error("Widget is out of date");
    if (widget.ui.kind === "web_app") {
      const { viewId } = widget.ui;
      const view = pkg.manifest.views?.find((v) => v.id === viewId);
      const action = pkg.manifest.actions?.find((entry) => entry.id === request.nodeId);
      if (!action || view?.kind !== "web_app" || !view.actions?.includes(action.id))
        throw Error("Unknown web app action");
      if (action.confirm && !request.confirmed)
        throw Error("This widget action requires human confirmation");
      writeAtomic(receipt, JSON.stringify({ fingerprint }));
      const result = webAppActionResult.parse(
        await runScript(
          materialize(this.dir, snapshot),
          action.run,
          pkg,
          {
            type: "action",
            action: action.id,
            actionId: request.actionId,
            value: request.value,
            widget: widget.ui,
            config: pkg.manifest.config ?? {},
          },
          false,
          { proxy: this.currentProxy(), envAllowlist: this.currentAllowlist() },
        ),
      );
      writeAtomic(receipt, JSON.stringify({ fingerprint, result }));
      return result;
    }
    const nodes: UiNode[] = [];
    walkUi(widget.ui.tree, (node) => {
      if (node.id === request.nodeId) nodes.push(node);
    });
    const node = nodes[0];
    const action =
      node && "action" in node
        ? pkg.manifest.actions?.find((a) => a.id === node.action)
        : undefined;
    if (!action || !node || !("action" in node)) throw Error("Unknown widget action");
    if ((node.confirm || action.confirm) && !request.confirmed)
      throw Error("This widget action requires human confirmation");
    writeAtomic(receipt, JSON.stringify({ fingerprint }));
    const result = pluginActionResult.parse(
      await runScript(
        materialize(this.dir, snapshot),
        action.run,
        pkg,
        {
          type: "action",
          action: action.id,
          actionId: request.actionId,
          value: request.value ?? node.value,
          widget: widget.ui,
          config: pkg.manifest.config ?? {},
        },
        false,
        { proxy: this.currentProxy(), envAllowlist: this.currentAllowlist() },
      ),
    );
    const secured = result.operations.map((operation) =>
      operation.op === "replace"
        ? {
            ...operation,
            node: this.confirmations(pkg, { kind: "ui", tree: operation.node }, true).tree,
          }
        : operation,
    );
    const patched = patchWidget(widget.ui, secured);
    const required = new Map<string, string>();
    walkUi(widget.ui.tree, (node) => {
      if ("action" in node && node.confirm) required.set(node.id + ":" + node.action, node.confirm);
    });
    walkUi(patched.tree, (node) => {
      if ("action" in node && !node.confirm && required.has(node.id + ":" + node.action))
        throw Error("A widget patch cannot remove an action confirmation");
    });
    result.operations = secured;
    writeAtomic(receipt, JSON.stringify({ fingerprint, result }));
    return result;
  }

  mcp(): { hash?: string; servers: Record<string, McpServerSpec> } {
    const snapshot = this.stored.active;
    const pkg = snapshot?.plugin;
    if (!snapshot || !pkg?.manifest.mcp?.length) return { servers: {} };
    const dir = materialize(this.dir, snapshot);
    const proxy = this.currentProxy();
    const allowlist = this.currentAllowlist();
    return {
      hash: snapshot.hash,
      servers: Object.fromEntries(
        pkg.manifest.mcp.map(({ name, run }) => [
          "plugin:" + name,
          serverSpec(dir, run, pkg, proxy, allowlist),
        ]),
      ),
    };
  }
}

export class Plugins {
  private readonly projects = new Map<string, ProjectPlugin>();

  constructor(
    private readonly base: string,
    private readonly publish: (scope: PluginScope, event: PluginEvent) => Promise<boolean> = () =>
      Promise.resolve(false),
    private readonly proxy?: () => PluginProxyConfig | undefined,
    private readonly envAllowlist?: () => readonly string[] | undefined,
  ) {}

  project(scope: PluginScope) {
    const key = hash(canonical(scope));
    let project = this.projects.get(key);
    if (!project) {
      project = new ProjectPlugin(
        scope,
        statePath(this.base, "plugin-runtime", key),
        (event) => this.publish(scope, event),
        this.proxy,
        this.envAllowlist,
      );
      this.projects.set(key, project);
    }
    return project;
  }

  request(scope: PluginScope, request: PluginNodeRequest) {
    return this.project(scope).handle(pluginNodeRequest.parse(request));
  }

  close() {
    for (const project of this.projects.values()) project.close();
    this.projects.clear();
  }
}
