import { iceProvider } from "agent-team-wire/transport/ice";
export { Center } from "./worker";

export default {
  async fetch(request: Request) {
    if (request.method !== "POST") return new Response(null, { status: 405 });
    const original = globalThis.fetch;
    try {
      globalThis.fetch = (input, init) => {
        const req = new Request(input, init);
        if (req.redirect !== "error" || req.headers.get("Authorization") !== "Bearer test-token")
          throw Error("Expected a non-redirectable credential request");
        return Promise.resolve(
          Response.json({
            iceServers: [
              { urls: ["turn:relay.invalid:3478"], username: "test", credential: "ttl" },
            ],
          }),
        );
      };
      const ice = iceProvider({ TURN_KEY_ID: "test-id", TURN_KEY_API_TOKEN: "test-token" });
      return Response.json(await ice("relay"));
    } finally {
      globalThis.fetch = original;
    }
  },
};
