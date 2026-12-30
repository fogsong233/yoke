import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { DeviceSurfaces } from "../../src/surface/devices";
import { chromeExecutable } from "../../src/browser/driver";
import { restrictDirectory } from "../../../server/local/platform/private-files";

const available = (() => {
  try {
    return !!chromeExecutable() && process.getuid?.() !== 0;
  } catch {
    return false;
  }
})();

it.skipIf(!available)(
  "keeps a managed browser alive across agent and human handoffs in an isolated profile",
  async () => {
    const base = mkdtempSync(join(tmpdir(), "yoke-managed-browser-"));
    const lifetime = new AbortController();
    const target = { hostId: "desk", surfaceId: "browser:demo" };
    const registered: string[] = [];
    const receipts: { inputSeq: number; status: string }[] = [];
    const device = new DeviceSurfaces(
      base,
      target.hostId,
      { enabled: true, mode: "isolated", profiles: ["demo", "demo"] },
      lifetime.signal,
      (message) => {
        if (message.type === "surface_register")
          registered.push((message.surface as { id: string }).id);
        if (message.type === "surface_input_receipt")
          receipts.push({
            inputSeq: message.inputSeq as number,
            status: message.status as string,
          });
      },
      restrictDirectory,
    );
    const server = createServer((_req, res) => {
      res.setHeader("Content-Type", "text/html");
      res.end(
        '<title>Handoff</title><input aria-label="Value"><button onclick="document.title=document.querySelector(\'input\').value">Save</button>',
      );
    });
    const grant = async (holder: string) => {
      const grantedAt = Date.now();
      const lease = {
        leaseId: crypto.randomUUID(),
        holder,
        grantedAt,
        expiresAt: grantedAt + 30000,
      };
      await device.handle({ ...target, type: "surface_lease_grant", holder, ttlMs: 30000, lease });
      return lease.leaseId;
    };
    const revoke = (leaseId: string) =>
      device.handle({ ...target, type: "surface_lease_revoke", leaseId, reason: "handoff" });
    type View = {
      title: string;
      image?: string;
      mime?: string;
      elements: { name: string; ref: string }[];
    };
    try {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string") throw Error("Expected loopback");
      device.announce();
      expect(registered).toEqual(["browser:default", "browser:demo"]);
      const human = await grant("human");
      await device.handle({
        ...target,
        type: "surface_human_input",
        inputSeq: 1,
        leaseId: human,
        input: { type: "navigate", url: "http://127.0.0.1:" + address.port },
      });
      expect(receipts).toContainEqual({ inputSeq: 1, status: "applied" });
      await revoke(human);
      const leaseId = await grant("ai");
      const act = async (operation: object) =>
        device.handle({ ...target, type: "surface_agent", leaseId, operation });
      const view = async (screenshot = false) =>
        (await act({ type: "observe", screenshot })) as View;
      await vi.waitFor(async () => expect((await view()).title).toBe("Handoff"), { timeout: 5000 });
      const initial = await view(true);
      expect(initial.mime).toBe("image/jpeg");
      expect(Buffer.from(initial.image!, "base64").length).toBeGreaterThan(100);
      const ref = (page: View, name: string) =>
        page.elements.find((item) => item.name === name)!.ref;
      await act({ type: "fill", ref: ref(initial, "Value"), text: "Kept" });
      await device.handle({ ...target, type: "surface_unwatch" });
      await act({ type: "activate", ref: ref(await view(), "Save") });
      await vi.waitFor(async () => expect((await view()).title).toBe("Kept"));
      await revoke(leaseId);
      await grant("human");
      await expect(view()).rejects.toThrow();
    } finally {
      device.close();
      lifetime.abort();
      server.closeAllConnections();
      server.close();
      await vi.waitFor(() => rmSync(base, { recursive: true, force: true }), {
        timeout: 4000,
        interval: 150,
      });
    }
  },
  45000,
);
