import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./fonts/sarasa-mono-sc/regular/result.css";
import "./fonts/sarasa-mono-sc/bold/result.css";
import "./fonts/sarasa-mono-sc/italic/result.css";
import "./fonts/sarasa-mono-sc/bold-italic/result.css";
import { startLanguage } from "./i18n";
import { startColorMode } from "./ui/colorMode";

startColorMode();
startLanguage();
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
