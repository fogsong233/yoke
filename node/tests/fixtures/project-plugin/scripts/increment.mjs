import { readFileSync } from "node:fs";

const input = JSON.parse(readFileSync(0, "utf8"));
const counter = input.widget.tree.children.find((node) => node.id === "counter");
const updated = { ...counter, items: [{ label: "Count", value: counter.items[0].value + 1 }] };
console.log(JSON.stringify({ operations: [{ op: "replace", nodeId: "counter", node: updated }] }));
