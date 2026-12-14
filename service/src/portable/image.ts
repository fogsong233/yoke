export function format(data: Buffer) {
  if (
    data.length >= 45 &&
    data.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")) &&
    data.readUInt32BE(8) === 13 &&
    data.toString("latin1", 12, 16) === "IHDR" &&
    data.toString("latin1", data.length - 8, data.length - 4) === "IEND"
  )
    return { mime: "image/png", ext: "png" };
  if (
    data.length >= 12 &&
    data.readUInt16BE() === 0xffd8 &&
    data[2] === 0xff &&
    data.includes(Buffer.from([0xff, 0xda])) &&
    data.readUInt16BE(data.length - 2) === 0xffd9
  )
    return { mime: "image/jpeg", ext: "jpg" };
  if (
    data.length >= 14 &&
    /^GIF8[79]a$/.test(data.toString("latin1", 0, 6)) &&
    data.at(-1) === 0x3b
  )
    return { mime: "image/gif", ext: "gif" };
  if (
    data.length >= 20 &&
    data.toString("latin1", 0, 4) === "RIFF" &&
    data.readUInt32LE(4) === data.length - 8 &&
    /^WEBPVP8[ LX]$/.test(data.toString("latin1", 8, 16))
  )
    return { mime: "image/webp", ext: "webp" };
}
