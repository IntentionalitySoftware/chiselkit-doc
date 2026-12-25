import { canonical, sha256Hex } from "../hash.ts";
import { readParagraph, type PRead, type Rels } from "./read.ts";
import { attr, child, descendants, isEl, kids, type El } from "./xml.ts";

/** The checksum in the revision-save attribute of a Doc clause's paragraphs (p3b §5). Not a signature. */
export const clauseSum = (op: "insert" | "strike", author: string, date: string, text: string) =>
  "00" + sha256Hex(canonical(["chiselkit-doc/clause", op, author, date, text])).slice(0, 6).toUpperCase();
export const SUM_ATTR = { insert: "w:rsidR", strike: "w:rsidDel" } as const;

export type FoundClause = {
  op: "insert" | "strike"; from: number; to: number; author: string; date: string; revisions: string[];
  /** Whether the paragraph before the clause carries its mark. */
  previous: boolean;
  reads: PRead[];
};

const markOf = (p: El, name: string) => child(child(child(p, "w:pPr"), "w:rPr"), name);
type Body = { read: PRead; ids: string[]; author: string | null; date: string | null };

/** A whole paragraph in one w:ins: read as if accepted. */
function insertedBody(p: El, rels: Rels): Body | null {
  const ks = kids(p).filter((k) => k.name !== "w:pPr");
  const ins = ks[0];
  if (ks.length !== 1 || ins.name !== "w:ins" || kids(ins).some((k) => k.name !== "w:r")) return null;
  const read = readParagraph({ ...p, children: p.children.flatMap((c) => (c === ins ? ins.children : [c])) }, rels);
  if (read.locked || read.leaves.size || !read.text.trim()) return null;
  return { read, ids: [attr(ins, "w:id") ?? ""], author: attr(ins, "w:author") ?? "", date: attr(ins, "w:date") ?? "" };
}
/** A paragraph whose every run is deleted by one author at one time. */
function struckBody(p: El, rels: Rels): Body | null {
  const read = readParagraph(p, rels);
  if (read.locked || read.leaves.size || read.refs.some((r) => r?.rev?.kind !== "delete")) return null;
  const [first] = read.revisions;
  if (read.revisions.some((r) => r.kind !== "delete" || r.author !== first.author || r.date !== first.date)) return null;
  if (descendants(p, "w:r").length && !first) return null;
  return { read, ids: read.revisions.map((r) => r.id), author: first?.author ?? null, date: first?.date ?? null };
}

/** Doc's own open clauses among the consecutive elements of one container: exact form and checksum, or nothing. */
export function findClauses(els: El[], rels: Rels): FoundClause[] {
  const isP = (i: number) => i >= 0 && i < els.length && isEl(els[i]) && els[i].name === "w:p";
  const out: FoundClause[] = [];
  const group = (op: "insert" | "strike", from: number): FoundClause | null => {
    const sum = attr(els[from], SUM_ATTR[op]);
    if (!sum) return null;
    const tag = op === "insert" ? "w:ins" : "w:del";
    const bodies: Body[] = [];
    let to = from;
    for (; isP(to) && attr(els[to], SUM_ATTR[op]) === sum; to++) {
      const b = op === "insert" ? insertedBody(els[to], rels) : struckBody(els[to], rels);
      if (!b) return null;
      bodies.push(b);
    }
    to--;
    const previous = !markOf(els[to], tag);
    const marked = [...(previous ? [from - 1] : []), ...bodies.map((_b, i) => from + i).slice(0, previous ? -1 : undefined)];
    if (previous ? !isP(from - 1) : !isP(to + 1)) return null;
    if (op === "insert" && previous && markOf(els[to], "w:del")) return null;
    const marks = marked.map((i) => markOf(els[i], tag));
    if (marks.some((m) => !m)) return null;
    const author = attr(marks[0], "w:author") ?? "", date = attr(marks[0], "w:date") ?? "";
    if (marks.some((m) => attr(m, "w:author") !== author || attr(m, "w:date") !== date)) return null;
    if (bodies.some((b) => b.author !== null && (b.author !== author || b.date !== date))) return null;
    if (clauseSum(op, author, date, bodies.map((b) => b.read.text).join("\n")) !== sum) return null;
    const revisions = [...marks.map((m) => attr(m, "w:id") ?? ""), ...bodies.flatMap((b) => b.ids)];
    if (new Set(revisions).size !== revisions.length) return null;
    return { op, from, to, author, date, revisions, previous, reads: bodies.map((b) => b.read) };
  };
  for (let i = 0; i < els.length; i++) {
    const hit = isP(i) ? group("insert", i) ?? group("strike", i) : null;
    if (hit) { out.push(hit); i = hit.to; }
  }
  return out;
}
