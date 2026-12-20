import { beforeEach } from "vitest";
beforeEach(() => {
  window.history.replaceState(null, "", window.location.pathname + window.location.search);
});
