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
      output: "html",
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
    return canvas.toDataURL().split(",")[1];
  } finally {
    box.remove();
  }
};
