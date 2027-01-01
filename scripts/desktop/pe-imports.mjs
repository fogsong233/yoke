// PE/COFF optional header data directories for imports and delayed imports.
const IMPORTS = 1;
const DELAY_IMPORTS = 13;
const PE32_PLUS = 0x20b;
const COFF_X64 = 0x8664;

export function peImports(pe) {
  const header = pe.readUInt32LE(0x3c);
  if (
    pe.toString("ascii", 0, 2) !== "MZ" ||
    pe.readUInt32LE(header) !== 0x4550 ||
    pe.readUInt16LE(header + 4) !== COFF_X64
  )
    throw Error("Expected an x64 PE image");
  const count = pe.readUInt16LE(header + 6);
  const optionalSize = pe.readUInt16LE(header + 20);
  const optional = header + 24;
  if (pe.readUInt16LE(optional) !== PE32_PLUS) throw Error("Expected a PE32+ optional header");
  const directories = pe.readUInt32LE(optional + 108);
  const sections = Array.from({ length: count }, (_, index) => {
    const start = optional + optionalSize + 40 * index;
    return {
      address: pe.readUInt32LE(start + 12),
      size: pe.readUInt32LE(start + 16),
      offset: pe.readUInt32LE(start + 20),
    };
  });
  const offsetOf = (address) => {
    const section = sections.find((s) => s.address <= address && address - s.address < s.size);
    if (!section) throw Error("PE import address is outside the file");
    return section.offset + address - section.address;
  };
  const dlls = new Set();
  for (const [index, size, nameOffset] of [
    [IMPORTS, 20, 12],
    [DELAY_IMPORTS, 32, 4],
  ]) {
    if (index >= directories) continue;
    const directory = optional + 112 + index * 8;
    const table = pe.readUInt32LE(directory);
    if (!table) continue;
    const start = offsetOf(table);
    const end = start + pe.readUInt32LE(directory + 4);
    for (let entry = start; entry + size <= end; entry += size) {
      const name = pe.readUInt32LE(entry + nameOffset);
      if (!name) break;
      if (index === DELAY_IMPORTS && pe.readUInt32LE(entry) !== 1)
        throw Error("Expected an RVA-based PE delay import");
      const offset = offsetOf(name);
      const zero = pe.indexOf(0, offset);
      if (zero < 0) throw Error("Unterminated PE import name");
      dlls.add(pe.toString("ascii", offset, zero));
    }
  }
  return dlls;
}
