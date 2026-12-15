import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { uploadImage } from "../src/state/uploadImage";

const original = new File(
  [Uint8Array.of(255, 216, 255, 218, 1, 2, 3, 4, 255, 217), "trailer"],
  "相机.jpg",
  { type: "image/jpeg" },
);
const receipt = { name: original.name, url: "uploads/photo.png" };
const rejected = () =>
  Response.json({ error: "Image does not match its content type." }, { status: 415 });

const create = vi.fn(() => "blob:test");
const revoke = vi.fn();

beforeEach(() => {
  vi.stubEnv("MODE", "cloudflare");
  vi.stubGlobal("fetch", vi.fn());
  vi.spyOn(URL, "createObjectURL").mockImplementation(create.mockClear());
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(revoke.mockClear());
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function canvas(blob: Blob) {
  vi.stubGlobal(
    "Image",
    class {
      width = 2400;
      height = 1200;
      onload?: () => void;
      set src(_url: string) {
        this.onload?.();
      }
    },
  );
  const drawImage = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage,
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((callback) => callback(blob));
  return drawImage;
}

it("re-encodes a rejected photo once, honoring the actual canvas format and original name", async () => {
  const converted = new Blob([Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10)], {
    type: "image/png",
  });
  const draw = canvas(converted);
  vi.mocked(fetch).mockResolvedValueOnce(rejected()).mockResolvedValueOnce(Response.json(receipt));
  expect(await uploadImage(original)).toEqual(receipt);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(vi.mocked(fetch).mock.calls[0][1]?.body).toBe(original);
  expect(vi.mocked(fetch).mock.calls[1][1]?.body).toBe(converted);
  expect(vi.mocked(fetch).mock.calls[1][1]?.headers).toMatchObject({
    "Content-Type": "image/png",
    "X-Filename": encodeURIComponent(original.name),
  });
  expect(draw).toHaveBeenCalledWith(expect.anything(), 0, 0, 1600, 800);
  expect(revoke).toHaveBeenCalledWith("blob:test");
});

it("stops after a second format rejection", async () => {
  canvas(new Blob(["unreadable"]));
  vi.mocked(fetch).mockResolvedValueOnce(rejected()).mockResolvedValueOnce(rejected());
  await expect(uploadImage(original)).rejects.toThrow(/screenshot/);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it.each([401, 413, 503])("does not retry a %i as a format error", async (status) => {
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ error: "upload stopped" }, { status }));
  await expect(uploadImage(original)).rejects.toThrow("upload stopped");
  expect(fetch).toHaveBeenCalledOnce();
  expect(create).not.toHaveBeenCalled();
});
