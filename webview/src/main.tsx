import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./fonts/sarasa-mono-sc/regular/result.css";
import "./fonts/sarasa-mono-sc/bold/result.css";
import "./fonts/sarasa-mono-sc/italic/result.css";
import "./fonts/sarasa-mono-sc/bold-italic/result.css";
import "./styles.css";
import "./bloom/palettes.css";
import "./bloom/styles.css";
import "./bloom/agents.css";
import "./bloom/panels.css";
import "./bloom/drawer.css";
import "./bloom/desktop.css";
import { startAppearance } from "./appearance";

startAppearance();
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
