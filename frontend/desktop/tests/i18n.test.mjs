// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { chooseLanguage, errorText, locale, t, translatePage } from "../ui/i18n";
import { en, zhCN } from "../ui/messages";

it("matches the keys and placeholders in both languages, including the native command errors", () => {
  const parameters = (value) => [...value.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
  expect(Object.keys(zhCN).sort()).toEqual(Object.keys(en).sort());
  for (const key of Object.keys(en))
    expect(parameters(zhCN[key]), key).toEqual(parameters(en[key]));
  const rust = readFileSync("src-tauri/src/ui_error.rs", "utf8");
  for (const [, first, rest] of rust.matchAll(/^\s{4}([A-Z])(\w+),$/gm)) {
    expect(en[first.toLowerCase() + rest]).toBeTruthy();
  }
});

it("renders the data picker, pairing form and tray controls in the selected language", () => {
  const doc = new DOMParser().parseFromString(readFileSync("ui/index.html", "utf8"), "text/html");
  const key = vi.spyOn(navigator, "language", "get").mockReturnValue("zh-TW");
  try {
    chooseLanguage("system");
    expect(locale()).toBe("zh-CN");
    translatePage(doc);
    expect(doc.documentElement.lang).toBe("zh-CN");
    expect(doc.getElementById("create").textContent).toBe("在此创建配置");
    expect(doc.getElementById("paste").placeholder).toBe("粘贴完整配对码");
    expect(doc.getElementById("studio").textContent).toBe("打开 Studio");
    expect(errorText("invalidOrigin")).toBe("中心地址无效。");
    chooseLanguage("en");
    translatePage(doc);
    expect(doc.documentElement.lang).toBe("en");
    expect(doc.getElementById("create").textContent).toBe("Create configuration here");
    expect(doc.getElementById("paste").placeholder).toBe("Paste the full pairing code");
    expect(t("dataPath", { path: "D:\\Yoke Data" })).toBe("Data directory  D:\\Yoke Data");
    for (const node of doc.querySelectorAll("[data-text], [data-placeholder]")) {
      if (node.dataset.text) expect(node.textContent, node.dataset.text).toBeTruthy();
      if (node.dataset.placeholder) expect(node.placeholder, node.dataset.placeholder).toBeTruthy();
    }
  } finally {
    key.mockRestore();
    chooseLanguage("system");
    window.localStorage?.clear();
  }
});
