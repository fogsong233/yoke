import { t as uiText } from "../i18n/runtime";
export function imageCandidate(file: File) {
  return (
    file.type.startsWith("image/") ||
    ((!file.type || file.type === "application/octet-stream") &&
      /\.(png|jpe?g|gif|webp)$/i.test(file.name))
  );
}

const convertedImages = new WeakMap<File, Blob>();
const imageSuffix: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
};

async function compressToBlob(file: File, maxDim = 1600, quality = 0.85): Promise<Blob> {
  const img = new Image();
  const src = URL.createObjectURL(file);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<Blob>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error(uiText("compressionTimeout"))), 10000);
      img.onload = () => {
        try {
          let { width, height } = img;
          if (width > maxDim || height > maxDim) {
            const scale = maxDim / Math.max(width, height);
            width = Math.max(1, Math.round(width * scale));
            height = Math.max(1, Math.round(height * scale));
          }
          const canvas = document.createElement("canvas");
          canvas.width = width;
          canvas.height = height;
          canvas.getContext("2d")!.drawImage(img, 0, 0, width, height);
          canvas.toBlob(
            (blob) => {
              if (blob) resolve(blob);
              else reject(new Error("toBlob returned null"));
            },
            "image/jpeg",
            quality,
          );
        } catch (e) {
          reject(e instanceof Error ? e : new Error(String(e)));
        }
      };
      img.onerror = () => {
        reject(new Error(uiText("imageReadError", { name: file.name })));
      };
      img.src = src;
    });
  } finally {
    clearTimeout(timer);
    img.onload = img.onerror = null;
    URL.revokeObjectURL(src);
  }
}

async function imageType(blob: Blob) {
  const head = String.fromCharCode(...new Uint8Array(await blob.slice(0, 12).arrayBuffer()));
  if (head.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (head.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (/^GIF8[79]a/.test(head)) return "image/gif";
  if (head.startsWith("RIFF") && head.slice(8) === "WEBP") return "image/webp";
  return blob.type || "application/octet-stream";
}

export async function uploadImage(file: File): Promise<{ name: string; url: string }> {
  const hosted = import.meta.env.MODE === "cloudflare";
  const original = hosted && file.size <= 5 * 1024 * 1024;
  const send = async (blob: Blob) => {
    const type = await imageType(blob);
    const suffix = imageSuffix[type];
    const filename = !hosted && suffix ? `image.${suffix}` : encodeURIComponent(file.name);
    return fetch("upload", {
      method: "POST",
      headers: {
        "Content-Type": type,
        "X-Filename": filename,
      },
      credentials: "include",
      body: blob,
    });
  };
  // A lost ACK can require the exact same encoded bytes for the same pending attachment.
  const cached = hosted && convertedImages.get(file);
  let body = cached || (original ? file : await compressToBlob(file).catch(() => file));
  let res = await send(body);
  const invalid = () => new Error(uiText("cannotReadThisImageTryAScreenshot"));
  if (original && body === file && res.status === 415) {
    body = await compressToBlob(file).catch(() => {
      throw invalid();
    });
    res = await send(body);
  }
  if (res.status === 415) throw invalid();
  if (!res.ok) {
    const detail = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(detail?.error || uiText("uploadStatusError", { status: res.status }));
  }
  if (hosted && body !== file) convertedImages.set(file, body);
  const uploaded = (await res.json()) as { name: string; url: string };
  return hosted ? uploaded : { ...uploaded, name: file.name };
}
