const MAX_ENTRY_BYTES = 8 * 1024 * 1024;

export type TarEntry = { name: string; bytes: Uint8Array };

function fail(): never {
  throw new Error("Portrait archive could not be read.");
}

function cstring(block: Uint8Array, start: number, length: number): string {
  let end = start;
  const stop = Math.min(block.length, start + length);
  while (end < stop && block[end] !== 0) end += 1;
  return Buffer.from(block.subarray(start, end)).toString("utf8");
}

function parseNumeric(block: Uint8Array, start: number, length: number): number {
  const first = block[start] ?? 0;
  if (first & 0x80) {
    let value = 0;
    for (let index = 1; index < length; index += 1) value = value * 256 + (block[start + index] ?? 0);
    return value;
  }
  const text = Buffer.from(block.subarray(start, start + length)).toString("utf8").replace(/\0/g, "").trim();
  if (!text) return 0;
  const value = Number.parseInt(text, 8);
  if (!Number.isFinite(value) || value < 0) fail();
  return value;
}

function isZero(block: Uint8Array): boolean {
  for (const byte of block) if (byte !== 0) return false;
  return true;
}

function checksumOk(header: Uint8Array): boolean {
  const stated = parseNumeric(header, 148, 8);
  let sum = 0;
  for (let index = 0; index < 512; index += 1) {
    sum += index >= 148 && index < 156 ? 0x20 : (header[index] ?? 0);
  }
  return sum === stated;
}

function headerName(header: Uint8Array): string {
  const name = cstring(header, 0, 100);
  const magic = cstring(header, 257, 6);
  if (!magic.startsWith("ustar")) return name;
  const prefix = cstring(header, 345, 155);
  return prefix ? `${prefix}/${name}` : name;
}

function parsePax(data: Uint8Array): Record<string, string> {
  const text = Buffer.from(data).toString("utf8");
  const headers: Record<string, string> = {};
  let offset = 0;
  while (offset < text.length && text[offset] !== "\0") {
    const space = text.indexOf(" ", offset);
    if (space < 0) break;
    const length = Number(text.slice(offset, space));
    if (!Number.isInteger(length) || length <= 0) break;
    const record = text.slice(offset, offset + length);
    const eq = record.indexOf("=");
    if (eq > 0) {
      const key = record.slice(space - offset + 1, eq);
      const value = record.slice(eq + 1);
      headers[key] = value.endsWith("\n") ? value.slice(0, -1) : value;
    }
    offset += length;
  }
  return headers;
}

/** Reads a ustar, pax, or GNU tar. Entry names stay in memory and are not logged. */
export function readTar(bytes: Uint8Array): TarEntry[] {
  const files: TarEntry[] = [];
  let offset = 0;
  let gnuName: string | undefined;
  let paxNext: Record<string, string> | undefined;
  let total = 0;
  while (offset + 512 <= bytes.length) {
    const header = bytes.subarray(offset, offset + 512);
    offset += 512;
    if (isZero(header)) break;
    if (!checksumOk(header)) fail();
    const size = parseNumeric(header, 124, 12);
    if (size > MAX_ENTRY_BYTES) throw new Error("Portrait archive is too large.");
    const dataEnd = offset + size;
    if (dataEnd > bytes.length) fail();
    const data = bytes.subarray(offset, dataEnd);
    offset = Math.min(bytes.length, offset + Math.ceil(size / 512) * 512);
    const flag = header[156] ?? 0;
    const type = flag === 0 ? "0" : String.fromCharCode(flag);
    if (type === "L") {
      gnuName = Buffer.from(data).toString("utf8").replace(/\0+$/, "");
      continue;
    }
    if (type === "x" || type === "X") {
      paxNext = parsePax(data);
      continue;
    }
    if (type === "g") continue;
    const name = paxNext?.path ?? gnuName ?? headerName(header);
    paxNext = undefined;
    gnuName = undefined;
    if (type !== "0") continue;
    total += data.byteLength;
    if (total > MAX_ENTRY_BYTES) throw new Error("Portrait archive is too large.");
    files.push({ name, bytes: Uint8Array.from(data) });
  }
  return files;
}
