import type { Node } from "prosemirror-model";
import type { DocxSource, ParagraphFacts } from "./docx/import.ts";
import type { LocalChange } from "./edits.ts";
import { stateKey, table } from "./model.ts";
import type { Inline } from "./text.ts";

/** A paragraph of a pending insertion: the BlockSpec that accepting it inserts. */
export type ClauseBlock = { type: string; id: string; attrs: Record<string, unknown>; content: Inline[] };
export type Clause = { op: "insert"; side: "after" | "before"; blocks: ClauseBlock[] } | { op: "strike"; blocks: string[] };
type Placed = { id: string; block: string; clause?: Clause; revisions: string[] };

export const isParagraph = (n: Node | null | undefined): n is Node => !!n && (n.type.name === "paragraph" || n.type.name === "heading");

/** Where a clause sits: an insertion's gap (count 0) or the struck siblings; null when it has no place. */
export function placeOf(doc: Node, p: { block: string; clause?: Clause }): { parent: string | null; index: number; count: number } | null {
  const t = table(doc);
  const c = p.clause!;
  const first = t.info.get(c.op === "strike" ? c.blocks[0] : p.block);
  if (!first) return null;
  if (c.op === "insert") return { parent: first.parent, index: first.index + (c.side === "after" ? 1 : 0), count: 0 };
  const sibs = t.children.get(first.parent)!;
  if (c.blocks.some((id, i) => sibs[first.index + i] !== id)) return null;
  return { parent: first.parent, index: first.index, count: c.blocks.length };
}
export const gapKey = (parent: string | null, index: number) => (parent ?? "") + "/" + index;

/** Carry an open clause through one transaction (p3b §3 Anchors). */
export function mapClause<P extends { block: string; stale: boolean; clause?: Clause }>(p: P, before: Node, after: Node, local: LocalChange[]): P {
  const c = p.clause!;
  const stale = (): P => (p.stale ? p : { ...p, stale: true });
  if (p.stale) return p;
  const tb = table(before), ta = table(after);
  if (c.op === "strike") {
    if (!placeOf(after, p) || local.some((x) => x.kind === "move" && c.blocks.includes(x.block))) return stale();
    return c.blocks.some((id) => !tb.info.has(id) || stateKey(tb.info.get(id)!) !== stateKey(ta.info.get(id)!)) ? stale() : p;
  }
  let block = p.block, side = c.side;
  const relocate = (): boolean => {
    const at = tb.info.get(p.block);
    if (!at) return false;
    const sibs = tb.children.get(at.parent)!;
    const alive = (id: string) => ta.info.get(id)?.parent === at.parent && ta.info.has(id);
    const right = sibs.slice(at.index + 1).find(alive), left = sibs.slice(0, at.index).reverse().find(alive);
    const to = c.side === "after" ? (right ? { block: right, side: "before" as const } : left && { block: left, side: "after" as const }) : (left ? { block: left, side: "after" as const } : right && { block: right, side: "before" as const });
    if (!to) return false;
    ({ block, side } = to);
    return true;
  };
  for (const x of local) {
    if (x.kind === "split" && x.block === block && side === "after") block = x.right;
    else if (x.kind === "join") {
      if ((side === "after" && x.block === block) || (side === "before" && x.retired === block)) return stale();
      if (x.retired === block) block = x.block;
    } else if (x.kind === "move" && x.block === block) return stale();
    else if (x.kind === "remove" && x.ids.includes(block) && !relocate()) return stale();
  }
  if (!ta.info.has(block)) return stale();
  return block === p.block && side === c.side ? p : { ...p, block, clause: { ...c, side } };
}

const PLAIN: Omit<ParagraphFacts, "props" | "type" | "level"> = { mark: false, sect: false, comment: false, opens: [], closes: [] };
/** What the source says about a paragraph's own XML; a paragraph derived from another keeps only its properties. */
export function factsOf(source: DocxSource, attrs: Record<string, any>): (Omit<ParagraphFacts, "props" | "type" | "level"> & { props: string | null }) {
  if (attrs.src !== null && attrs.src !== undefined) return source.facts[attrs.src];
  return { ...PLAIN, props: attrs.like !== null && attrs.like !== undefined ? source.facts[attrs.like].props : null };
}

export type Plan = {
  /** The tracked paragraph marks of each clause, by block. */
  marks: Map<string, { proposal: string; kind: "insert" | "delete" }>;
  /** Clauses whose previous paragraph's mark carries the revision (p3b §4). */
  previous: Set<string>;
  blocked: Map<string, { reason: string; block: string }>;
};
/** Decide which paragraph marks carry each open clause, in order; a clause that has none left is blocked. */
export function planClauses(doc: Node, source: DocxSource, clauses: Placed[]): Plan {
  const t = table(doc);
  const out: Plan = { marks: new Map(), previous: new Set(), blocked: new Map() };
  const inserted = new Set<string>(), closed = new Set<string>();
  for (const p of clauses) {
    const c = p.clause!;
    const block = (reason: string, id = p.block) => { out.blocked.set(p.id, { reason, block: id }); };
    const at = placeOf(doc, p);
    if (!at) { block("clauseBoundary"); continue; }
    const sibs = t.children.get(at.parent)!;
    const node = (i: number) => (i >= 0 && i < sibs.length ? t.info.get(sibs[i])!.node : null);
    const prev = node(at.index - 1), next = node(at.index + at.count);
    const held = source.clauses.find((x) => x.revisions[0] === p.revisions[0]) ?? null;
    const gap = gapKey(at.parent, at.index);
    const struck = c.op === "strike" ? c.blocks : [];
    if (!held) {
      const tracked = struck.find((id) => factsOf(source, t.info.get(id)!.node.attrs).mark);
      if (tracked) { block("paragraphMarkRevision", tracked); continue; }
      if (c.op === "insert" && isParagraph(prev) && factsOf(source, prev.attrs).mark) { block("paragraphMarkRevision", prev.attrs.id); continue; }
    }
    const usePrevious = held ? held.prev !== null : !isParagraph(next);
    if (usePrevious) {
      if (!isParagraph(prev)) { block("clauseBoundary"); continue; }
      if (held ? prev.attrs.src !== held.prev : false) { block("clauseBoundary"); continue; }
      if (!held) {
        const f = factsOf(source, prev.attrs);
        const last = c.op === "insert" ? c.blocks[c.blocks.length - 1].attrs : t.info.get(c.blocks[c.blocks.length - 1])!.node.attrs;
        if (f.sect) { block("sectionBreak", prev.attrs.id); continue; }
        if (prev.attrs.locked || f.mark || f.props === null || f.props !== factsOf(source, last).props) { block("clauseBoundary"); continue; }
      }
    } else if (!isParagraph(next)) { block("clauseBoundary"); continue; }
    if (c.op === "insert" ? closed.has(gap) : usePrevious && inserted.has(gap)) { block("clauseBoundary"); continue; }
    const marks = [...(usePrevious ? [prev!.attrs.id as string] : []), ...(usePrevious ? struck.slice(0, -1) : struck)];
    if (marks.some((id) => out.marks.has(id))) { block("clauseBoundary"); continue; }
    for (const id of marks) out.marks.set(id, { proposal: p.id, kind: c.op === "insert" ? "insert" : "delete" });
    if (usePrevious) out.previous.add(p.id);
    if (c.op === "insert") inserted.add(gap); else if (usePrevious) closed.add(gap);
  }
  return out;
}
