import { describe, expect, it } from "vitest";
import main from "../src/main.tsx?raw";
import css from "../src/ui/neutral.css?raw";

describe("the bundled font", () => {
  const sheets = import.meta.glob<string>("../src/fonts/sarasa-mono-sc/*/result.css", {
    query: "?raw",
    import: "default",
    eager: true,
  });
  const slices = new Set(Object.keys(import.meta.glob("../src/fonts/sarasa-mono-sc/*/*.woff2")));

  it("is loaded in all four faces, sliced by character, and available in the monospace stack", () => {
    // Every face real: none faked by slanting or smearing another.
    for (const [dir, weight, style] of [
      ["regular", 400, "normal"],
      ["bold", 700, "normal"],
      ["italic", 400, "italic"],
      ["bold-italic", 700, "italic"],
    ] as const) {
      const sheet = `fonts/sarasa-mono-sc/${dir}/result.css`;
      expect(main).toContain(`import "./${sheet}";`);
      expect(main.indexOf(sheet)).toBeLessThan(main.indexOf("\nstartColorMode()"));
      const faces = sheets[`../src/${sheet}`].match(/@font-face\{[^}]*\}/g)!;
      expect(faces.length).toBeGreaterThan(50);
      for (const f of faces) {
        expect(f).toContain('font-family:"Sarasa Mono SC"');
        expect(f).toContain(`font-weight:${weight}`);
        expect(f).toContain(`font-style:${style}`);
        const slice = /url\("\.\/([0-9a-f]+\.woff2)"\)/.exec(f)![1];
        expect(slices.has(`../src/fonts/sarasa-mono-sc/${dir}/${slice}`)).toBe(true);
      }
    }
    expect(css).toMatch(/--font-mono:[^;]+"Sarasa Mono SC"/);
  });
});
