import { expect, it } from "vitest";
import { collectSnapshot, trimmedHtml } from "../src/dev/debugSnapshot";

it("records chat, sidebar and groups geometry while trimming the transcript and settings", () => {
  document.body.innerHTML = `
    <div id="root"><div class="studio" style="--dock-width:260px">
      <aside class="studio-dock"></aside>
      <main class="studio-body">
        <div class="yoke-stream-scroll"><div data-transcript-list>
          <article>first</article><article>second</article><article>third</article><article>fourth</article>
        </div></div>
        <nav class="yoke-turn-rail"><button title="fourth">More</button></nav>
        <form class="yoke-composer"><textarea></textarea></form>
        <section class="canvas-group"><header class="canvas-bar"></header></section>
      </main>
    </div></div>
    <div class="settings-dialog">private settings</div>`;
  const { elements, html, viewport, cssVars } = collectSnapshot();
  expect(elements.map((element) => element.selector)).toEqual(
    expect.arrayContaining([
      ".studio",
      ".studio-dock",
      ".yoke-stream-scroll",
      ".yoke-composer textarea",
      ".canvas-group",
      ".canvas-bar",
      "[data-transcript-list] > :last-child",
    ]),
  );
  expect(html).toContain("third");
  expect(html).not.toMatch(/fourth|private settings/);
  expect(trimmedHtml(2)).not.toContain("third");
  expect(document.querySelectorAll("[data-transcript-list] article")).toHaveLength(4);
  expect(viewport.inner).toBe(window.innerHeight);
  expect(cssVars["--dock-width"]).toBe("260px");
  document.body.replaceChildren();
});
