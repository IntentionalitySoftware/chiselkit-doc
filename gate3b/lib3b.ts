// P3b gate helpers: a WordprocessingML tree, a revision resolver and block alignment, written for
// the gate from ECMA-376 and independent of src/ and of docxkeun.
import { hex, paragraphs, part } from "../gate/lib.ts";
import { sha256 } from "@noble/hashes/sha2.js";

// ---- a lossless tree: untouched nodes serialize to their original text ---------------------------
export type N = { name: string; open: string; kids: (N | string)[]; close: string };
export const isN = (x: N | string): x is N => typeof x !== "string";
export function parse(xml: string): N {
  const root: N = { name: "#root", open: "", kids: [], close: "" };
  const stack = [root];
  const re = /<[?!][^>]*>|<\/([^\s>]+)\s*>|<([^\s\/>]+)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
  let last = 0, m: RegExpExecArray | null;
  while ((m = re.exec(xml))) {
    const top = stack[stack.length - 1];
    if (m.index > last) top.kids.push(xml.slice(last, m.index));
    last = re.lastIndex;
    if (m[1]) { if (top.name !== m[1]) throw new Error("gate parse: </" + m[1] + "> closes <" + top.name + ">"); top.close = m[0]; stack.pop(); continue; }
    if (!m[2]) { top.kids.push(m[0]); continue; }
    const n: N = { name: m[2], open: m[0], kids: [], close: "" };
    top.kids.push(n);
    if (!m[3].endsWith("/")) stack.push(n);
  }
  if (stack.length !== 1) throw new Error("gate parse: unclosed " + stack[stack.length - 1].name);
  if (last < xml.length) root.kids.push(xml.slice(last));
  return root;
}
export const text = (n: N): string => {
  if (n.close || !n.open) return n.open + n.kids.map((k) => (isN(k) ? text(k) : k)).join("") + n.close;
  return n.kids.length ? n.open.replace(/\s*\/>$/, ">") + n.kids.map((k) => (isN(k) ? text(k) : k)).join("") + "</" + n.name + ">" : n.open;
};
export const els = (n: N) => n.kids.filter(isN);
export const child = (n: N | undefined, name: string) => (n ? els(n).find((k) => k.name === name) : undefined);
export const attr = (n: N, name: string) => new RegExp("\\s" + name + '="([^"]*)"').exec(n.open)?.[1];
export function all(n: N, name: string, out: N[] = []): N[] { for (const k of els(n)) { if (k.name === name) out.push(k); all(k, name, out); } return out; }
const drop = (parent: N, k: N) => { parent.kids.splice(parent.kids.indexOf(k), 1); };

/** The tracked insertion or deletion on a paragraph's own mark. */
export function markRev(p: N): N | undefined {
  const rPr = child(child(p, "w:pPr"), "w:rPr");
  return rPr && els(rPr).find((k) => k.name === "w:ins" || k.name === "w:del");
}

/**
 * Accept or reject the revisions with `ids` (ECMA-376 §17.13.5.4, .14, .15, .18): run content is kept or
 * removed; a paragraph whose mark goes joins the next paragraph in its container, which keeps its
 * own properties. A mark that goes with no paragraph after it is reported in `dangling`.
 */
