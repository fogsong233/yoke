import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it.skipIf(process.platform === "win32")(
  "restores the tool search path for a detached deployment",
  () => {
    const file = new URL("../../scripts/deploy-deferred.sh", import.meta.url);
    const script = readFileSync(file, "utf8");
    const setup = script.split("\n").find((line) => line.startsWith("export PATH="));
    expect(setup).toBeDefined();
    const path = execFileSync(
      "/bin/bash",
      ["-c", `PATH=/original\n${setup}\nprintf '%s' "$PATH"`],
      {
        encoding: "utf8",
      },
    );
    expect(path.split(":")).toEqual([
      `${process.env.HOME}/.pixi/envs/nodejs/bin`,
      `${process.env.HOME}/.pixi/envs/default/bin`,
      `${process.env.HOME}/.pixi/bin`,
      `${process.env.HOME}/.local/bin`,
      `${process.env.HOME}/.cargo/bin`,
      "/usr/local/bin",
      "/usr/bin",
      "/bin",
      "/original",
    ]);
  },
);
