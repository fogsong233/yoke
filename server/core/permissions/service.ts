import { z } from "zod";
import {
  permissionRequest,
  matchesPermissionScope,
  type PermissionAction,
  type PermissionEntry,
  type PermissionsState,
} from "yoke-wire/protocol/permissions";
import { permissionMode, policySchema, updatePolicy, type PermissionPolicy } from "./policy";

export interface PermissionSubject {
  workspaceId: string;
  agentId: string;
  agentName: string;
  hostId: string;
  projectId?: string;
  action: PermissionAction;
  target: string;
  valid: () => boolean;
}
interface Access {
  entry: PermissionEntry;
  subject: PermissionSubject;
  timer: ReturnType<typeof setTimeout>;
  cancel: () => void;
  decide?: (duration: number) => void;
  reusable?: boolean;
}
const denied = () => Error("Agent permission denied, expired or revoked.");

export class Permissions {
  private policy: PermissionPolicy;
  private readonly entries = new Map<string, Access>();
  private readonly prompts = new Map<PermissionSubject, () => void>();
  private readonly observers = new Map<() => boolean, () => void>();
  private closed = false;
  constructor(
    private readonly storage: {
      load: () => unknown;
      save: (policy: PermissionPolicy) => void;
      changed: (state: PermissionsState) => void;
    },
  ) {
    this.policy = policySchema.parse(storage.load() ?? { revision: 0, rules: [] });
  }
  private state(): PermissionsState {
    const active: PermissionEntry[] = [],
      pending: PermissionEntry[] = [];
    for (const { entry, decide } of this.entries.values()) (decide ? pending : active).push(entry);
    return { type: "permissions_state", ...this.policy, active, pending };
  }
  private publish() {
    if (!this.closed) this.storage.changed(this.state());
  }
  assertAllowed(s: PermissionSubject) {
    if (!this.permitted(s)) throw denied();
  }
  permitted(s: PermissionSubject) {
    return !this.closed && permissionMode(this.policy, s) !== "deny" && s.valid();
  }
  private revoke(id: string) {
    const current = this.entries.get(id);
    if (!current) return;
    this.entries.delete(id);
    clearTimeout(current.timer);
    current.cancel();
  }
  private add(
    s: PermissionSubject,
    expiresAt: number,
    cancel: () => void,
    decide?: Access["decide"],
    reusable = false,
  ) {
    if (this.closed || this.entries.size >= 256 || expiresAt <= Date.now()) throw denied();
    const id = crypto.randomUUID();
    const { workspaceId, agentId, agentName, hostId, action, target } = s;
    const entry = { id, workspaceId, agentId, agentName, hostId, action, target, expiresAt };
    const timer = setTimeout(() => {
      this.revoke(id);
      this.revalidateObservers();
      this.publish();
    }, expiresAt - Date.now());
    timer.unref?.();
    this.entries.set(id, { subject: s, entry, timer, cancel, decide, reusable });
    return id;
  }
  private valid(access: Access) {
    return (
      !this.closed &&
      Date.now() < access.entry.expiresAt &&
      access.subject.valid() &&
      permissionMode(this.policy, access.subject) !== "deny"
    );
  }
  revalidate() {
    for (const [s, cancel] of this.prompts) if (!this.permitted(s)) cancel();
    let changed = false;
    for (const [id, access] of this.entries)
      if (!this.valid(access)) {
        this.revoke(id);
        changed = true;
      }
    if (changed) this.publish();
    this.revalidateObservers();
  }
  private revalidateObservers() {
    for (const [valid, stop] of this.observers) if (!valid()) stop();
  }
  observe(valid: () => boolean, stop: () => void) {
    this.observers.set(valid, stop);
    return () => this.observers.delete(valid);
  }
  // A prompt on the phone is not an approved grant. It must still stop on Revoke all.
  prompt(s: PermissionSubject, cancel: () => void) {
    this.assertAllowed(s);
    this.prompts.set(s, cancel);
    return () => {
      this.prompts.delete(s);
    };
  }
  private revokeAll() {
    for (const cancel of [...this.prompts.values()]) cancel();
    for (const id of [...this.entries.keys()]) this.revoke(id);
    for (const stop of [...this.observers.values()]) stop();
  }
  // Register a user-initiated grant without replacing the device's consent or the role check.
  track(s: PermissionSubject, expiresAt: number, stop: () => void) {
    this.assertAllowed(s);
    const id = this.add(s, expiresAt, stop);
    this.publish();
    return () => {
      const current = this.entries.get(id);
      if (!current) return;
      clearTimeout(current.timer);
      this.entries.delete(id);
      this.publish();
    };
  }
  // No permission here can make a tool appear for a role that never had it.
  async authorize(s: PermissionSubject, signal?: AbortSignal): Promise<() => boolean> {
    this.assertAllowed(s);
    signal?.throwIfAborted();
    const version = this.policy.revision;
    const base = () => !this.closed && s.valid() && version === this.policy.revision;
    if (permissionMode(this.policy, s) === "default") return base;
    this.revalidate();
    const allowed = (token: string) => () => {
      const access = this.entries.get(token);
      return !!access && base() && this.valid(access);
    };
    for (const [id, a] of this.entries) {
      const e = a.entry;
      if (
        a.reusable &&
        e.hostId === s.hostId &&
        e.workspaceId === s.workspaceId &&
        e.agentId === s.agentId &&
        e.action === s.action &&
        e.target === s.target &&
        a.subject.projectId === s.projectId
      )
        return allowed(id);
    }
    let cancel: (() => void) | undefined;
    return new Promise<() => boolean>((resolve, reject) => {
      const id = this.add(
        s,
        Date.now() + 45000,
        () => reject(denied()),
        (duration) => {
          if (signal?.aborted || !base()) {
            reject(denied());
            return;
          }
          if (!duration) {
            resolve(base);
            return;
          }
          try {
            const token = this.add(s, Date.now() + duration, () => {}, undefined, true);
            resolve(allowed(token));
          } catch (e) {
            reject(e instanceof Error ? e : denied());
          }
        },
      );
      cancel = () => {
        this.revoke(id);
        this.publish();
      };
      signal?.addEventListener("abort", cancel, { once: true });
      this.publish();
    }).finally(() => {
      if (cancel) signal?.removeEventListener("abort", cancel);
    });
  }
  route(raw: unknown, reply: (body: unknown) => void, authorized: () => boolean) {
    if (
      !raw ||
      typeof raw !== "object" ||
      !("type" in raw) ||
      typeof raw.type !== "string" ||
      !raw.type.startsWith("permissions_")
    )
      return false;
    try {
      if (!authorized() || this.closed) throw denied();
      const msg = permissionRequest.parse(raw);
      this.revalidate();
      switch (msg.type) {
        case "permissions_list":
          reply(this.state());
          return true;
        case "permissions_set": {
          const next = updatePolicy(this.policy, msg.revision, msg.rule);
          this.storage.save(next);
          this.policy = next;
          for (const [s, cancel] of this.prompts) if (!this.permitted(s)) cancel();
          for (const [id, a] of this.entries)
            if (
              a.decide ||
              !this.valid(a) ||
              (a.reusable && matchesPermissionScope(msg.rule, a.subject))
            )
              this.revoke(id);
          break;
        }
        case "permissions_decide": {
          const a = this.entries.get(msg.id);
          if (!a?.decide || !this.valid(a)) throw denied();
          if (msg.decision === "deny") this.revoke(msg.id);
          else {
            clearTimeout(a.timer);
            this.entries.delete(msg.id);
            a.decide(msg.decision === "15m" ? 900000 : 0);
          }
          break;
        }
        case "permissions_revoke":
          if (msg.id === "all") this.revokeAll();
          else this.revoke(msg.id);
      }
      this.revalidateObservers();
      this.publish();
    } catch (e) {
      reply({
        type: "permissions_error",
        message:
          e instanceof Error && !(e instanceof z.ZodError)
            ? e.message
            : "Invalid permission request.",
      });
      if (authorized() && !this.closed) reply(this.state());
    }
    return true;
  }
  close() {
    this.closed = true;
    this.revokeAll();
  }
}
