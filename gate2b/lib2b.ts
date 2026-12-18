// P2b gate helpers: independent string scanning of WordprocessingML (never src/).
import { paragraphs } from "../gate2/lib2.ts";

/** The tracked change on a paragraph's own mark (w:pPr/w:rPr), if any. */
export function markOf(pxml: string): { kind: string; id: string; xml: string } | null {
  const ppr = /^<w:p\b[^>]*>\s*<w:pPr\b[^>]*>([\s\S]*?)<\/w:pPr>/.exec(pxml)?.[1];
  if (!ppr) return null;
  const rpr = /<w:rPr\b[^>]*>([\s\S]*?)<\/w:rPr>/.exec(ppr.replace(/<w:pPrChange\b[\s\S]*?<\/w:pPrChange>/g, ""))?.[1] ?? "";
  const m = /<w:(ins|del|moveFrom|moveTo)\b[^>]*>/.exec(rpr);
  return m ? { kind: m[1], id: /\sw:id="([^"]*)"/.exec(m[0])?.[1] ?? "", xml: m[0] } : null;
}

const OBJ = /<w:(drawing|fldChar|fldSimple|instrText|delInstrText|footnoteReference|endnoteReference|object|pict|sym|sdt|txbxContent)\b|<m:oMath|<mc:AlternateContent|<w:br\b[^>]*w:type="(page|column)"/;
/** Paragraph features that keep a paragraph read-only after P2b, by the core's lock reason. */
export function lockFeatures(pxml: string): Set<string> {
  const out = new Set<string>();
  const body = pxml.replace(/<w:pPr\b[^>]*>[\s\S]*?<\/w:pPr>/, "");
  const mk = markOf(pxml);
  if (/<w:move(From|To)\b/.test(pxml) || (mk && mk.kind.startsWith("move"))) out.add("moveRevision");
  if (/<w:(rPrChange|pPrChange)\b/.test(pxml)) out.add("formatRevision");
  const re = /<(\/?)w:(ins|del)\b[^>]*?(\/?)>/g;
  let depth = 0, start = -1, m: RegExpExecArray | null;
  while ((m = re.exec(body))) {
    if (m[3]) continue;
    if (m[1]) { depth--; if (depth === 0 && OBJ.test(body.slice(start, m.index))) out.add("revisionObject"); continue; }
    if (depth > 0) out.add("nestedRevision");
    if (depth === 0) start = re.lastIndex;
    depth++;
  }
  const begins = (body.match(/w:fldCharType="begin"/g) ?? []).length, ends = (body.match(/w:fldCharType="end"/g) ?? []).length;
  if (begins !== ends) out.add("openField");
  return out;
}
export function lockBounds(xml: string): { any: number; byReason: Record<string, number>; marks: number } {
  const byReason: Record<string, number> = {};
  let any = 0, marks = 0;
  for (const p of paragraphs(xml)) {
    const f = lockFeatures(p.xml);
    if (markOf(p.xml)) marks++;
    if (f.size) any++;
    for (const r of f) byReason[r] = (byReason[r] ?? 0) + 1;
  }
  return { any, byReason, marks };
}
