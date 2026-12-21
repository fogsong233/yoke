export const installFiles = new Set([
  "/manifest.webmanifest",
  "/yoke-icon.svg",
  "/yoke-mark-dark.svg",
  "/yoke-mark-light.svg",
  "/icons/apple-touch-icon.png",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/icon-maskable-512.png",
]);

export const loginHead = `<link rel="manifest" href="manifest.webmanifest">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<meta name="apple-mobile-web-app-title" content="Yoke">
<link rel="apple-touch-icon" href="icons/apple-touch-icon.png">
<link rel="icon" type="image/svg+xml" href="yoke-icon.svg">
<style>
:root{color-scheme:light dark;--page:#f3f3f3;--surface:#fff;--ink:#101010;--line:#767676;--error:#a12830}
@media(prefers-color-scheme:dark){:root{--page:#000;--surface:#101010;--ink:#fff;--line:#999;--error:#ffa7a7}}
*{box-sizing:border-box}
body{margin:0;display:grid;place-items:center;min-height:100vh;min-height:100dvh;background:var(--page);color:var(--ink);font:16px system-ui,sans-serif}
form{display:grid;gap:16px;width:min(90vw,360px);background:var(--surface);border:1px solid var(--line);border-radius:16px;padding:28px}
h1{display:flex;align-items:center;gap:10px;font-size:24px;margin:0 0 6px}
h1 img{display:block;width:34px;height:26px;object-fit:contain}
label{display:grid;gap:6px;font-size:14px}
input,button{width:100%;font:inherit;border:1px solid var(--line);border-radius:8px;padding:10px}
input{background:var(--surface);color:inherit}
button{background:var(--ink);color:var(--surface);border-color:transparent;font-weight:600;cursor:pointer}
:focus-visible{outline:2px solid var(--ink);outline-offset:2px}
[role="alert"]{color:var(--error);margin:0}
</style>`;

export const loginBrand = `<h1><picture>
<source media="(prefers-color-scheme: dark)" srcset="yoke-mark-dark.svg">
<img src="yoke-mark-light.svg" alt="">
</picture>Yoke</h1>`;
