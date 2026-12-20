import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { uploadImage } from "../src/state/uploadImage";

let original: File;
const receipt = { name: "相机.jpg", url: "uploads/photo.png" };
const rejected = () =>
  Response.json({ error: "Image does not match its content type." }, { status: 415 });

const create = vi.fn(() => "blob:test");
const revoke = vi.fn();

beforeEach(() => {
  original = new File(
    [Uint8Array.of(255, 216, 255, 218, 1, 2, 3, 4, 255, 217), "trailer"],
    receipt.name,
    { type: "image/jpeg" },
  );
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

it("reuses the converted bytes on manual retry of the same attachment after a lost ACK", async () => {
  const photo = new File([original], "retry.jpg", { type: original.type });
  const draw = canvas(new Blob(["photo"], { type: "image/jpeg" }));
  vi.mocked(fetch)
    .mockResolvedValueOnce(rejected())
    .mockResolvedValueOnce(Response.json(receipt))
    .mockResolvedValueOnce(Response.json(receipt));
  await uploadImage(photo);
  await uploadImage(photo);
  expect(draw).toHaveBeenCalledOnce();
  expect(vi.mocked(fetch).mock.calls[2][1]?.body).toBe(vi.mocked(fetch).mock.calls[1][1]?.body);
});

it("stops after a second format rejection", async () => {
  canvas(new Blob(["unreadable"]));
  vi.mocked(fetch).mockResolvedValueOnce(rejected()).mockResolvedValueOnce(rejected());
  await expect(uploadImage(original)).rejects.toThrow(/screenshot/);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it.each([true, false])(
  "uses the actual encoded suffix for a local upload (converted: %j)",
  async (converted) => {
    vi.stubEnv("MODE", "test");
    const file = new File([Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10)], "图片 # 1.png", {
      type: "image/png",
    });
    if (converted) canvas(original);
    else
      vi.stubGlobal(
        "Image",
        class {
          onerror?: () => void;
          set src(_url: string) {
            this.onerror?.();
          }
        },
      );
    const suffix = converted ? "jpg" : "png";
    const url = `uploads/1-test.${suffix}`;
    vi.mocked(fetch).mockResolvedValue(Response.json({ name: `image.${suffix}`, url }));
    expect(await uploadImage(file)).toEqual({ name: file.name, url });
    expect(vi.mocked(fetch).mock.calls[0][1]?.headers).toMatchObject({
      "Content-Type": converted ? "image/jpeg" : "image/png",
      "X-Filename": `image.${suffix}`,
    });
  },
);

it.each([401, 413, 503])("does not retry a %i as a format error", async (status) => {
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ error: "upload stopped" }, { status }));
  await expect(uploadImage(original)).rejects.toThrow("upload stopped");
  expect(fetch).toHaveBeenCalledOnce();
  expect(create).not.toHaveBeenCalled();
});
