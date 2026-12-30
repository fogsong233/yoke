// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { afterEach, expect, it, vi } from "vitest";
import { setLanguage, startLanguage, t } from "../src/i18n";
import { en, zhCN } from "../src/i18n/messages";
import { DownloadAction } from "../src/transfer/FileTransfer";
import { SettingsDialog } from "../src/workspace/SettingsDialog";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  document.documentElement.removeAttribute("lang");
});

it("covers every English message and exactly matches its interpolation fields", () => {
  const parameters = (value: string) =>
    [...value.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
  const keys = Object.keys(en) as (keyof typeof en)[];
  expect(Object.keys(zhCN).sort()).toEqual([...keys].sort());
  for (const key of keys) expect(parameters(zhCN[key]), key).toEqual(parameters(en[key]));
});

it("follows the system language and switches the open settings and file controls in place", () => {
  const system = vi.spyOn(navigator, "language", "get").mockReturnValue("zh-TW");
  const stop = startLanguage();
  try {
    render(
      <>
        <SettingsDialog
          models={[]}
          centerSettings={false}
          selectedTab="Appearance"
          onClose={() => {}}
        />
        <DownloadAction onClick={() => {}} />
      </>,
    );
    expect(document.documentElement.lang).toBe("zh-CN");
    expect(screen.getByRole("button", { name: "下载" })).toBeTruthy();
    fireEvent.change(screen.getByRole("combobox", { name: "语言" }), { target: { value: "en" } });
    expect(screen.getByRole("button", { name: "Appearance" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Download" })).toBeTruthy();
    expect(localStorage.getItem("yoke.language")).toBe("en");
    expect(t("openParameter", { arg1: "report.pdf" })).toBe("Open report.pdf");
    system.mockReturnValue("en-US");
    act(() => {
      setLanguage("system");
    });
    system.mockReturnValue("zh-CN");
    act(() => {
      window.dispatchEvent(new Event("languagechange"));
    });
    expect(screen.getByRole("button", { name: "外观" })).toBeTruthy();
  } finally {
    stop();
  }
});

it("keeps literal product names, units, shortcuts and paths separate from Studio copy", () => {
  const src = "src";
  const nonCopy = new Set([
    "1:1",
    "android-phone",
    "C",
    "CPU",
    "config.toml",
    "Ctrl K",
    "Enter",
    "Esc",
    "H",
    "L",
    "node.shares",
    "PR",
    "RAM",
    "SHA-256",
    "VS Code",
    "WebRTC / TURN",
  ]);
  const textProps = new Set([
    "alt",
    "aria-label",
    "caption",
    "description",
    "heading",
    "hint",
    "label",
    "placeholder",
    "title",
    "tooltip",
  ]);
  const unexpected: string[] = [];
  for (const entry of readdirSync(src, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".tsx")) continue;
    const file = join(entry.parentPath, entry.name);
    const ast = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
    const check = (value: string, position: number) => {
      if (
        !/\p{L}/u.test(value) ||
        /^(?:[a-z]+:\/\/|~\/|\/s$|Ctrl\+)/u.test(value) ||
        nonCopy.has(value)
      )
        return;
      unexpected.push(
        `${entry.name}:${ast.getLineAndCharacterOfPosition(position).line + 1} ${value}`,
      );
    };
    function visit(node: ts.Node) {
      if (ts.isJsxText(node)) check(node.getFullText().trim(), node.getStart());
      if (ts.isJsxAttribute(node) && textProps.has(node.name.getText())) {
        const value = node.initializer;
        if (value && ts.isStringLiteral(value)) check(value.text, value.getStart());
      }
      ts.forEachChild(node, visit);
    }
    visit(ast);
  }
  expect(unexpected).toEqual([]);
});
