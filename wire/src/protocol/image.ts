export function format(data: Uint8Array) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const text = (start: number, end: number) => String.fromCharCode(...data.subarray(start, end));
  if (
    data.length >= 45 &&
    view.getUint32(0) === 0x89504e47 &&
    view.getUint32(4) === 0x0d0a1a0a &&
    view.getUint32(8) === 13 &&
    text(12, 16) === "IHDR" &&
    text(data.length - 8, data.length - 4) === "IEND"
  )
    return { mime: "image/png", ext: "png" };
  if (
    data.length >= 12 &&
    view.getUint16(0) === 0xffd8 &&
    data[2] === 0xff &&
    view.getUint16(data.length - 2) === 0xffd9 &&
    data.some((byte, i) => byte === 0xff && data[i + 1] === 0xda)
  )
    return { mime: "image/jpeg", ext: "jpg" };
  if (data.length >= 14 && /^GIF8[79]a$/.test(text(0, 6)) && data.at(-1) === 0x3b)
    return { mime: "image/gif", ext: "gif" };
  if (
    data.length >= 20 &&
    text(0, 4) === "RIFF" &&
    view.getUint32(4, true) === data.length - 8 &&
    /^WEBPVP8[ LX]$/.test(text(8, 16))
  )
    return { mime: "image/webp", ext: "webp" };
}
