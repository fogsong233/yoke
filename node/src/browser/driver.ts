import { spawn } from "node:child_process";
import { existsSync, chmodSync, lstatSync, mkdirSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable, Writable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { WebSocket } from "ws";
import {
  sanitizeSurfaceHumanInput,
  surfaceTakeoverIdleMs,
  surfaceText,
  type SurfaceCaptureProfile,
  type SurfaceHumanInput,
  type SurfacePoint,
  type SurfaceSize,
} from "yoke-wire/protocol/surface";
import type {
  CapturedSurfaceFrame,
  SurfaceActionContext,
  SurfaceDriver,
  SurfaceOperation,
} from "../surface/manager";
import { detectWslChromeUserDataDir, isWsl } from "../platform/wsl";
import { cd4aConfigPath } from "./setup";

type CdpParams = Record<string, unknown>;
type CdpEvent = { method: string; params?: CdpParams; sessionId?: string };
type CdpCommandOptions = { signal?: AbortSignal; sessionId?: string };

export interface CdpTransport {
  send<T = unknown>(method: string, params?: CdpParams, options?: CdpCommandOptions): Promise<T>;
  onEvent(listener: (event: CdpEvent) => void): () => void;
  onClose(listener: () => void): () => void;
  close(): void;
}

const maxCdpPacket = 32 * 1024 * 1024;
const cdpTimeout = 10_000;
const browserStartupTimeout = 30_000;

function record(value: unknown): value is CdpParams {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

class JsonCdp implements CdpTransport {
  private nextId = 0;
  private closed = false;
  private ready = false;
  private readonly pending = new Map<number, (response?: CdpParams) => void>();
  private readonly events = new Set<(event: CdpEvent) => void>();
  private readonly closes = new Set<() => void>();

  constructor(
    private readonly write: (packet: string) => void,
    private readonly shutdown: () => void,
    private readonly startupTimeoutMs = cdpTimeout,
  ) {}

  send<T>(
    method: string,
    params?: CdpParams,
    { signal, sessionId }: CdpCommandOptions = {},
  ): Promise<T> {
    return new Promise((resolve, reject) => {
      if (this.closed) throw Error("CDP disconnected");
      signal?.throwIfAborted();
      const id = ++this.nextId;
      const finish = (response?: CdpParams) => {
        this.pending.delete(id);
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        if (signal?.aborted) {
          const reason: unknown = signal.reason;
          reject(reason instanceof Error ? reason : Error("CDP command cancelled"));
        } else if (response && !response.error) resolve(response.result as T);
        else reject(Error("CDP command failed: " + method));
      };
      const abort = () => finish();
      const timer = setTimeout(finish, this.ready ? cdpTimeout : this.startupTimeoutMs);
      timer.unref();
      this.pending.set(id, finish);
      signal?.addEventListener("abort", abort, { once: true });
      try {
        this.write(JSON.stringify({ id, method, params, sessionId }));
      } catch {
        this.close();
      }
    });
  }

  receive(packet: string) {
    if (this.closed) return;
    let message: unknown;
    try {
      message = JSON.parse(packet);
    } catch {
      this.close();
      return;
    }
    if (!record(message)) return;
    this.ready = true;
    if (typeof message.id === "number") {
      this.pending.get(message.id)?.(message);
    } else if (typeof message.method === "string") {
      const event = {
        method: message.method,
        params: record(message.params) ? message.params : undefined,
        sessionId: typeof message.sessionId === "string" ? message.sessionId : undefined,
      };
      for (const listener of this.events) listener(event);
    }
  }

  onEvent(listener: (event: CdpEvent) => void) {
    this.events.add(listener);
    return () => {
      this.events.delete(listener);
    };
  }

  onClose(listener: () => void) {
    if (this.closed) listener();
    else this.closes.add(listener);
    return () => {
      this.closes.delete(listener);
    };
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    for (const reply of this.pending.values()) reply();
    this.events.clear();
    this.shutdown();
    for (const listener of this.closes) listener();
    this.closes.clear();
  }
}

export async function connectCdpWebSocket(
  endpoint: string,
  headers?: Record<string, string>,
): Promise<CdpTransport> {
  const url = URL.parse(endpoint);
  const loopback = url && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
  if (
    !url ||
    url.username ||
    url.password ||
    url.hash ||
    (url.protocol !== "wss:" && !(url.protocol === "ws:" && loopback))
  )
    throw Error("CDP requires a loopback WebSocket or TLS");
  const socket = new WebSocket(url, {
    headers,
    handshakeTimeout: cdpTimeout,
    maxPayload: maxCdpPacket,
  });
  const transport = new JsonCdp(
    (packet) =>
      socket.send(packet, (error) => {
        if (error) transport.close();
      }),
    () => socket.terminate(),
  );
  socket.on("error", () => transport.close());
  socket.on("close", () => transport.close());
  await new Promise<void>((resolve, reject) => {
    const off = transport.onClose(() => reject(Error("Could not connect to Chrome CDP")));
    socket.once("open", () => {
      off();
      resolve();
    });
  });
  socket.on("message", (raw) => {
    const packet = Array.isArray(raw)
      ? Buffer.concat(raw)
      : Buffer.isBuffer(raw)
        ? raw
        : Buffer.from(raw);
    transport.receive(packet.toString("utf8"));
  });
  return transport;
}

export type BrowserDriverOptions = {
  baseDir: string;
  restrictDirectory: (path: string) => void;
} & (
  | { mode?: "isolated"; executablePath?: string; headless?: boolean }
  | {
      mode: "attach";
      targetId?: string;
      wsEndpoint?: string;
      token?: string;
      userDataDir?: string;
      homeDir?: string;
    }
);

export type BrowserConnection =
  | { mode: "isolated"; profileDir: string; executablePath?: string; headless: boolean }
  | { mode: "attach"; endpoint: string; headers?: Record<string, string> };

function chromeProfile(home: string) {
  if (process.platform === "win32")
    return path.join(
      process.env.LOCALAPPDATA ?? path.join(home, "AppData", "Local"),
      "Google",
      "Chrome",
      "User Data",
    );
  if (process.platform === "darwin")
    return path.join(home, "Library", "Application Support", "Google", "Chrome");
  return path.join(process.env.XDG_CONFIG_HOME ?? path.join(home, ".config"), "google-chrome");
}

function connectionConfig(value: string): CdpParams {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw Error("Invalid Chrome connection configuration");
  }
  if (!record(parsed)) throw Error("Invalid Chrome connection configuration");
  return parsed;
}

function connectionFor(options: BrowserDriverOptions): BrowserConnection {
  if (options.mode !== "attach")
    return {
      mode: "isolated",
      profileDir: path.resolve(options.baseDir, "browser-profile"),
      executablePath: options.executablePath,
      headless: options.headless ?? true,
    };
  const home = options.homeDir ?? os.homedir();
  let endpoint = options.wsEndpoint;
  let dir = options.userDataDir;
  let authorization = options.token ? "Bearer " + options.token : undefined;
  if (!endpoint && !dir) {
    const configPath = cd4aConfigPath(home);
    if (existsSync(configPath)) {
      const config = connectionConfig(readFileSync(configPath, "utf8"));
      if (typeof config.wsEndpoint === "string") {
        endpoint = config.wsEndpoint;
        if (typeof config.wsHeaders === "string") {
          const headers = connectionConfig(config.wsHeaders);
          if (typeof headers.Authorization === "string") authorization = headers.Authorization;
        }
      } else if (typeof config.userDataDir === "string") dir = config.userDataDir;
    }
  }
  if (!endpoint) {
    dir ??= (isWsl() ? detectWslChromeUserDataDir() : undefined) ?? chromeProfile(home);
    let portFile: string;
    try {
      portFile = readFileSync(path.join(dir, "DevToolsActivePort"), "utf8");
    } catch {
      throw Error("Enable Chrome remote debugging to attach its profile");
    }
    const [port, wsPath] = portFile.trim().split(/\r?\n/);
    if (
      !/^\d{1,5}$/.test(port) ||
      Number(port) < 1 ||
      Number(port) > 65535 ||
      !/^\/devtools\/browser\/[\w-]+$/.test(wsPath)
    )
      throw Error("Invalid Chrome debugging address");
    endpoint = "ws://127.0.0.1:" + port + wsPath;
  }
  return {
    mode: "attach",
    endpoint,
    ...(authorization && { headers: { Authorization: authorization } }),
  };
}

export function chromeExecutable() {
  const windowsRoots = [
    process.env.ProgramFiles,
    process.env["ProgramFiles(x86)"],
    process.env.LOCALAPPDATA,
  ];
  const candidates =
    process.platform === "win32"
      ? windowsRoots.flatMap((root) =>
          root
            ? [
                path.join(root, "Google", "Chrome", "Application", "chrome.exe"),
                path.join(root, "Microsoft", "Edge", "Application", "msedge.exe"),
                path.join(root, "Chromium", "Application", "chrome.exe"),
              ]
            : [],
        )
      : [
          "/usr/bin/google-chrome",
          "/usr/bin/google-chrome-stable",
          "/usr/bin/chromium",
          "/usr/bin/chromium-browser",
          "/usr/bin/microsoft-edge",
          "/opt/google/chrome/chrome",
          "/snap/bin/chromium",
          "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        ];
  const executable = candidates.find((file) => existsSync(file));
  if (!executable) throw Error("Chrome executable unavailable");
  return executable;
}

function launchChrome(
  connection: Extract<BrowserConnection, { mode: "isolated" }>,
  restrictDirectory: (path: string) => void,
): CdpTransport {
  const executable = connection.executablePath ?? chromeExecutable();
  mkdirSync(connection.profileDir, { mode: 0o700, recursive: true });
  if (!lstatSync(connection.profileDir).isDirectory())
    throw Error("Invalid Chrome profile directory");
  if (process.platform === "win32") restrictDirectory(connection.profileDir);
  else chmodSync(connection.profileDir, 0o700);
  const child = spawn(
    executable,
    [
      "--remote-debugging-pipe",
      "--user-data-dir=" + connection.profileDir,
      "--no-first-run",
      "--no-default-browser-check",
      "--window-size=1280,720",
      ...(connection.headless ? ["--headless", "--disable-background-networking"] : []),
      ...(connection.headless && process.platform === "linux"
        ? ["--disable-gpu", "--disable-dev-shm-usage", "--password-store=basic"]
        : []),
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"], windowsHide: true },
  );
  const input = child.stdio[3];
  const output = child.stdio[4];
  if (!(input instanceof Writable) || !(output instanceof Readable)) {
    child.on("error", () => {});
    child.kill();
    throw Error("Could not open Chrome debugging pipe");
  }
  const transport = new JsonCdp(
    (packet) => {
      input.write(packet + "\0");
    },
    () => {
      input.destroy();
      output.destroy();
      if (child.exitCode === null && child.signalCode === null) {
        const timer = setTimeout(() => child.kill(), 1000);
        timer.unref();
        child.once("exit", () => clearTimeout(timer));
      }
    },
    browserStartupTimeout,
  );
  child.once("error", () => transport.close());
  child.once("exit", () => transport.close());
  input.on("error", () => transport.close());
  output.on("error", () => transport.close());
  let size = 0;
  let chunks: Buffer[] = [];
  output.on("data", (chunk: Buffer) => {
    let start = 0;
    while (start < chunk.length) {
      const end = chunk.indexOf(0, start);
      const part = chunk.subarray(start, end < 0 ? undefined : end);
      size += part.length;
      if (size > maxCdpPacket) return transport.close();
      chunks.push(part);
      if (end < 0) break;
      transport.receive(Buffer.concat(chunks, size).toString("utf8"));
      chunks = [];
      size = 0;
      start = end + 1;
    }
  });
  return transport;
}

async function connectBrowser(
  connection: BrowserConnection,
  restrictDirectory: (path: string) => void,
): Promise<CdpTransport> {
  return connection.mode === "isolated"
    ? launchChrome(connection, restrictDirectory)
    : connectCdpWebSocket(connection.endpoint, connection.headers);
}

export interface BrowserElement {
  ref: string;
  role: string;
  name: string;
}

export interface BrowserSnapshot {
  url: string;
  title: string;
  elements: BrowserElement[];
}

export type BrowserEvaluation =
  { read: "title" | "url" } | { read: "text" | "count"; selector: string };

export type BrowserAction =
  | { type: "navigate"; url: string }
  | ({ type: "click" } & ({ ref: string } | SurfacePoint))
  | { type: "type"; text: string; ref?: string }
  | { type: "scroll"; deltaX: number; deltaY: number; point?: SurfacePoint }
  | { type: "eval"; query: BrowserEvaluation };

type BrowserResult = string | number | undefined;
type AxNode = {
  ignored?: boolean;
  backendDOMNodeId?: number;
  role?: { value?: string };
  name?: { value?: string };
  properties?: { name: string; value?: { value?: unknown } }[];
};
type Navigation = { currentIndex: number; entries: { id: number }[] };
type Viewport = SurfaceSize & { pageX: number; pageY: number };
type FrameTree = { frame: { id: string }; childFrames?: FrameTree[] };
type DomNode = { backendNodeId: number; children?: DomNode[]; shadowRoots?: DomNode[] };
type Reference = { backendDOMNodeId: number; frameId: string; label: string };

function containsNode(node: DomNode, backendNodeId: number): boolean {
  return (
    node.backendNodeId === backendNodeId ||
    !!node.children?.some((child) => containsNode(child, backendNodeId)) ||
    !!node.shadowRoots?.some((child) => containsNode(child, backendNodeId))
  );
}

const interactive = new Set([
  "button",
  "checkbox",
  "combobox",
  "link",
  "listbox",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "option",
  "radio",
  "searchbox",
  "slider",
  "spinbutton",
  "switch",
  "tab",
  "textbox",
  "treeitem",
]);

function cleanLabel(value: string, length: number) {
  return value
    .replace(/\s+/g, " ")
    .replace(/[\x00-\x1f\x7f]/g, "")
    .trim()
    .slice(0, length);
}

function publicUrl(value: string) {
  const url = URL.parse(value);
  if (!url) return "";
  if (url.protocol === "http:" || url.protocol === "https:") return url.origin + url.pathname;
  return url.href === "about:blank" ? url.href : "";
}

function navigationUrl(value: string) {
  if (typeof value !== "string" || value.length > 8192) throw Error("Invalid browser URL");
  const url = URL.parse(value);
  if (
    !url ||
    url.username ||
    url.password ||
    !(url.protocol === "http:" || url.protocol === "https:" || url.href === "about:blank")
  )
    throw Error("Unsupported browser URL");
  return url.href;
}

function jpeg(data: string): CapturedSurfaceFrame | undefined {
  const image = Buffer.from(data, "base64");
  if (image[0] !== 0xff || image[1] !== 0xd8) return;
  for (let i = 2; i + 4 < image.length && image[i] === 0xff;) {
    const marker = image[++i];
    if (marker === 0xff) continue;
    if (marker === 0xda || marker === 0xd9) return;
    const length = image.readUInt16BE(++i);
    if (length < 2 || i + length > image.length) return;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker) && length >= 8) {
      const width = image.readUInt16BE(i + 5);
      const height = image.readUInt16BE(i + 3);
      if (width && height) return { data: image, width, height, mime: "image/jpeg" };
      return;
    }
    i += length;
  }
}

export class BrowserDriver implements SurfaceDriver<BrowserAction, BrowserSnapshot, BrowserResult> {
  private readonly refs = new Map<string, Reference>();
  private nextRef = 0;
  private revision = 0;
  private observedRevision?: number;
  checkObservation() {
    if (this.revision !== this.observedRevision) throw Error("Page changed. Observe again.");
  }
  private stopCast?: () => void;
  private castEnded?: Promise<unknown>;
  private active = true;
  private lastInputAt = -Infinity;
  private heldDrag?: {
    button: "left" | "right" | "middle";
    modifiers: number;
    x: number;
    y: number;
  };
  private readonly listeners = new Set<() => void>();
  private readonly offEvent: () => void;
  private readonly offClose: () => void;

  private constructor(
    private readonly cdp: CdpTransport,
    private readonly targetId: string,
    private readonly sessionId: string,
    private readonly isolated: boolean,
    private readonly background: boolean,
    private readonly borrowed: boolean,
  ) {
    this.offEvent = cdp.onEvent(({ method, params, sessionId }) => {
      if (
        (method === "Target.detachedFromTarget" && params?.sessionId === this.sessionId) ||
        (method === "Inspector.detached" && sessionId === this.sessionId)
      ) {
        this.cdp.close();
      }
      if (
        sessionId === this.sessionId &&
        ["Page.frameNavigated", "Page.navigatedWithinDocument", "DOM.documentUpdated"].includes(
          method,
        )
      ) {
        this.revision++;
        this.refs.clear();
      }
    });
    this.offClose = cdp.onClose(() => {
      this.active = false;
      this.refs.clear();
      this.offEvent();
      this.stopCast?.();
      for (const listener of this.listeners) listener();
      this.listeners.clear();
    });
  }

  static async open(
    options: BrowserDriverOptions,
    connect = (connection: BrowserConnection) =>
      connectBrowser(connection, options.restrictDirectory),
  ): Promise<BrowserDriver> {
    const connection = connectionFor(options);
    const cdp = await connect(connection);
    const selected = options.mode === "attach" ? options.targetId : undefined;
    let targetId: string | undefined;
    try {
      const background = connection.mode === "attach" || !connection.headless;
      if (selected) {
        const { targetInfo: tab } = await cdp.send<{
          targetInfo: { type: string; targetId: string; url: string };
        }>("Target.getTargetInfo", { targetId: selected });
        if (tab.type !== "page" || tab.targetId !== selected || !/^https?:\/\//.test(tab.url))
          throw Error("Selected browser page unavailable");
        targetId = selected;
      } else
        ({ targetId } = await cdp.send<{ targetId: string }>("Target.createTarget", {
          url: "about:blank",
          background,
        }));
      const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", {
        targetId,
        flatten: true,
      });
      const driver = new BrowserDriver(
        cdp,
        targetId,
        sessionId,
        connection.mode === "isolated",
        background,
        !!selected,
      );
      await driver.send("Page.enable");
      await driver.send("DOM.enable");
      return driver;
    } catch (error) {
      if (connection.mode === "isolated") await cdp.send("Browser.close").catch(() => {});
      else if (targetId && !selected)
        await cdp.send("Target.closeTarget", { targetId }).catch(() => {});
      cdp.close();
      throw error;
    }
  }

  onDisconnect(listener: () => void) {
    if (!this.active) listener();
    else this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async close() {
    if (!this.active) return;
    this.offClose();
    this.offEvent();
    this.active = false;
    this.stopCast?.();
    this.refs.clear();
    for (const listener of this.listeners) listener();
    this.listeners.clear();
    try {
      if (this.isolated) await this.cdp.send("Browser.close");
      else if (!this.borrowed)
        await this.cdp.send("Target.closeTarget", { targetId: this.targetId });
    } catch {
      // Chrome may close the connection before acknowledging its shutdown.
    } finally {
      this.cdp.close();
    }
  }

  private async send<T = unknown>(
    method: string,
    params?: CdpParams,
    operation?: SurfaceOperation,
  ) {
    if (!this.active) throw Error("Chrome disconnected");
    operation?.check();
    const result = await this.cdp.send<T>(method, params, {
      sessionId: this.sessionId,
      signal: operation?.signal,
    });
    operation?.check();
    return result;
  }

  private async frameTree(operation: SurfaceOperation) {
    return (await this.send<{ frameTree: FrameTree }>("Page.getFrameTree", undefined, operation))
      .frameTree;
  }

  private async world(frameId: string, operation: SurfaceOperation) {
    return (
      await this.send<{ executionContextId: number }>(
        "Page.createIsolatedWorld",
        { frameId, worldName: "yoke-surface" },
        operation,
      )
    ).executionContextId;
  }

  private async evaluate<T>(expression: string, operation: SurfaceOperation, frameId?: string) {
    const contextId = await this.world(
      frameId ?? (await this.frameTree(operation)).frame.id,
      operation,
    );
    const { result, exceptionDetails } = await this.send<{
      result: { value: T };
      exceptionDetails?: unknown;
    }>(
      "Runtime.evaluate",
      { expression, contextId, returnByValue: true, timeout: 2000 },
      operation,
    );
    if (exceptionDetails) throw Error("Browser evaluation failed");
    return result.value;
  }

  async snapshot(operation: SurfaceOperation): Promise<BrowserSnapshot> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const revision = this.revision;
      try {
        const root = await this.frameTree(operation);
        const frames = [root];
        for (let i = 0; i < frames.length && frames.length < 16; i++)
          frames.push(...(frames[i].childFrames ?? []).slice(0, 16 - frames.length));
        const [page, ...trees] = await Promise.all([
          this.evaluate<{ url: string; title: string }>(
            "({url: location.href, title: document.title})",
            operation,
            root.frame.id,
          ),
          ...frames.map(async ({ frame }, i) => {
            try {
              return await this.send<{ nodes: AxNode[] }>(
                "Accessibility.getFullAXTree",
                { frameId: frame.id },
                operation,
              );
            } catch (error) {
              operation.check();
              if (i === 0) throw error;
              return { nodes: [] };
            }
          }),
        ]);
        operation.check();
        if (revision === this.revision) {
          this.observedRevision = revision;
          return this.describe(
            page,
            trees.map((tree, index) => ({ ...tree, frameId: frames[index].frame.id })),
          );
        }
      } catch (error) {
        operation.check();
        if (revision === this.revision) throw error;
      }
    }
    throw Error("Page changed during snapshot");
  }

  private describe(
    page: { url: string; title: string },
    trees: { nodes: AxNode[]; frameId: string }[],
  ): BrowserSnapshot {
    const elements: BrowserElement[] = [];
    const snapshot = { url: publicUrl(page.url), title: cleanLabel(page.title, 160), elements };
    const seen = new Set<number>();
    this.refs.clear();
    for (const { nodes, frameId } of trees)
      for (const node of nodes) {
        const { backendDOMNodeId, properties } = node;
        const role = node.role?.value ?? "";
        if (
          node.ignored ||
          !backendDOMNodeId ||
          role === "RootWebArea" ||
          seen.has(backendDOMNodeId) ||
          properties?.some(({ name, value }) => name === "disabled" && value?.value === true) ||
          (!interactive.has(role) &&
            !properties?.some(({ name, value }) => name === "focusable" && value?.value === true))
        )
          continue;
        seen.add(backendDOMNodeId);
        const ref = "e" + ++this.nextRef;
        const name = cleanLabel(node.name?.value ?? "", 160);
        elements.push({ ref, role, name });
        this.refs.set(ref, { backendDOMNodeId, frameId, label: name || role || "Element" });
        if (elements.length >= 200) return snapshot;
      }
    return snapshot;
  }

  async execute(action: BrowserAction, operation: SurfaceActionContext): Promise<BrowserResult> {
    operation.check();
    switch (action.type) {
      case "navigate": {
        const url = navigationUrl(action.url);
        operation.overlay({ action: "navigate", label: "Navigate" });
        await this.navigate(url, operation);
        return;
      }
      case "click": {
        const { input, rect, label } = await this.clickTarget(action, operation);
        operation.overlay({ action: "click", label, point: { x: input.x, y: input.y }, rect });
        await this.send(
          "Input.synthesizeTapGesture",
          {
            x: input.x,
            y: input.y,
            duration: 0,
            tapCount: 1,
            gestureSourceType: "mouse",
          },
          operation,
        );
        return;
      }
      case "type": {
        const text = surfaceText.parse(action.text);
        if (action.ref !== undefined) {
          const element = this.element(action.ref);
          await this.send("DOM.focus", { backendNodeId: element.backendDOMNodeId }, operation);
          if (!(await this.focused(element, operation)))
            throw Error("Browser element did not retain focus");
          if (this.refs.get(action.ref) !== element) throw Error("Browser reference changed");
        }
        operation.overlay({ action: "type", label: "Type text" });
        await this.send("Input.insertText", { text }, operation);
        return;
      }
      case "scroll": {
        const size = await this.viewport(operation);
        const input = sanitizeSurfaceHumanInput(
          {
            type: "scroll",
            ...(action.point ?? { x: size.width / 2, y: size.height / 2 }),
            deltaX: action.deltaX,
            deltaY: action.deltaY,
          },
          size,
        ) as Extract<SurfaceHumanInput, { type: "scroll" }>;
        const { x, y, deltaX, deltaY } = input;
        operation.overlay({ action: "scroll", label: "Scroll", point: { x, y } });
        await this.send(
          "Input.dispatchMouseEvent",
          { type: "mouseWheel", x, y, deltaX, deltaY },
          operation,
        );
        return;
      }
      case "eval":
        operation.overlay({ action: "wait", label: "Inspect page" });
        return this.inspect(action.query, operation);
    }
  }

  async size(signal = new AbortController().signal): Promise<SurfaceSize> {
    const { width, height } = await this.viewport({ signal, check: () => signal.throwIfAborted() });
    return { width, height };
  }

  private async inspect(
    query: BrowserEvaluation,
    operation: SurfaceOperation,
  ): Promise<BrowserResult> {
    switch (query.read) {
      case "title":
        return cleanLabel(await this.evaluate<string>("document.title", operation), 160);
      case "url":
        return publicUrl(await this.evaluate<string>("location.href", operation));
      case "count":
      case "text": {
        if (
          typeof query.selector !== "string" ||
          !query.selector.length ||
          query.selector.length > 1024
        )
          throw Error("Invalid DOM selector");
        const selector = JSON.stringify(query.selector);
        const expression =
          query.read === "count"
            ? "document.querySelectorAll(" + selector + ").length"
            : "(() => { const el = document.querySelector(" +
              selector +
              "); if (!el) return ''; const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);" +
              "let result = ''; for (let node, i = 0; i < 4096 && result.length < 4096 && (node = walker.nextNode()); i++) {" +
              "if (node.parentElement?.checkVisibility({visibilityProperty: true, opacityProperty: true, contentVisibilityAuto: true}))" +
              " result += node.data.slice(0, 4096 - result.length); } return result; })()";
        return this.evaluate<string | number>(expression, operation);
      }
      default:
        throw Error("Unsupported browser evaluation");
    }
  }

  private async navigate(url: string, operation: SurfaceOperation) {
    this.revision++;
    this.refs.clear();
    const result = await this.send<{ errorText?: string }>("Page.navigate", { url }, operation);
    if (result.errorText) throw Error("Browser navigation failed");
  }

  private element(ref: string) {
    const element = this.refs.get(ref);
    if (!element) throw Error("Unknown browser reference");
    return element;
  }

  private async focused(element: Reference, operation: SurfaceOperation) {
    const executionContextId = await this.world(element.frameId, operation);
    const {
      object: { objectId },
    } = await this.send<{ object: { objectId?: string } }>(
      "DOM.resolveNode",
      { backendNodeId: element.backendDOMNodeId, executionContextId },
      operation,
    );
    if (!objectId) return false;
    try {
      const { result, exceptionDetails } = await this.send<{
        result: { value?: boolean };
        exceptionDetails?: unknown;
      }>(
        "Runtime.callFunctionOn",
        {
          objectId,
          functionDeclaration: "function () { return this.getRootNode().activeElement === this; }",
          returnByValue: true,
        },
        operation,
      );
      return !exceptionDetails && result.value === true;
    } finally {
      void this.send("Runtime.releaseObject", { objectId }).catch(() => {});
    }
  }

  private async viewport(operation: SurfaceOperation): Promise<Viewport> {
    const {
      cssVisualViewport: { clientWidth, clientHeight, pageX, pageY },
    } = await this.send<{
      cssVisualViewport: {
        clientWidth: number;
        clientHeight: number;
        pageX: number;
        pageY: number;
      };
    }>("Page.getLayoutMetrics", undefined, operation);
    return { width: Math.floor(clientWidth), height: Math.floor(clientHeight), pageX, pageY };
  }

  private async clickTarget(
    action: Extract<BrowserAction, { type: "click" }>,
    operation: SurfaceOperation,
  ) {
    let point: SurfacePoint;
    let rect: { x: number; y: number; w: number; h: number } | undefined;
    let label = "Click";
    const size = await this.viewport(operation);
    if ("ref" in action) {
      const element = this.element(action.ref);
      const target = { backendNodeId: element.backendDOMNodeId };
      await this.send("DOM.scrollIntoViewIfNeeded", target, operation);
      const { quads } = await this.send<{ quads: number[][] }>(
        "DOM.getContentQuads",
        target,
        operation,
      );
      if (this.refs.get(action.ref) !== element) throw Error("Browser reference changed");
      for (const quad of quads) {
        if (quad.length !== 8 || !quad.every(Number.isFinite)) continue;
        const xs = [quad[0], quad[2], quad[4], quad[6]];
        const ys = [quad[1], quad[3], quad[5], quad[7]];
        const x = Math.max(0, Math.min(...xs));
        const y = Math.max(0, Math.min(...ys));
        const w = Math.min(size.width, Math.max(...xs)) - x;
        const h = Math.min(size.height, Math.max(...ys)) - y;
        if (w > 0 && h > 0) {
          rect = { x, y, w, h };
          break;
        }
      }
      if (!rect) throw Error("Browser element is offscreen");
      point = { x: Math.floor(rect.x + rect.w / 2), y: Math.floor(rect.y + rect.h / 2) };
      const { backendNodeId } = await this.send<{ backendNodeId: number }>(
        "DOM.getNodeForLocation",
        point,
        operation,
      );
      if (backendNodeId !== element.backendDOMNodeId) {
        const { node } = await this.send<{ node: DomNode }>(
          "DOM.describeNode",
          { ...target, depth: 8, pierce: true },
          operation,
        );
        if (!containsNode(node, backendNodeId)) throw Error("Browser element is covered");
      }
      if (this.refs.get(action.ref) !== element) throw Error("Browser reference changed");
      label = element.label;
    } else point = action;
    const input = sanitizeSurfaceHumanInput(
      { type: "click", x: point.x, y: point.y },
      size,
    ) as Extract<SurfaceHumanInput, { type: "click" }>;
    return { input, rect, label };
  }

  private modifierBits(modifiers?: string[]) {
    return ["Alt", "Control", "Meta", "Shift"].reduce(
      (bits, name, index) => (modifiers?.includes(name) ? bits | (1 << index) : bits),
      0,
    );
  }

  private async pointerClick(
    input: Extract<SurfaceHumanInput, { type: "click" }>,
    operation: SurfaceOperation,
  ) {
    const { x, y, button = "left" } = input;
    const modifiers = this.modifierBits(input.modifiers);
    const click = { x, y, button, clickCount: 1, ...(modifiers && { modifiers }) };
    await this.pressAndRelease(
      "Input.dispatchMouseEvent",
      { type: "mousePressed", ...click },
      { type: "mouseReleased", ...click },
      operation,
    );
  }

  private async pressAndRelease(
    method: "Input.dispatchMouseEvent" | "Input.dispatchKeyEvent",
    press: CdpParams,
    release: CdpParams,
    operation: SurfaceOperation,
  ) {
    operation.check();
    const [pressed, released] = await Promise.allSettled([
      this.send(method, press),
      this.send(method, release),
    ]);
    if (released.status === "rejected") {
      await this.close();
      throw Error("Browser input could not be released");
    }
    operation.check();
    if (pressed.status === "rejected") throw Error("Browser input could not be dispatched");
  }

  async humanInput(value: SurfaceHumanInput, operation: SurfaceOperation) {
    const size =
      ("x" in value && value.x !== undefined) || value.type === "swipe"
        ? await this.viewport(operation)
        : { width: 1, height: 1 };
    const input = sanitizeSurfaceHumanInput(value, size);
    operation.check();
    this.lastInputAt = performance.now();
    switch (input.type) {
      case "navigate":
        return this.navigate(navigationUrl(input.url), operation);
      case "click":
        return this.pointerClick(input, operation);
      case "down": {
        const button = input.button ?? "left";
        const buttons = button === "right" ? 2 : button === "middle" ? 4 : 1;
        const modifiers = this.modifierBits(input.modifiers);
        this.heldDrag = { button, modifiers, x: input.x, y: input.y };
        await this.send(
          "Input.dispatchMouseEvent",
          {
            type: "mousePressed",
            x: input.x,
            y: input.y,
            button,
            buttons,
            clickCount: 1,
            ...(modifiers && { modifiers }),
          },
          operation,
        );
        return;
      }
      case "up": {
        const held = this.heldDrag;
        this.heldDrag = undefined;
        const button = input.button ?? held?.button ?? "left";
        const x = input.x ?? held?.x ?? 0;
        const y = input.y ?? held?.y ?? 0;
        const modifiers = held?.modifiers ?? 0;
        await this.send(
          "Input.dispatchMouseEvent",
          {
            type: "mouseReleased",
            x,
            y,
            button,
            buttons: 0,
            clickCount: 1,
            ...(modifiers && { modifiers }),
          },
          operation,
        );
        return;
      }
      case "move":
        if (this.heldDrag) {
          const { button, modifiers } = this.heldDrag;
          const buttons = button === "right" ? 2 : button === "middle" ? 4 : 1;
          this.heldDrag.x = input.x;
          this.heldDrag.y = input.y;
          await this.send(
            "Input.dispatchMouseEvent",
            {
              type: "mouseMoved",
              x: input.x,
              y: input.y,
              button,
              buttons,
              ...(modifiers && { modifiers }),
            },
            operation,
          );
          return;
        }
        await this.send(
          "Input.dispatchMouseEvent",
          { type: "mouseMoved", x: input.x, y: input.y },
          operation,
        );
        return;
      case "scroll": {
        const modifiers = this.modifierBits(input.modifiers);
        await this.send(
          "Input.dispatchMouseEvent",
          {
            type: "mouseWheel",
            x: input.x,
            y: input.y,
            deltaX: input.deltaX,
            deltaY: input.deltaY,
            ...(modifiers && { modifiers }),
          },
          operation,
        );
        return;
      }
      case "text":
        await this.send("Input.insertText", { text: input.text }, operation);
        return;
      case "swipe":
        await this.swipe(input, operation);
        return;
      case "key":
        await this.key(input, operation);
        return;
      case "nav":
        await this.history(input.action, operation);
    }
  }

  private async swipe(
    input: Extract<SurfaceHumanInput, { type: "swipe" }>,
    operation: SurfaceOperation,
  ) {
    const { x1, y1, x2, y2, durationMs = 240 } = input;
    const modifiers = this.modifierBits(input.modifiers);
    const mods = modifiers ? { modifiers } : {};
    operation.check();
    let released = false;
    try {
      // Chromium latches the click count on press, even when the pointer is captured.
      await this.send(
        "Input.dispatchMouseEvent",
        { type: "mousePressed", x: x1, y: y1, button: "left", buttons: 1, clickCount: 0, ...mods },
        operation,
      );
      const steps = Math.ceil(durationMs / 40);
      for (let i = 1; i <= steps; i++) {
        await delay(durationMs / steps, undefined, { signal: operation.signal });
        await this.send(
          "Input.dispatchMouseEvent",
          {
            type: "mouseMoved",
            x: x1 + ((x2 - x1) * i) / steps,
            y: y1 + ((y2 - y1) * i) / steps,
            button: "left",
            buttons: 1,
            ...mods,
          },
          operation,
        );
      }
      operation.check();
      await this.send("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x: x2,
        y: y2,
        button: "left",
        buttons: 0,
        clickCount: 0,
        ...mods,
      });
      released = true;
      operation.check();
    } finally {
      if (!released && this.active) await this.cancelSwipe();
    }
  }

  releaseInput() {
    const held = this.heldDrag;
    this.heldDrag = undefined;
    if (held && this.active) return this.cancelSwipe(held.button);
  }

  private async cancelSwipe(button: "left" | "right" | "middle" = "left") {
    try {
      await this.send("Input.cancelDragging");
      await this.send("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x: -1,
        y: -1,
        button,
        buttons: 0,
        clickCount: 0,
      });
    } catch {
      await this.close();
    }
  }

  private async key(
    input: Extract<SurfaceHumanInput, { type: "key" }>,
    operation: SurfaceOperation,
  ) {
    const { key, code } = input;
    const modifiers = this.modifierBits(input.modifiers);
    const named: Record<string, number> = {
      Enter: 13,
      Tab: 9,
      Backspace: 8,
      Escape: 27,
      Delete: 46,
      Home: 36,
      End: 35,
      PageUp: 33,
      PageDown: 34,
      ArrowLeft: 37,
      ArrowUp: 38,
      ArrowRight: 39,
      ArrowDown: 40,
      " ": 32,
    };
    const windowsVirtualKeyCode = Object.hasOwn(named, key)
      ? named[key]
      : /^[a-z0-9]$/i.test(key)
        ? key.toUpperCase().charCodeAt(0)
        : undefined;
    const text = [...key].length === 1 && !(modifiers & 7) ? key : undefined;
    const params = { key, code, modifiers, windowsVirtualKeyCode };
    await this.pressAndRelease(
      "Input.dispatchKeyEvent",
      { ...params, type: text ? "keyDown" : "rawKeyDown", text },
      { ...params, type: "keyUp" },
      operation,
    );
  }

  private async history(
    action: Extract<SurfaceHumanInput, { type: "nav" }>["action"],
    operation: SurfaceOperation,
  ) {
    if (action === "reload") {
      await this.send("Page.reload", undefined, operation);
    } else if (action === "home") {
      await this.navigate("about:blank", operation);
    } else if (action === "back" || action === "forward") {
      const { currentIndex, entries } = await this.send<Navigation>(
        "Page.getNavigationHistory",
        undefined,
        operation,
      );
      const entry = entries[currentIndex + (action === "back" ? -1 : 1)];
      if (entry) await this.send("Page.navigateToHistoryEntry", { entryId: entry.id }, operation);
    } else throw Error("Unsupported browser navigation input");
  }

  async captureFrame(
    profile: SurfaceCaptureProfile,
    signal: AbortSignal,
  ): Promise<CapturedSurfaceFrame> {
    const operation = { signal, check: () => signal.throwIfAborted() };
    const { width, height, pageX, pageY } = await this.viewport(operation);
    let scale = Math.min(1, profile.maxWidth / width);
    for (let attempt = 0; attempt < 2; attempt++) {
      const { data } = await this.send<{ data: string }>(
        "Page.captureScreenshot",
        {
          format: "jpeg",
          quality: profile.quality,
          captureBeyondViewport: true,
          clip: { x: pageX, y: pageY, width, height, scale },
        },
        operation,
      );
      const frame = jpeg(data);
      if (!frame) throw Error("Invalid Chrome screenshot");
      if (frame.width <= profile.maxWidth && frame.data.byteLength <= 254 * 1024)
        return { ...frame, sourceSize: { width, height } };
      scale *= Math.min(
        profile.maxWidth / frame.width,
        Math.sqrt((240 * 1024) / frame.data.byteLength),
      );
    }
    throw Error("Chrome screenshot exceeds the width limit");
  }

  async startScreencast(
    profile: SurfaceCaptureProfile,
    deliver: (frame: CapturedSurfaceFrame) => void,
    signal: AbortSignal,
  ) {
    await this.castEnded;
    signal.throwIfAborted();
    if (!this.active || this.stopCast || profile.watchFps <= 0)
      throw Error("Chrome screencast unavailable");
    const cancel = new AbortController();
    const watching = AbortSignal.any([signal, cancel.signal]);
    let native = false;
    let visualVersion = 0;
    let capturing = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const needsSample = () => !native || this.background;
    const schedule = () => {
      if (!needsSample() || timer || capturing || watching.aborted) return;
      const fps =
        performance.now() - this.lastInputAt < surfaceTakeoverIdleMs
          ? profile.takeoverFps
          : profile.watchFps;
      timer = setTimeout(
        () => {
          timer = undefined;
          void sample();
        },
        Math.ceil(1000 / fps),
      );
      timer.unref();
    };
    const sample = async () => {
      if (watching.aborted || !needsSample()) return;
      const before = visualVersion;
      capturing = true;
      try {
        const frame = await this.captureFrame(profile, watching);
        if (before === visualVersion && !watching.aborted) deliver(frame);
      } catch {
        // A navigation can briefly leave the target without a capturable viewport.
      } finally {
        capturing = false;
        schedule();
      }
    };
    const off = this.cdp.onEvent(({ method, params, sessionId }) => {
      if (sessionId !== this.sessionId || watching.aborted) return;
      if (
        method === "Page.frameNavigated" ||
        (method === "Page.screencastVisibilityChanged" && params?.visible === false)
      ) {
        native = false;
        visualVersion++;
        schedule();
      }
      if (
        method !== "Page.screencastFrame" ||
        typeof params?.data !== "string" ||
        typeof params.sessionId !== "number"
      )
        return;
      void this.send("Page.screencastFrameAck", { sessionId: params.sessionId }).catch(() => {});
      if (this.background) return;
      const frame = jpeg(params.data);
      const viewport = params.metadata as
        { deviceWidth?: number; deviceHeight?: number } | undefined;
      const width = Math.round(viewport?.deviceWidth ?? 0);
      const height = Math.round(viewport?.deviceHeight ?? 0);
      if (frame && frame.width <= profile.maxWidth && frame.data.byteLength <= 254 * 1024) {
        native = true;
        visualVersion++;
        clearTimeout(timer);
        timer = undefined;
        deliver(width > 0 && height > 0 ? { ...frame, sourceSize: { width, height } } : frame);
        schedule();
      }
    });
    const stop = () => {
      if (this.stopCast !== stop) return;
      this.stopCast = undefined;
      off();
      signal.removeEventListener("abort", stop);
      clearTimeout(timer);
      cancel.abort();
      if (this.active) this.castEnded = this.send("Page.stopScreencast").catch(() => {});
    };
    this.stopCast = stop;
    signal.addEventListener("abort", stop, { once: true });
    schedule();
    try {
      await this.send(
        "Page.startScreencast",
        { format: "jpeg", quality: profile.quality, maxWidth: profile.maxWidth, everyNthFrame: 1 },
        { signal: watching, check: () => watching.throwIfAborted() },
      );
    } catch {
      watching.throwIfAborted();
      if (!this.active) throw Error("Chrome disconnected");
    }
  }
}
