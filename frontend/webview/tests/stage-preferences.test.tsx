import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  readDefaultSide,
  setDefaultSide,
  usePaneSizes,
  useStageSide,
} from "../src/shell/layoutState";
import { setColorMode, startColorMode } from "../src/ui/colorMode";

beforeEach(() => localStorage.clear());
afterEach(() => {
  delete document.documentElement.dataset.theme;
  localStorage.clear();
});

describe("Web appearance and stage preferences", () => {
  it("migrates saved color modes and writes the neutral preference", () => {
    localStorage.setItem("agent-team.appearance", JSON.stringify({ theme: "bloom", night: false }));
    const stop = startColorMode();
    expect(document.documentElement.dataset.theme).toBe("light");
    setColorMode("dark");
    expect(JSON.parse(localStorage.getItem("agent-team.appearance")!)).toEqual({ theme: "dark" });
    expect(document.documentElement.dataset.theme).toBe("dark");
    stop();
  });

  it("inherits the default once, remembers swaps by conversation, and restores on reload", () => {
    const { result, rerender, unmount } = renderHook(({ id }) => useStageSide(id), {
      initialProps: { id: "one" },
    });
    expect(result.current.side).toBe("right");
    act(() => result.current.swap());
    expect(result.current.side).toBe("left");
    expect(readDefaultSide()).toBe("right");

    rerender({ id: "two" });
    expect(result.current.side).toBe("right");
    setDefaultSide("left");
    rerender({ id: "three" });
    expect(result.current.side).toBe("left");
    rerender({ id: "two" });
    expect(result.current.side).toBe("right");
    unmount();
    expect(renderHook(() => useStageSide("one")).result.current.side).toBe("left");
    expect(renderHook(() => useStageSide("two")).result.current.side).toBe("right");
  });

  it("keeps resize previews reversible and persists the final dimensions", () => {
    const { result, unmount } = renderHook(usePaneSizes);
    act(() => result.current.sidebar.change(310));
    expect(result.current.sidebar.value).toBe(310);
    act(() => result.current.sidebar.change(undefined));
    expect(result.current.sidebar.value).toBe(260);
    act(() => {
      result.current.sidebar.change(900, true);
      result.current.ratio.change(38, true);
    });
    unmount();
    const restored = renderHook(usePaneSizes).result.current;
    expect(restored.sidebar.value).toBe(400);
    expect(restored.ratio.value).toBe(38);
  });
});
