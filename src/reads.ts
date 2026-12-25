import type { Node } from "prosemirror-model";
import { refuse } from "./errors.ts";
import { base64url, fromBase64url, utf8, utf8Length } from "./hash.ts";
import { LIMITS } from "./limits.ts";
import { recent, table, validId } from "./model.ts";
import { blockText, inlineJSON, isBoundary } from "./text.ts";

export type TB = { id: string; "node": Node; pos: number; text: string; path: string[]; heading: number | null };
type Outline = { blocks: TB[]; headings: { i: number; level: number }[] };
const outlines = recent<Outline>(8);

/** Textblocks in document order with their enclosing heading path. */
export function outline(doc: Node): Outline {
  let o = outlines.get(doc);
  if (o) return o;
  const t = table(doc);
  const blocks: TB[] = [];
  const headings: { i: number; level: number }[] = [];
  const stack: { level: number; text: string }[] = [];
  for (const id of t.order) {
    const b = t.info.get(id)!;
    if (!b.node.isTextblock) continue;
    const text = blockText(b.node);
    const level = b.node.type.name === "heading" ? (b.node.attrs.level as number) : null;
    if (level !== null) while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
    blocks.push({ id, "node": b.node, pos: b.pos, text, path: stack.map((s) => s.text), heading: level });
    if (level !== null) {
      headings.push({ i: blocks.length - 1, level });
      stack.push({ level, text: text.trim() });
    }
  }
  o = { blocks, headings };
  outlines.set(doc, o);
  return o;
}

function sectionEnd(o: Outline, i: number): number {
  const level = o.blocks[i].heading!;
  for (let j = i + 1; j < o.blocks.length; j++) if (o.blocks[j].heading !== null && o.blocks[j].heading! <= level) return j;
  return o.blocks.length;
}

/** The textblocks `under` names: a heading's section, a block's subtree, or a heading by exact text. */
export function scope(doc: Node, under: unknown): TB[] {
  const o = outline(doc);
  if (under === undefined || under === null) return o.blocks;
  if (typeof under !== "string") return refuse("InvalidRequest", "under must be a string");
  const t = table(doc);
  const info = t.info.get(under);
  if (info) {
    const i = o.blocks.findIndex((b) => b.id === under);
    if (i >= 0 && o.blocks[i].heading !== null) return o.blocks.slice(i, sectionEnd(o, i));
    if (i >= 0) return [o.blocks[i]];
    const end = info.pos + info.node.nodeSize;
    return o.blocks.filter((b) => b.pos > info.pos && b.pos < end);
  }
  const hits = o.headings.filter((h) => o.blocks[h.i].text.trim() === under.trim());
  if (!hits.length) return refuse("NoMatch", "no heading " + JSON.stringify(under), { under });
  if (hits.length > 1) return refuse("AmbiguousMatch", "heading " + JSON.stringify(under) + " appears " + hits.length + " times", { count: hits.length, candidates: hits.slice(0, 5).map((h) => ({ block: o.blocks[h.i].id, path: o.blocks[h.i].path })) });
  return o.blocks.slice(hits[0].i, sectionEnd(o, hits[0].i));
}

export type Match = { handle: string; block: string; from: number; to: number; text: string; quote: { before: string; after: string }; path: string[] };

const safeSlice = (s: string, a: number, b: number) => {
  if (a > 0 && !isBoundary(s, a)) a++;
  if (b < s.length && !isBoundary(s, b)) b--;
  return s.slice(Math.max(0, a), Math.max(a, b));
};

/** Matches of `text`; only the first `keep` are built (H6: counting the rest costs no memory). */
export function findAll(doc: Node, tx: number, text: unknown, under: unknown, keep = Infinity): { total: number; matches: Match[] } {
  if (typeof text !== "string" || !text) return refuse("InvalidRequest", "text must be a non-empty string");
  const out: Match[] = [];
  let total = 0;
  for (const b of scope(doc, under)) {
    let k = b.text.indexOf(text);
    while (k >= 0) {
      const end = k + text.length;
      if (isBoundary(b.text, k) && isBoundary(b.text, end)) {
        if (total++ < keep) out.push({
          handle: makeHandle(tx, b.id, k, end, text),
          block: b.id, from: k, to: end, text,
          quote: { before: safeSlice(b.text, k - LIMITS.quoteChars, k), after: safeSlice(b.text, end, end + LIMITS.quoteChars) },
          path: b.path,
        });
        k = b.text.indexOf(text, end);
      } else k = b.text.indexOf(text, k + 1);
    }
  }
  return { total, matches: out };
}

export function readBlock(b: TB, tx: number, proposals: string[]) {
  const { id: _id, ...attrs } = b.node.attrs;
  return { id: b.id, type: b.node.type.name, attrs, text: b.text, content: inlineJSON(b.node), handle: makeHandle(tx, b.id, 0, b.text.length, b.text), path: b.path, proposals };
}

// ---- handles --------------------------------------------------------------------------------
export function makeHandle(tx: number, block: string, from: number, to: number, expected: string): string {
  return "h1." + base64url(utf8(JSON.stringify([tx, block, from, to, 1, expected])));
}
export type Handle = { tx: number; block: string; from: number; to: number; expected: string };
export function parseHandle(h: string): Handle | null {
  if (!h.startsWith("h1.")) return null;
  const bytes = fromBase64url(h.slice(3));
  if (!bytes) return null;
  try {
    const v = JSON.parse(new TextDecoder().decode(bytes));
    if (!Array.isArray(v) || v.length !== 6) return null;
    const [tx, block, from, to, , expected] = v;
    if (!Number.isInteger(tx) || !validId(block) || !Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from || typeof expected !== "string" || expected.length !== to - from) return null;
    return { tx, block, from, to, expected };
  } catch {
    return null;
  }
}

// ---- describe -------------------------------------------------------------------------------
export function describeValue(base: Record<string, unknown>, entries: Record<string, unknown>[], regions: Record<string, unknown>[], budget: number) {
  const make = (outlineList: unknown[], regs: unknown[], more: boolean) => {
    const v: Record<string, unknown> = { tx: base.tx, digest: base.digest, mode: base.mode, bytes: 0, outline: outlineList, more, unsupported: regs, proposals: base.proposals, blocks: base.blocks };
    for (let i = 0; i < 4; i++) {
      const n = utf8Length(JSON.stringify(v));
      if (n === v.bytes) break;
      v.bytes = n;
    }
    return v;
  };
  const fits = (v: Record<string, unknown>) => (v.bytes as number) <= budget && utf8Length(JSON.stringify(v)) === v.bytes;
  let v = make(entries, regions, false);
  if (fits(v)) return v;
  const levels = [...new Set(entries.map((e) => e.level as number))].sort((a, b) => b - a);
  let list = entries;
  for (const lv of levels) {
    if (lv === levels[levels.length - 1]) break;
    list = list.filter((e) => (e.level as number) < lv);
    v = make(list, regions, true);
    if (fits(v)) return v;
  }
  let regs = regions;
  let lo = 0, hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (fits(make(list.slice(0, mid), regs, true))) lo = mid; else hi = mid - 1;
  }
  v = make(list.slice(0, lo), regs, true);
  if (fits(v) && lo > 0) return v;
  let r = regs.length;
  while (r > 0 && !fits(make(list.slice(0, lo), regs.slice(0, r), true))) r--;
  regs = regs.slice(0, r);
  lo = 0; hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (fits(make(list.slice(0, mid), regs, true))) lo = mid; else hi = mid - 1;
  }
  return make(list.slice(0, lo), regs, true);
}
