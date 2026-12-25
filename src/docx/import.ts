import { openDocx, type DocxDocument } from "docxkeun";
import type { Node } from "prosemirror-model";
import type { Clause, ClauseBlock } from "../clauses.ts";
import { refuse } from "../errors.ts";
import { canonical } from "../hash.ts";
import { LIMITS } from "../limits.ts";
import { schema } from "../schema.ts";
import { blockText, inlineJSON } from "../text.ts";
import { findClauses, type FoundClause } from "./clauses.ts";
import { bodyOf, groupRevisions, headingOf, inlineNodesOf, paragraphInfo, readParagraph, scanBody, type BodyItem, type PRead, type Rels } from "./read.ts";
import { attr, child, descendants, kids, type El } from "./xml.ts";

export type Region = { kind: string; block?: string; part?: string; label: string };
export type ImportedProposal = { block: string; from: number; to: number; oldText: string; newText: string; author: string; date: string; revisions: string[]; clause?: Clause };
/** What clause proposals need to know of a source paragraph's own XML (p3b §4). */
export type ParagraphFacts = {
  /** Its properties without revisions and section break, in canonical form. */
  props: string;
  /** Its mark carries another reviewer's tracked change. */
  mark: boolean;
  sect: boolean; comment: boolean;
  /** Bookmark and permission ranges that start or end in it, by kind and ID. */
  opens: string[]; closes: string[];
  type: string; level: number | null;
};
export type DocxSource = {
  paragraphs: number;
  rels: Set<string>;
  relMap: Rels;
  parts: Region[];
  /** Container of each source paragraph: "body" or "t<table>/<row>/<cell>". */
  containers: string[];
  /** Revision elements in the body that no imported proposal holds, by element name, and the blocks holding them. */
  preserved: Record<string, number>;
  preservedBlocks: string[];
  /** Source paragraphs (`src`) whose own mark carries a tracked insertion or deletion (p2 §8). */
  trackedMarks: number[];
  facts: ParagraphFacts[];
  /** Doc's own open clauses (p3b §5): the visible paragraphs whose marks they hold, and the previous one if it is used. */
  clauses: { revisions: string[]; prev: number | null; marks: number[] }[];
  notes: { footnotes: number; endnotes: number };
  comments: { count: number; anchors: number };
};

export const REVISION_ELEMENTS = ["w:ins", "w:del", "w:moveFrom", "w:moveTo", "w:rPrChange", "w:pPrChange", "w:sectPrChange", "w:tblPrChange", "w:tblPrExChange", "w:tblGridChange", "w:trPrChange", "w:tcPrChange", "w:numberingChange", "w:cellIns", "w:cellDel", "w:cellMerge"];
const REVISION_SET = new Set(REVISION_ELEMENTS);

export async function openPackage(bytes: Uint8Array): Promise<DocxDocument> {
  if (bytes.length > LIMITS.maxDocxBytes) refuse("ImportTooLarge", "DOCX is larger than maxDocxBytes", { limit: "maxDocxBytes", max: LIMITS.maxDocxBytes });
  try {
    return await openDocx(bytes.slice());
  } catch (e) {
    return refuse("ImportFailed", "not a readable DOCX: " + (e instanceof Error ? e.message : String(e)));
  }
}

export function relsOf(doc: DocxDocument): Rels {
  return doc.rels(doc.mainPart) as unknown as Rels;
}

const STORY_KINDS = new Set(["header", "footer", "footnotes", "endnotes"]);
/** Header, footer and note parts the main document relates to that no section or story uses: preserved too. */
export async function unusedStoryParts(doc: DocxDocument, listed: Region[]): Promise<Region[]> {
  const have = new Set(listed.map((p) => p.part));
  const out: Region[] = [];
  for (const r of await doc.pkg.relationships(doc.mainPart)) {
    const kind = r.type.slice(r.type.lastIndexOf("/") + 1);
    if (r.external || !STORY_KINDS.has(kind)) continue;
    const part = doc.pkg.resolve(doc.mainPart, r);
    if (have.has(part)) continue;
    have.add(part);
    out.push({ kind, part, label: kind + " (not used by a section)" });
  }
  return out;
}

