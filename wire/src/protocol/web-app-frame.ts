export const webAppFramePath = "/yoke-plugin/frame.html";
export const webAppFrameHeaders = {
  "Connection-Allowlist": "()",
  "Content-Security-Policy": "sandbox allow-scripts; frame-src 'none'",
  "X-DNS-Prefetch-Control": "off",
  "Cache-Control": "private, no-store",
};
