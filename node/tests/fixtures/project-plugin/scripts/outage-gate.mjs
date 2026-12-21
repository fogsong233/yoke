import { readFileSync } from "node:fs";

const { source } = JSON.parse(readFileSync(0, "utf8"));
const down = source?.status === "down";
console.log(
  JSON.stringify(
    down
      ? { trigger: true, summary: "Service probe is down", payload: { probe: source.probe } }
      : { trigger: false },
  ),
);
