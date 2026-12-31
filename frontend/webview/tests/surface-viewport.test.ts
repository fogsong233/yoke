import { expect, it } from "vitest";
import { surfacePoint } from "../src/surface/SurfaceCanvas";
import { surfaceFrameFits } from "../src/surface/wire";

it("maps clicks, drag endpoints and scroll anchors against the entire 4K desktop", () => {
  const desktop = { width: 3840, height: 2160 };
  for (const [left, top, scale] of [
    [-2834.25, -1318.125, 1.625],
    [-72.5, 24.875, 0.5],
    [-11343.25, -4128.75, 4.75],
  ]) {
    const width = desktop.width * scale;
    const height = desktop.height * scale;
    const bounds = DOMRect.fromRect({ x: left, y: top, width, height });
    for (const [x, y] of [
      [0, 0],
      [1919, 1079],
      [3631, 1836],
      [3839, 2159],
    ]) {
      expect(
        surfacePoint(bounds, desktop, left + (x + 0.5) * scale, top + (y + 0.5) * scale),
      ).toEqual({ x, y });
    }
    expect(surfacePoint(bounds, desktop, left + width + 60, top - 14, true)).toEqual({
      x: 3839,
      y: 0,
    });
  }
});

it("checks a cropped frame against its desktop rectangle", () => {
  const desktop = { width: 3840, height: 2160 };
  const region = { x: 2688, y: 1397, width: 1152, height: 763 };
  expect(surfaceFrameFits({ width: 1152, height: 763, region }, desktop)).toBe(true);
  expect(surfaceFrameFits({ width: 1152, height: 763 }, desktop)).toBe(false);
  expect(
    surfaceFrameFits({ width: 1152, height: 763, region: { ...region, x: 2689 } }, desktop),
  ).toBe(false);
  const screen = new DOMRect(0, 0, 960, 540);
  expect(surfacePoint(screen, desktop, 120, 40, false, region)).toBeUndefined();
  expect(surfacePoint(screen, desktop, 690, 490, false, region)).toEqual({ x: 2760, y: 1960 });
});
