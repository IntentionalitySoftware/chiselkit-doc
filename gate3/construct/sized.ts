// Size-limit inputs built at gate time from the frozen fixtures (p3 §12): deterministic, no randomness.
import { unzipSync, zipSync, deflateSync, type Zippable } from "fflate";

/** L1's package plus one stored, unreferenced part, padded so the whole file is exactly `size` bytes. */
export function padDocx(base: Uint8Array, size: number): Uint8Array {
  const files = unzipSync(base);
  const make = (pad: number) => {
    const z: Zippable = {};
    for (const [n, d] of Object.entries(files)) z[n] = [d, { level: 6, mtime: new Date(Date.UTC(2026, 0, 1)) }];
    z["customXml/padding.bin"] = [new Uint8Array(pad).map((_, i) => (i * 2654435761) >>> 24), { level: 0, mtime: new Date(Date.UTC(2026, 0, 1)) }];
    return zipSync(z);
  };
  let pad = Math.max(0, size - base.length);
  for (let i = 0; i < 6; i++) {
    const z = make(pad);
    if (z.length === size) return z;
    pad += size - z.length;
  }
  throw new Error("padDocx: could not reach " + size);
}

const CT = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="bin" ContentType="application/octet-stream"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`;
const RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`;
const enc = (s: string) => new TextEncoder().encode(s);

/** A minimal DOCX of `paragraphs` paragraphs, each `text(i)`; extra parts optional. */
export function plainDocx(paragraphs: number, text: (i: number) => string, extra: Record<string, Uint8Array> = {}): Uint8Array {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const body = Array.from({ length: paragraphs }, (_, i) => `<w:p><w:r><w:t xml:space="preserve">${esc(text(i))}</w:t></w:r></w:p>`).join("");
  const doc = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr/></w:body></w:document>`;
  const z: Zippable = { "[Content_Types].xml": [enc(CT), { level: 6 }], "_rels/.rels": [enc(RELS), { level: 6 }], "word/document.xml": [enc(doc), { level: 9 }] };
  for (const [n, d] of Object.entries(extra)) z[n] = [d, { level: 9 }];
  for (const v of Object.values(z)) (v as any)[1].mtime = new Date(Date.UTC(2026, 0, 1));
  return zipSync(z);
}

/** Markdown of exactly `n` paragraphs (blocks). */
export const blocksMarkdown = (n: number) => Array.from({ length: n }, (_, i) => "Paragraph " + (i + 1) + " of the schedule records one delivery window.").join("\n\n") + "\n";
export { deflateSync };
