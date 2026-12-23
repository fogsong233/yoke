// Only typeset data. No app bridge, navigation, remote fonts or trusted TeX commands.
window.typeset = async (tex, displayMode) => {
  const box = document.createElement("div");
  box.setAttribute(
    "style",
    "display:inline-block;white-space:nowrap;font:32px serif;padding:4px;color:black",
  );
  document.body.append(box);
  try {
    // Mirror mdSource.textMode without modifying the selectable TeX in Compose.
    tex = tex.replace(/\\(?:text(?:rm|bf|it|tt|sf|normal)?|mbox)\s*\{[^{}]*\}/g, (part) =>
      part.replace(/(^|[^\\])_/g, "$1\\_"),
    );
    katex.render(tex, box, {
      displayMode,
      output: "htmlAndMathml",
      trust: false,
      maxExpand: 500,
      maxSize: 20,
      strict: "ignore",
    });
    if (displayMode) box.firstChild.style.margin = "0";
    box.getBoundingClientRect();
    await document.fonts.ready;
    const w = box.offsetWidth,
      h = box.offsetHeight;
    if (!w || !h || w > 4096 || h > 1024 || w * h > 1500000) throw Error("Formula too large");
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="' +
      w +
      '" height="' +
      h +
      '"><foreignObject width="100%" height="100%"><div xmlns="http://www.w3.org/1999/xhtml"><style>' +
      document.querySelector("style").textContent +
      "</style>" +
      new XMLSerializer().serializeToString(box) +
      "</div></foreignObject></svg>";
    const img = new Image();
    img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(img, 0, 0);
    if (!ctx.getImageData(0, 0, w, h).data.some((v, i) => i % 4 === 3 && v))
      throw Error("Empty formula");
    // Derive selection stops from the same glyphs that produced the bitmap.
    const root = box.querySelector(".katex-html");
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    const origin = box.getBoundingClientRect().left;
    let label = "",
      last = 0,
      stacked = false;
    const ends = [];
    for (let node; (node = walker.nextNode());) {
      let i = 0;
      for (const ch of node.data) {
        const start = i;
        i += ch.length;
        if (/[\u200b\u2061-\u2064\ufeff]/.test(ch)) continue;
        range.setStart(node, start);
        range.setEnd(node, i);
        const rect = range.getBoundingClientRect();
        if (!rect.width) continue;
        const x = rect.right - origin;
        if (x <= last) stacked = true;
        const script = node.parentElement.closest(".msupsub");
        const digit = script && ch >= "0" && ch <= "9";
        const upper = rect.top < (script?.getBoundingClientRect().top ?? 0);
        label += digit
          ? (upper
              ? "\u2070\u00b9\u00b2\u00b3\u2074\u2075\u2076\u2077\u2078\u2079"
              : "\u2080\u2081\u2082\u2083\u2084\u2085\u2086\u2087\u2088\u2089")[Number(ch)]
          : ch;
        ends.push(x / w);
        last = x;
      }
    }
    // A native text selection is linear. Preserve the logical order of stacked
    // expressions instead of interleaving numerator and denominator by x.
    if (stacked || !label || root.querySelector("svg,.mfrac,.sqrt,.mtable")) {
      const linear = (el) => {
        const parts = Array.from(el.children, linear);
        switch (el.localName) {
          case "annotation":
            return "";
          case "mfrac":
            return "(" + parts[0] + ")/(" + parts[1] + ")";
          case "msqrt":
            return "\u221a(" + parts.join("") + ")";
          case "mroot":
            return "root(" + parts[1] + "," + parts[0] + ")";
          case "msup":
            return parts[0] + "^(" + parts[1] + ")";
          case "msub":
            return parts[0] + "_(" + parts[1] + ")";
          case "mtr":
            return parts.join(" ");
          case "mtable":
            return parts.join("; ");
          default:
            return parts.length ? parts.join("") : el.textContent;
        }
      };
      label = linear(box.querySelector("math")).replace(/[\u200b\u2061-\u2064\ufeff]/g, "");
      ends.length = 0;
    }
    return { png: canvas.toDataURL().split(",")[1], label, ends };
  } finally {
    box.remove();
  }
};