const MARK_REVISIONS = new Set(["w:ins", "w:del", "w:moveFrom", "w:moveTo", "w:rPrChange"]);
function factsOf(p: El, n: Node, mark: boolean): ParagraphFacts {
  const plain = (el: El): unknown => [el.name, el.attrs, kids(el).map(plain)];
  const pPr = child(p, "w:pPr");
  const props = kids(pPr).filter((k) => k.name !== "w:sectPr" && k.name !== "w:pPrChange").flatMap((k) => {
    if (k.name !== "w:rPr") return [plain(k)];
    const rest = kids(k).filter((x) => !MARK_REVISIONS.has(x.name)).map(plain);
    return rest.length ? [["w:rPr", rest]] : [];
  });
  const ranges = (end: string) => ["w:bookmark", "w:perm"].flatMap((n) => descendants(p, n + end).map((x) => n + attr(x, "w:id")));
  return {
    props: canonical(props), mark, sect: !!child(pPr, "w:sectPr"),
    comment: ["w:commentRangeStart", "w:commentRangeEnd", "w:commentReference"].some((n) => descendants(p, n).length > 0),
    opens: ranges("Start"), closes: ranges("End"), type: n.type.name, level: n.attrs.level ?? null,
  };
}

/** Convert a package to the model. `alloc` hands out block IDs in document order. */
export function convertDocx(doc: DocxDocument, alloc: () => string) {
  const rels = relsOf(doc);
  const items: BodyItem[] = scanBody(bodyOf(doc));
  const top = items.map((it) => it.el);
  // Doc's own open clauses, by container (p3b §5).
  const own = new Map<El[], FoundClause[]>();
  const hidden = new Map<El, PRead>(), struck = new Set<El>(), marked = new Set<El>();
  for (const els of [top, ...items.flatMap((it) => (it.kind === "table" ? it.rows.flat() : []))]) {
    const found = findClauses(els, rels);
    if (found.length) own.set(els, found);
    for (const c of found) {
      if (c.previous) marked.add(els[c.from - 1]);
      els.slice(c.from, c.to + 1).forEach((el, i) => {
        if (c.op === "insert") { hidden.set(el, c.reads[i]); return; }
        struck.add(el);
        if (!c.previous || i < c.to - c.from) marked.add(el);
      });
    }
  }
  const info = paragraphInfo(doc, marked, new Set(hidden.keys()));
  const proposals: ImportedProposal[] = [];
  const containers: string[] = [];
  const owner = new Map<El, string>();
  const trackedMarks: number[] = [];
  const facts: ParagraphFacts[] = [];
  const clauses: DocxSource["clauses"] = [];
  let src = 0, tables = 0;

  /** The visible blocks of one container; Doc's own open clauses become proposals. */
  const container = (els: El[], convert: (el: El, i: number) => Node, name: string): Node[] => {
    const nodes = new Map<El, Node>(), sources = new Map<El, number>();
    els.forEach((el, i) => {
      if (el.name !== "w:p") { nodes.set(el, convert(el, i)); return; }
      sources.set(el, src);
      nodes.set(el, paragraph(el, name));
    });
    const id = (i: number) => nodes.get(els[i])!.attrs.id as string;
    const visible = (i: number) => i >= 0 && i < els.length && !hidden.has(els[i]);
    for (const c of own.get(els) ?? []) {
      const range = els.slice(c.from, c.to + 1);
      const texts = c.reads.map((r) => r.text).join("\n");
      let block = id(c.from), clause: Clause;
      if (c.op === "strike") clause = { op: "strike", blocks: range.map((_e, i) => id(c.from + i)) };
      else {
        let before = c.to + 1, after = c.from - 1;
        while (before < els.length && !visible(before)) before++;
        while (after >= 0 && !visible(after)) after--;
        const side = after >= 0 && (after === c.from - 1 || before === els.length) ? "after" : "before";
        block = id(side === "after" ? after : before);
        clause = { op: "insert", side, blocks: range.map((e): ClauseBlock => { const n = nodes.get(e)!; const { id: bid, ...attrs } = n.attrs; return { type: n.type.name, id: bid, attrs, content: inlineJSON(n) }; }) };
      }
      proposals.push({ block, from: 0, to: 0, oldText: c.op === "strike" ? texts : "", newText: c.op === "insert" ? texts : "", author: c.author, date: c.date, revisions: c.revisions, clause });
      const prev = c.previous ? sources.get(els[c.from - 1])! : null;
      const marks = c.op === "strike" ? (prev === null ? range : [els[c.from - 1], ...range.slice(0, -1)]) : prev === null ? [] : [els[c.from - 1]];
      clauses.push({ revisions: c.revisions, prev, marks: marks.map((e) => sources.get(e)!) });
    }
    return els.filter((e) => !hidden.has(e)).map((e) => nodes.get(e)!);
  };

  const paragraph = (el: El, container: string): Node => {
    const inserted = hidden.get(el);
    const r = inserted ?? readParagraph(el, rels);
    const pi = info(el);
    const h = headingOf(pi, r);
    const id = alloc();
    owner.set(el, id);
    const othersMark = !inserted && r.mark !== null && !marked.has(el);
    if (othersMark) trackedMarks.push(src);
    const common = { id, src: src++, like: null, style: pi.styleId, list: pi.list, locked: r.locked };
    containers.push(container);
    const content = inlineNodesOf(r);
    const node = h
      ? schema.nodes.heading.create({ ...common, level: h.level, inferred: h.inferred }, content)
      : schema.nodes.paragraph.create(common, content);
    facts.push(factsOf(el, node, othersMark || r.locked === "moveRevision"));
    if (!r.locked && !inserted && !struck.has(el)) {
      const text = blockText(node);
      for (const g of groupRevisions(r)) if (g.from < g.to || g.newText) proposals.push({ block: id, from: g.from, to: g.to, oldText: text.slice(g.from, g.to), newText: g.newText, author: g.author, date: g.date, revisions: g.ids });
    }
    return node;
  };

  const blocks = container(top, (_el, i) => {
    const it = items[i];
    if (it.kind === "table") {
      const t = tables++;
      const tid = alloc();
      owner.set(it.el, tid);
      const rows = it.rows.map((row, ri) => {
        const rid = alloc();
        const cells = row.map((cell, ci) => {
          const cid = alloc();
          return schema.nodes.table_cell.create({ id: cid }, container(cell, () => { throw new Error("not a paragraph"); }, "t" + t + "/" + ri + "/" + ci));
        });
        return schema.nodes.table_row.create({ id: rid }, cells);
      });
      return schema.nodes.table.create({ id: tid, src: t }, rows);
    }
    const oid = alloc();
    owner.set(it.el, oid);
    return schema.nodes.opaque.create({ id: oid, kind: (it as any).what, label: (it as any).label, ref: null });
  }, "body");
  if (!blocks.length) refuse("ImportFailed", "the document body has no paragraphs");
  if (blocks.length > LIMITS.maxBlocks) refuse("ImportTooLarge", "too many blocks", { limit: "maxBlocks", max: LIMITS.maxBlocks });

  const parts: Region[] = [];
  for (const sp of doc.storyParts()) parts.push({ kind: sp.kind, part: sp.part, label: sp.kind + (sp.type ? " (" + sp.type + ")" : "") });
  if (doc.parts.comments) parts.push({ kind: "comments", part: doc.parts.comments, label: "comments" });

  const body = bodyOf(doc);
  const held = new Set(proposals.flatMap((p) => p.revisions));
  const preserved: Record<string, number> = {};
  const preservedBlocks = new Set<string>();
  const last = blocks[blocks.length - 1].attrs.id as string;
  const walk = (el: El, by: string) => {
    for (const c of kids(el)) {
      const o = owner.get(c) ?? by;
      if (REVISION_SET.has(c.name) && !held.has(attr(c, "w:id") ?? "")) {
        preserved[c.name] = (preserved[c.name] ?? 0) + 1;
        preservedBlocks.add(o);
      }
      walk(c, o);
    }
  };
  walk(body, last);
  const commentsRoot = doc.parts.comments ? (doc.xmlSync(doc.parts.comments)?.root as unknown as El | undefined) : undefined;
  const source: DocxSource = {
    paragraphs: src, rels: new Set(rels.keys()), relMap: rels, parts, containers,
    preserved, preservedBlocks: [...preservedBlocks], trackedMarks, facts, clauses,
    notes: { footnotes: descendants(body, "w:footnoteReference").length, endnotes: descendants(body, "w:endnoteReference").length },
    comments: { count: kids(commentsRoot).filter((c) => c.name === "w:comment").length, anchors: descendants(body, "w:commentReference").length },
  };
  const pmDoc = schema.nodes.doc.create(null, blocks);
  return { doc: pmDoc, proposals, source };
}
