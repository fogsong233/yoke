import { expect, it } from "vitest";
import { collectSnapshot, trimmedHtml } from "../src/dev/debugSnapshot";

it("records chat, Explorer and stage geometry while trimming the transcript and settings", () => {
  document.body.innerHTML = `
    <div id="root"><div class="workspace-shell" style="--explorer-width:260px">
      <aside class="explorer-sidebar"></aside>
      <main class="shell-panes">
        <div class="yoke-stream-scroll"><div data-transcript-list>
          <article>first</article><article>second</article><article>third</article><article>fourth</article>
        </div></div>
        <nav class="yoke-turn-rail"><button title="fourth">More</button></nav>
        <form class="yoke-composer"><textarea></textarea></form>
        <section class="content-stage"><header class="stage-tabbar"></header></section>
      </main>
    </div></div>
    <div class="settings-dialog">private settings</div>`;
  const { elements, html, viewport, cssVars } = collectSnapshot();
  expect(elements.map((element) => element.selector)).toEqual(
    expect.arrayContaining([
      ".workspace-shell",
      ".explorer-sidebar",
      ".yoke-stream-scroll",
      ".yoke-composer textarea",
      ".content-stage",
      ".stage-tabbar",
      "[data-transcript-list] > :last-child",
    ]),
  );
  expect(html).toContain("third");
  expect(html).not.toMatch(/fourth|private settings/);
  expect(trimmedHtml(2)).not.toContain("third");
  expect(document.querySelectorAll("[data-transcript-list] article")).toHaveLength(4);
  expect(viewport.inner).toBe(window.innerHeight);
  expect(cssVars["--explorer-width"]).toBe("260px");
  document.body.replaceChildren();
});
