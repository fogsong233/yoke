async function compressToBlob(file: File, maxDim = 1600, quality = 0.85): Promise<Blob> {
  const img = new Image();
  const src = URL.createObjectURL(file);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<Blob>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error("Compression timeout")), 10000);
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
        reject(new Error(`Failed to load image: ${file.name}`));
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
  const send = async (blob: Blob) =>
    fetch("upload", {
      method: "POST",
      headers: {
        "Content-Type": await imageType(blob),
        "X-Filename": hosted ? encodeURIComponent(file.name) : file.name,
      },
      credentials: "include",
      body: blob,
    });
  // Hosted retries compare the exact uploaded bytes. Only convert a small original after a format rejection.
  let res = await send(original ? file : await compressToBlob(file).catch(() => file));
  const invalid = () =>
    new Error("Cannot read this image. Try a screenshot or export it as JPEG or PNG.");
  if (original && res.status === 415) {
    const converted = await compressToBlob(file).catch(() => {
      throw invalid();
    });
    res = await send(converted);
  }
  if (res.status === 415) throw invalid();
  if (!res.ok) {
    const detail = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(detail?.error || `Upload failed: ${res.status}`);
  }
  return res.json() as Promise<{ name: string; url: string }>;
}
