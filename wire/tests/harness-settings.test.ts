import { expect, it } from "vitest";
import { harnessConfigs, harnessRequest, harnessSettings } from "../src/protocol/harness";
import fixture from "./harness-settings.json";

it("validates settings shared with Android and keeps a masked proxy distinct from direct mode", () => {
  const parsed = harnessSettings.parse(fixture.harnesses);
  expect(parsed.entries[0].config.proxy).toBe(true);
  expect(parsed.entries[0].envKeys).toEqual(["EXISTING_TOKEN"]);
  expect(parsed.entries[1].status).toMatchObject({
    code: "missing_sdk",
    canInstall: true,
    installState: "installing",
  });
  expect(
    harnessRequest.safeParse({
      harness: {
        action: "save",
        id: "sample",
        version: fixture.version,
        config: parsed.entries[0].config,
      },
    }).success,
  ).toBe(false);
});

it("accepts structured ACP arguments and protects alias and path boundaries", () => {
  const custom = {
    driver: "acp",
    executable: "C:\\Programs\\Sample\\sample.exe",
    args: ["two words", ""],
    models: [{ id: "model" }],
  };
  expect(harnessConfigs.parse({ sample: custom })).toEqual({ sample: custom });
  for (const input of [
    { sample: { ...custom, executable: "./relative" } },
    { constructor: custom },
    { cursor: custom },
    { sample: { ...custom, mode: "managed" } },
    { sample: { ...custom, models: [{ id: "model" }, { id: "model" }] } },
  ])
    expect(harnessConfigs.safeParse(input).success).toBe(false);
});
