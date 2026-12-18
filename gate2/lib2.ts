// P2 gate helpers. Independent of the candidate: plain string scanning of WordprocessingML,
// in the style of gate/lib.ts (which this reuses), never src/.
import { paragraphs, part, zipEntries, type Para } from "../gate/lib.ts";

export type Ch = { c: string; rPr: string; ins: boolean; del: boolean };
const unesc = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

/** Characters of one paragraph's XML with the run properties of their run and revision state (text boxes skipped). */
export function chars(pxml: string): Ch[] {
  const out: Ch[] = [];
  const re = /<(\/?)(w:r|w:rPr|w:ins|w:del|w:t|w:delText|w:tab|w:br|w:cr|w:txbxContent|w:noBreakHyphen)(?=[\s>\/])([^>]*?)(\/?)>/g;
  let ins = 0, del = 0, box = 0, rPr = "", inRun = false, m: RegExpExecArray | null;
  while ((m = re.exec(pxml))) {
    const [tag, close, name, , self] = m;
    if (name === "w:txbxContent") { box += close ? -1 : self ? 0 : 1; continue; }
    if (box) continue;
    if (name === "w:ins" || name === "w:del") { if (self) continue; const d = close ? -1 : 1; if (name === "w:ins") ins += d; else del += d; continue; }
    if (name === "w:r") { if (close) { inRun = false; rPr = ""; } else if (!self) { inRun = true; rPr = ""; } continue; }
    if (name === "w:rPr") {
      if (close || self || !inRun) continue;
      const end = pxml.indexOf("</w:rPr>", re.lastIndex);
      rPr = pxml.slice(re.lastIndex, end).replace(/<w:rPrChange\b[\s\S]*?<\/w:rPrChange>/g, "");
      re.lastIndex = end + 8;
      continue;
    }
    if (close) continue;
    if (self) {
      const c = name === "w:tab" ? "\t" : name === "w:br" || name === "w:cr" ? (/w:type="(page|column)"/.test(tag) ? "\uFFFC" : "\n") : name === "w:noBreakHyphen" ? "\u2011" : "";
      if (c) out.push({ c, rPr, ins: ins > 0, del: del > 0 });
      continue;
    }
    if (name === "w:t" || name === "w:delText") {
      const endTag = "</" + name + ">";
      const stop = pxml.indexOf(endTag, re.lastIndex);
      for (const c of unesc(pxml.slice(re.lastIndex, stop))) for (const u of c.length === 2 ? [c[0], c[1]] : [c]) out.push({ c: u, rPr, ins: ins > 0, del: del > 0 });
      re.lastIndex = stop + endTag.length;
    }
  }
  return out;
}
/** The reject view (what the core treats as accepted content) with each character's run properties. */
export const rejectChars = (pxml: string) => chars(pxml).filter((x) => !x.ins);

export const REVISION_ELEMENTS = ["w:ins", "w:del", "w:moveFrom", "w:moveTo", "w:rPrChange", "w:pPrChange", "w:sectPrChange", "w:tblPrChange", "w:tblPrExChange", "w:tblGridChange", "w:trPrChange", "w:tcPrChange", "w:numberingChange", "w:cellIns", "w:cellDel", "w:cellMerge"];
export function census(xml: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const n of REVISION_ELEMENTS) { const k = (xml.match(new RegExp("<" + n + "(?=[\\s>/])", "g")) ?? []).length; if (k) out[n] = k; }
  return out;
}
/** Revisions other than run-level text insertions/deletions: moves, property changes, paragraph marks, table rows/cells. */
export function hasNonTextRevisions(xml: string): boolean {
  const c = census(xml);
  if (Object.keys(c).some((k) => k !== "w:ins" && k !== "w:del")) return true;
  return /<w:(?:rPr|trPr|tcPr)>(?:(?!<\/w:(?:rPr|trPr|tcPr)>)[\s\S])*?<w:(?:ins|del)(?=[\s>\/])/.test(xml);
}
export const ids = (xml: string, tag: string) => [...xml.matchAll(new RegExp("<" + tag + '\\b[^>]*?\\sw:id="([^"]*)"', "g"))].map((m) => m[1]);
export function annotationIds(xml: string) {
  return { commentStart: ids(xml, "w:commentRangeStart"), commentEnd: ids(xml, "w:commentRangeEnd"), commentRef: ids(xml, "w:commentReference"), footnote: ids(xml, "w:footnoteReference"), endnote: ids(xml, "w:endnoteReference") };
}
export function relIds(bytes: Uint8Array): { refs: string[]; defined: string[] } {
  const xml = part(bytes, "word/document.xml");
  const refs = [...new Set([...xml.matchAll(/\sr:(?:id|embed|link|pict|dm|lo|qs|cs|href)="([^"]*)"/g)].map((m) => m[1]))].sort();
  const rels = part(bytes, "word/_rels/document.xml.rels");
  const defined = [...rels.matchAll(/<Relationship\b[^>]*\sId="([^"]*)"/g)].map((m) => m[1]).sort();
  return { refs, defined };
}
export function relTypes(bytes: Uint8Array): string[] {
  const rels = part(bytes, "word/_rels/document.xml.rels");
  return [...new Set([...rels.matchAll(/\sType="[^"]*\/([A-Za-z]+)"/g)].map((m) => m[1]))].sort();
}
/** Revision elements (outermost w:ins/w:del) by id with their exact XML. */
export function revisionXml(xml: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const tag of ["w:ins", "w:del"]) {
    const re = new RegExp("<" + tag + '\\b[^>]*?\\sw:id="([^"]*)"[^>]*?(/?)>', "g");
    let m: RegExpExecArray | null;
    while ((m = re.exec(xml))) {
      if (m[2] === "/") { out.set(m[1], m[0]); continue; }
      const end = xml.indexOf("</" + tag + ">", re.lastIndex);
      out.set(m[1], xml.slice(m.index, end + tag.length + 3));
    }
  }
  return out;
}
/** Escapes ">" inside attribute values (legal XML that some writers, e.g. docxkeun, leave raw) so the tag scanners see whole tags. */
export function escapeAttrGt(xml: string): string {
  if (!/<[^>]*="[^"<]*>/.test(xml)) return xml;
  let out = "", tag = false, q = "";
  for (const c of xml) {
    if (!tag) { if (c === "<") tag = true; out += c; continue; }
    if (q) { if (c === q) q = ""; out += c === ">" ? "&gt;" : c; continue; }
    if (c === '"' || c === "'") q = c;
    else if (c === ">") tag = false;
    out += c;
  }
  return out;
}
/** The ooxml-validate build for this platform, as installed by scripts/fetch-validator.sh. */
export function validatorPath(): URL {
  const os = process.platform === "darwin" ? "osx" : process.platform;
  const arch = process.arch === "x64" ? "x64" : process.arch;
  return new URL("tools/ooxml-validate-" + os + "-" + arch + "/ooxml-validate", import.meta.url);
}
export { paragraphs, part, zipEntries, type Para };
