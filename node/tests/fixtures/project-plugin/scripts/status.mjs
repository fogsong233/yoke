console.log(
  JSON.stringify({
    text: "All systems operational",
    ui: {
      kind: "ui",
      tree: { id: "status", type: "kv", items: [{ label: "Service", value: "up" }] },
    },
  }),
);
