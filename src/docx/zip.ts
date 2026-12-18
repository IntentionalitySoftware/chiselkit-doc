import { deflateSync, inflateSync } from "fflate";

/** Minimal ZIP reader and splicer (deviation D-03): unchanged entries are copied byte for byte. */
export type ZEntry = {
  name: string; flags: number; method: number; crc: number; csize: number; usize: number;
  central: Uint8Array; localOff: number; localLen: number; headerLen: number;
};
const u16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const w16 = (b: Uint8Array, o: number, v: number) => { b[o] = v & 255; b[o + 1] = (v >>> 8) & 255; };
const w32 = (b: Uint8Array, o: number, v: number) => { b[o] = v & 255; b[o + 1] = (v >>> 8) & 255; b[o + 2] = (v >>> 16) & 255; b[o + 3] = (v >>> 24) & 255; };

export function readZip(bytes: Uint8Array): { entries: ZEntry[]; eocd: number } {
  let e = bytes.length - 22;
  while (e >= 0 && u32(bytes, e) !== 0x06054b50) e--;
  if (e < 0) throw new Error("zip: no end of central directory");
  const count = u16(bytes, e + 10);
  let p = u32(bytes, e + 16);
  const entries: ZEntry[] = [];
  for (let i = 0; i < count; i++) {
    if (u32(bytes, p) !== 0x02014b50) throw new Error("zip: bad central header");
    const flags = u16(bytes, p + 8), method = u16(bytes, p + 10), crc = u32(bytes, p + 16), csize = u32(bytes, p + 20), usize = u32(bytes, p + 24);
    const nl = u16(bytes, p + 28), xl = u16(bytes, p + 30), cl = u16(bytes, p + 32), off = u32(bytes, p + 42);
    const name = new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nl));
    if (u32(bytes, off) !== 0x04034b50) throw new Error("zip: bad local header for " + name);
    const headerLen = 30 + u16(bytes, off + 26) + u16(bytes, off + 28);
    let end = off + headerLen + csize;
    if (flags & 8) end += u32(bytes, end) === 0x08074b50 ? 16 : 12;
    entries.push({ name, flags, method, crc, csize, usize, central: bytes.subarray(p, p + 46 + nl + xl + cl), localOff: off, localLen: end - off, headerLen });
    p += 46 + nl + xl + cl;
  }
  return { entries, eocd: e };
}

export function entryData(bytes: Uint8Array, e: ZEntry): Uint8Array {
  const comp = bytes.subarray(e.localOff + e.headerLen, e.localOff + e.headerLen + e.csize);
  if (e.method === 0) return comp.slice();
  if (e.method === 8) return inflateSync(comp);
  throw new Error("zip: unsupported method " + e.method + " for " + e.name);
}

let CRC: Uint32Array | null = null;
export function crc32(data: Uint8Array): number {
  if (!CRC) {
    CRC = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      CRC[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC[(c ^ data[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Rebuild the archive with some entries' contents replaced. Everything else is copied verbatim. */
export function spliceZip(bytes: Uint8Array, replace: Map<string, Uint8Array>): Uint8Array {
  const { entries, eocd } = readZip(bytes);
  const order = [...entries].sort((a, b) => a.localOff - b.localOff);
  const chunks: Uint8Array[] = [];
  const offsets = new Map<ZEntry, number>();
  const centrals = new Map<ZEntry, Uint8Array>();
  let pos = 0;
  for (const e of order) {
    offsets.set(e, pos);
    const data = replace.get(e.name);
    if (!data) {
      const rec = bytes.subarray(e.localOff, e.localOff + e.localLen);
      chunks.push(rec);
      pos += rec.length;
      const c = e.central.slice();
      w32(c, 42, offsets.get(e)!);
      centrals.set(e, c);
      continue;
    }
    const comp = deflateSync(data, { level: 6 });
    const crc = crc32(data);
    const nameBytes = bytes.subarray(e.localOff + 30, e.localOff + 30 + u16(bytes, e.localOff + 26));
    const head = new Uint8Array(30 + nameBytes.length);
    head.set(bytes.subarray(e.localOff, e.localOff + 30), 0);
    const flags = e.flags & ~8;
    w16(head, 6, flags);
    w16(head, 8, 8);
    w32(head, 14, crc);
    w32(head, 18, comp.length);
    w32(head, 22, data.length);
    w16(head, 28, 0);
    head.set(nameBytes, 30);
    chunks.push(head, comp);
    pos += head.length + comp.length;
    const nl = u16(e.central, 28), cl = u16(e.central, 32);
    const c = new Uint8Array(46 + nl + cl);
    c.set(e.central.subarray(0, 46 + nl), 0);
    c.set(e.central.subarray(46 + nl + u16(e.central, 30), 46 + nl + u16(e.central, 30) + cl), 46 + nl);
    w16(c, 8, flags);
    w16(c, 10, 8);
    w32(c, 16, crc);
    w32(c, 20, comp.length);
    w32(c, 24, data.length);
    w16(c, 30, 0);
    w32(c, 42, offsets.get(e)!);
    centrals.set(e, c);
  }
  const cdStart = pos;
  for (const e of entries) { const c = centrals.get(e)!; chunks.push(c); pos += c.length; }
  const end = bytes.slice(eocd);
  w32(end, 12, pos - cdStart);
  w32(end, 16, cdStart);
  chunks.push(end);
  pos += end.length;
  const out = new Uint8Array(pos);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}
