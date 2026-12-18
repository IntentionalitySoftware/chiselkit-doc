import { openDocx, type DocxDocument } from "docxkeun";
import type { Node } from "prosemirror-model";
import { refuse } from "../errors.ts";
import { LIMITS } from "../limits.ts";
import { schema } from "../schema.ts";
import { blockText } from "../text.ts";
import { bodyOf, groupRevisions, headingOf, inlineNodesOf, paragraphInfo, readParagraph, scanBody, type BodyItem, type Rels } from "./read.ts";
import type { El } from "./xml.ts";

export type Region = { kind: string; block?: string; part?: string; label: string };
export type ImportedProposal = { block: string; from: number; to: number; oldText: string; newText: string; author: string; date: string; revisions: string[] };
export type DocxSource = {
  paragraphs: number;
  rels: Set<string>;
  relMap: Rels;
  parts: Region[];
  /** Container of each source paragraph: "body" or "t<table>/<row>/<cell>". */
  containers: string[];
};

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

/** Convert a package to the model. `alloc` hands out block IDs in document order. */
export function convertDocx(doc: DocxDocument, alloc: () => string) {
  const rels = relsOf(doc);
  const info = paragraphInfo(doc);
  const items: BodyItem[] = scanBody(bodyOf(doc));
  const proposals: ImportedProposal[] = [];
  const containers: string[] = [];
  let src = 0, tables = 0;

  const paragraph = (el: El, container: string): Node => {
    const r = readParagraph(el, rels);
    const pi = info(el);
    const h = headingOf(pi, r);
    const id = alloc();
    const common = { id, src: src++, like: null, style: pi.styleId, list: pi.list, locked: r.locked };
    containers.push(container);
    const content = inlineNodesOf(r);
    const node = h
      ? schema.nodes.heading.create({ ...common, level: h.level, inferred: h.inferred }, content)
      : schema.nodes.paragraph.create(common, content);
    if (!r.locked) {
      const text = blockText(node);
      for (const g of groupRevisions(r)) proposals.push({ block: id, from: g.from, to: g.to, oldText: text.slice(g.from, g.to), newText: g.newText, author: g.author, date: g.date, revisions: g.ids });
    }
    return node;
  };

  const blocks: Node[] = [];
  for (const it of items) {
    if (it.kind === "p") blocks.push(paragraph(it.el, "body"));
    else if (it.kind === "table") {
      const t = tables++;
      const tid = alloc();
      const rows = it.rows.map((row, ri) => {
        const rid = alloc();
        const cells = row.map((cell, ci) => {
          const cid = alloc();
          return schema.nodes.table_cell.create({ id: cid }, cell.map((p) => paragraph(p, "t" + t + "/" + ri + "/" + ci)));
        });
        return schema.nodes.table_row.create({ id: rid }, cells);
      });
      blocks.push(schema.nodes.table.create({ id: tid, src: t }, rows));
    } else blocks.push(schema.nodes.opaque.create({ id: alloc(), kind: it.what, label: it.label, ref: null }));
  }
  if (!blocks.length) refuse("ImportFailed", "the document body has no paragraphs");
  if (blocks.length > LIMITS.maxBlocks) refuse("ImportTooLarge", "too many blocks", { limit: "maxBlocks", max: LIMITS.maxBlocks });

  const parts: Region[] = [];
  for (const sp of doc.storyParts()) parts.push({ kind: sp.kind, part: sp.part, label: sp.kind + (sp.type ? " (" + sp.type + ")" : "") });
  if (doc.parts.comments) parts.push({ kind: "comments", part: doc.parts.comments, label: "comments" });

  const pmDoc = schema.nodes.doc.create(null, blocks);
  return { doc: pmDoc, proposals, source: { paragraphs: src, rels: new Set(rels.keys()), relMap: rels, parts, containers } as DocxSource };
}
