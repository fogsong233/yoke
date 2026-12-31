import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  test: {
    environment: "jsdom",
    // Required for @testing-library/react's automatic DOM cleanup between tests.
    globals: true,
    setupFiles: ["./tests/setup.ts"],
    include: ["tests/**/*.test.{ts,tsx}"],
    // Load the CSS checked through computed styles and raw source here.
    // Edge and Firefox load the full bundle for layout and contrast checks.
    css: {
      include: [
        /(?:project\/board|ui\/(?:design|surface|YokeLogo))\.css/,
        /(?:devices\/device-picker|plugin\/plugin|panels\/previews|usage\/usage)\.css/,
        /(?:ui\/dialogs|workspace\/settings|chat\/stream|studio\/studio|layout\/canvas)\.css/,
        /sarasa-mono-sc\/[\w-]+\/result\.css/,
      ],
    },
  },
});