export function resolve(xml: string, decision: "accept" | "reject", ids: Set<string> | null): { xml: string; dangling: string[] } {
  const root = parse(xml);
  const dangling: string[] = [];
  const ours = (n: N) => ids === null || ids.has(attr(n, "w:id") ?? "");
  const gone = (n: N) => (n.name === "w:del") === (decision === "accept");
  const live = (n: N) => { for (const k of all(n, "w:delText")) { k.name = "w:t"; k.open = k.open.replace("w:delText", "w:t"); k.close = k.close && "</w:t>"; } for (const k of all(n, "w:delInstrText")) { k.name = "w:instrText"; k.open = k.open.replace("w:delInstrText", "w:instrText"); k.close = k.close && "</w:instrText>"; } };
  const runs = (n: N) => {
    for (const k of [...els(n)]) {
      if (k.name === "w:pPr") continue;
      runs(k);
      if ((k.name !== "w:ins" && k.name !== "w:del") || !ours(k)) continue;
      if (gone(k)) { drop(n, k); continue; }
      if (k.name === "w:del") live(k);
      n.kids.splice(n.kids.indexOf(k), 1, ...k.kids);
    }
  };
  const blocks = (n: N) => {
    for (const k of els(n)) if (k.name !== "w:p") blocks(k); else for (const t of all(k, "w:txbxContent")) blocks(t);
    for (const p of els(n).filter((k) => k.name === "w:p")) {
      const mark = markRev(p);
      if (!mark || !ours(mark)) continue;
      const pPr = child(p, "w:pPr")!, rPr = child(pPr, "w:rPr")!;
      drop(rPr, mark);
      if (!els(rPr).length) drop(pPr, rPr);
      if (!els(pPr).length) drop(p, pPr);
      if (!gone(mark)) continue;
      const sibs = els(n);
      let j = sibs.indexOf(p) + 1;
      while (j < sibs.length && /^w:(bookmark|perm|commentRange|proofErr)/.test(sibs[j].name)) j++;
      const next = sibs[j];
      const content = p.kids.filter((k) => !isN(k) || k.name !== "w:pPr");
      if (!next || next.name !== "w:p") { dangling.push(content.map((k) => (isN(k) ? text(k) : k)).join("").replace(/<[^>]*>/g, "").slice(0, 60)); continue; }
      const at = next.kids.findIndex((k) => isN(k) && k.name === "w:pPr") + 1;
      next.kids.splice(at, 0, ...content);
      if (!next.close && content.length) { next.open = next.open.replace(/\s*\/>$/, ">"); next.close = "</w:p>"; }
      drop(n, p);
    }
  };
  runs(root);
  blocks(root);
  return { xml: text(root), dangling };
}

/** One spelling of an empty element: <a></a>, <a /> and <a/> are the same XML. */
export const tidy = (xml: string) => xml.replace(/<([\w:]+)((?:\s[^>]*?)?)\s*><\/\1>/g, "<$1$2/>").replace(/\s+\/>/g, "/>");
/** Document XML without what no reader shows: attributes of w:p (save and paragraph IDs), indentation between elements, empty property elements. */
export const bare = (xml: string) => tidy(xml.replace(/<w:p(\s[^>]*?)?(\/?)>/g, "<w:p$2>").replace(/>\s+<(?!\/w:(?:t|delText|instrText)>)/g, "><")).replace(/<w:rPr\/>/g, "").replace(/<w:pPr\/>|<w:pPr><\/w:pPr>/g, "");
/** A paragraph's properties without any revision or section element. */
export function props(pxml: string): string {
  const pPr = child(els(parse(pxml))[0], "w:pPr");
  if (!pPr) return "";
  for (const name of ["w:pPrChange", "w:sectPr"]) for (const k of els(pPr).filter((x) => x.name === name)) drop(pPr, k);
  const rPr = child(pPr, "w:rPr");
  if (rPr) { for (const k of els(rPr)) if (/^w:(ins|del|moveFrom|moveTo|rPrChange)$/.test(k.name)) drop(rPr, k); if (!els(rPr).length) drop(pPr, rPr); }
  return els(pPr).map((k) => text(k)).join("");
}
const unesc = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
/** A paragraph's text with every pending revision accepted or rejected (text boxes and properties skipped). */
export function textOf(p: N, view: "accept" | "reject"): string {
  let s = "";
  const walk = (n: N) => {
    for (const k of els(n)) {
      if (["w:pPr", "w:rPr", "w:txbxContent", "w:instrText", "w:delInstrText"].includes(k.name)) continue;
      if (k.name === (view === "accept" ? "w:del" : "w:ins") || k.name === (view === "accept" ? "w:moveFrom" : "w:moveTo")) continue;
      if (k.name === "w:t" || k.name === "w:delText") s += unesc(k.kids.filter((x) => !isN(x)).join(""));
      else if (k.name === "w:tab") s += "\t";
      else if (k.name === "w:br" || k.name === "w:cr") s += "\n";
      else if (k.name === "w:noBreakHyphen") s += "\u2011";
      else walk(k);
    }
  };
  walk(p);
  return s;
}
export type P = { text: string; pending: string; props: string };
/** Outermost paragraphs in order: text with other people's revisions rejected, pending with them accepted. */
export const read = (xml: string): P[] => paragraphs(xml).map((p) => { const n = els(parse(p.xml))[0]; return { text: textOf(n, "reject"), pending: textOf(n, "accept"), props: props(p.xml) }; });

