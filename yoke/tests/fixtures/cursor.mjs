export const Cursor = { configure() {} };

function agent(agentId) {
  return {
    agentId,
    async send(input, options) {
      options.onDelta({ update: { type: "text-delta", text: input } });
      const tool = await options.local.customTools.echo.execute(
        { text: input },
        { sessionId: agentId },
      );
      return {
        async wait() {
          return {
            env: process.env.HTTPS_PROXY ?? null,
            bypass: process.env.NO_PROXY ?? null,
            tool,
          };
        },
        async cancel() {},
      };
    },
    async [Symbol.asyncDispose]() {},
  };
}

export const Agent = {
  async create() {
    return agent("new");
  },
  async resume(id) {
    return agent(id);
  },
};
