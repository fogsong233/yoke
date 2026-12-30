import { afterEach, expect, it, vi } from "vitest";
import { legacyPeerTransfer } from "../src/transport/peer-transfer";
import { responseFailure } from "../src/transport/peer-http";
import { recoverRoute } from "agent-team-wire/transfer/routing";
import { CENTER, STOP } from "agent-team-wire/kernel/bindings";

afterEach(() => {
  vi.unstubAllGlobals();
});

it.each([502, 503, 504])("tries TURN once after an empty HTTP %i offer", async (status) => {
  const routes: string[] = [];
  vi.stubGlobal("fetch", (_url: string, init: { body: string }) => {
    const { route } = JSON.parse(init.body) as { route: string };
    routes.push(route);
    return Promise.resolve(
      route === "direct"
        ? new Response(null, { status })
        : Response.json({ code: "denied" }, { status }),
    );
  });
  const peer = legacyPeerTransfer("/api/transfer", "file", new AbortController().signal, vi.fn());
  try {
    await expect(peer.read(0, 1)).rejects.toMatchObject({ code: "denied" });
    expect(routes).toEqual(["direct", "relay"]);
  } finally {
    peer.close();
  }
});

it("keeps the HTTP status when reading a gateway response fails", async () => {
  for (const status of [401, 403, 409, 410, 502, 503, 504]) {
    const broken = new ReadableStream({
      start(controller) {
        controller.error(new TypeError("Interrupted body"));
      },
    });
    const failure = await responseFailure(new Response(broken, { status }));
    expect(recoverRoute(failure, true)).toBe(status >= 502 ? CENTER : STOP);
  }
});

it("does not mistake invalid or unrecognised bodies for an empty error", async () => {
  for (const text of ["null", "invalid", "{}", '{"code":"unknown"}']) {
    const failure = await responseFailure(new Response(text, { status: 502 }));
    expect(recoverRoute(failure, true)).toBe(STOP);
  }
});