// ---- fixtures and outcomes -----------------------------------------------------------------------
export type Ins = { at: number; blocks: { text: string; like: number }[] };
export type Strike = { from: number; to: number };
/** The one paragraph a fixture literal names in the accepted text ("=..." is the whole trimmed text). */
export function locate(ps: P[], lit: string): number {
  const hits = ps.flatMap((p, i) => ((lit[0] === "=" ? p.text.trim() === lit.slice(1) : p.text.includes(lit)) ? [i] : []));
  if (hits.length !== 1) throw new Error("fixture literal " + JSON.stringify(lit) + " is in " + hits.length + " paragraphs");
  return hits[0];
}
/** The document after the given clauses are applied: the only definition of a right answer in this gate. */
export function outcome(src: P[], ins: Ins | null, strike: Strike | null): P[] {
  const out: P[] = [];
  for (let i = 0; i <= src.length; i++) {
    if (ins && ins.at === i) for (const b of ins.blocks) out.push({ text: b.text, pending: b.text, props: src[b.like].props });
    if (i < src.length && !(strike && i >= strike.from && i <= strike.to)) out.push(src[i]);
  }
  return out;
}
export const digest = (ps: P[]) => hex(sha256(new TextEncoder().encode(JSON.stringify(ps.map((p) => [p.text, p.pending, p.props])))));
export const window = (ps: P[], at: number) => ps.slice(Math.max(0, at - 1), at + 4).map((p) => p.text.trim().slice(0, 60));
export const doc = (b: Uint8Array) => part(b, "word/document.xml");

/** Block ID → paragraph index, by walking the body beside view()'s top-level blocks. */
export function align(view: any, xml: string): Map<string, number> {
  const out = new Map<string, number>();
  const by = new Map<string, any>(view.blocks.map((b: any) => [b.id, b]));
  const kids = new Map<string | null, string[]>(view.children.map((c: any) => [c.parent, c.children]));
  const body = child(child(parse(xml), "w:document"), "w:body")!;
  const top = [...(kids.get(null) ?? [])];
  let n = 0;
  const count = (x: N) => paragraphs(text(x)).length;
  for (const el of els(body)) {
    if (el.name === "w:sectPr" || (el.name !== "w:p" && el.name !== "w:tbl" && el.name !== "w:sdt" && !all(el, "w:p").length && !all(el, "w:t").length)) continue;
    const id = top.shift();
    if (!id) throw new Error("gate align: more body elements than blocks");
    if (el.name === "w:p") out.set(id, n);
    else if (by.get(id).type === "table") {
      let k = n;
      const leaf = (b: string) => { for (const c of kids.get(b) ?? []) if (by.get(c).content) out.set(c, k++); else leaf(c); };
      leaf(id);
      if (k - n !== count(el)) throw new Error("gate align: table paragraphs");
    }
    n += count(el);
  }
  if (top.length) throw new Error("gate align: more blocks than body elements");
  return out;
}
