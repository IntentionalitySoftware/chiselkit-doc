import { openDocx, type DocxDocument } from "docxkeun";
import type { Node } from "prosemirror-model";
import { refuse } from "../errors.ts";
import { LIMITS } from "../limits.ts";
import { schema } from "../schema.ts";
import { blockText } from "../text.ts";
import { bodyOf, groupRevisions, headingOf, inlineNodesOf, paragraphInfo, readParagraph, scanBody, type BodyItem, type Rels } from "./read.ts";
import { attr, descendants, kids, type El } from "./xml.ts";

export type Region = { kind: string; block?: string; part?: string; label: string };
export type ImportedProposal = { block: string; from: number; to: number; oldText: string; newText: string; author: string; date: string; revisions: string[] };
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

/** Convert a package to the model. `alloc` hands out block IDs in document order. */
export function convertDocx(doc: DocxDocument, alloc: () => string) {
  const rels = relsOf(doc);
  const info = paragraphInfo(doc);
  const items: BodyItem[] = scanBody(bodyOf(doc));
  const proposals: ImportedProposal[] = [];
  const containers: string[] = [];
  const owner = new Map<El, string>();
  const trackedMarks: number[] = [];
  let src = 0, tables = 0;

  const paragraph = (el: El, container: string): Node => {
    const r = readParagraph(el, rels);
    const pi = info(el);
    const h = headingOf(pi, r);
    const id = alloc();
    owner.set(el, id);
    if (r.mark) trackedMarks.push(src);
    const common = { id, src: src++, like: null, style: pi.styleId, list: pi.list, locked: r.locked };
    containers.push(container);
    const content = inlineNodesOf(r);
    const node = h
      ? schema.nodes.heading.create({ ...common, level: h.level, inferred: h.inferred }, content)
      : schema.nodes.paragraph.create(common, content);
    if (!r.locked) {
      const text = blockText(node);
      for (const g of groupRevisions(r)) if (g.from < g.to || g.newText) proposals.push({ block: id, from: g.from, to: g.to, oldText: text.slice(g.from, g.to), newText: g.newText, author: g.author, date: g.date, revisions: g.ids });
    }
    return node;
  };

  const blocks: Node[] = [];
  for (const it of items) {
    if (it.kind === "p") blocks.push(paragraph(it.el, "body"));
    else if (it.kind === "table") {
      const t = tables++;
      const tid = alloc();
      owner.set(it.el, tid);
      const rows = it.rows.map((row, ri) => {
        const rid = alloc();
        const cells = row.map((cell, ci) => {
          const cid = alloc();
          return schema.nodes.table_cell.create({ id: cid }, cell.map((p) => paragraph(p, "t" + t + "/" + ri + "/" + ci)));
        });
        return schema.nodes.table_row.create({ id: rid }, cells);
      });
      blocks.push(schema.nodes.table.create({ id: tid, src: t }, rows));
    } else {
      const oid = alloc();
      owner.set(it.el, oid);
      blocks.push(schema.nodes.opaque.create({ id: oid, kind: it.what, label: it.label, ref: null }));
    }
  }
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
    preserved, preservedBlocks: [...preservedBlocks], trackedMarks,
    notes: { footnotes: descendants(body, "w:footnoteReference").length, endnotes: descendants(body, "w:endnoteReference").length },
    comments: { count: kids(commentsRoot).filter((c) => c.name === "w:comment").length, anchors: descendants(body, "w:commentReference").length },
  };
  const pmDoc = schema.nodes.doc.create(null, blocks);
  return { doc: pmDoc, proposals, source };
}
