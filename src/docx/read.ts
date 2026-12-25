import type { DocxDocument } from "docxkeun";
import { DocxEditor } from "docxkeun/editor";
import type { Mark, Node } from "prosemirror-model";
import { schema } from "../schema.ts";
import { OBJECT } from "../text.ts";
import { attr, child, descendants, kids, runTextOf, textOf, type El } from "./xml.ts";

export type RevRef = { kind: "insert" | "delete"; id: string; author: string; date: string; el: El };
/** Where one UTF-16 unit of accepted text lives in the XML. */
export type CharRef = { "node": El; offset: number; rev: RevRef | null };
export type PItem =
  | { kind: "text"; text: string; marks: readonly Mark[]; refs: CharRef[] }
  | { kind: "break"; ref: CharRef }
  | { kind: "leaf"; type: "image" | "opaque_inline"; attrs: Record<string, unknown> };
export type PRevision = { kind: "insert" | "delete"; id: string; author: string; date: string; from: number; to: number; text: string };
export type PRead = { items: PItem[]; text: string; refs: (CharRef | null)[]; leaves: Map<number, El[]>; revisions: PRevision[]; locked: string | null; mark: "insert" | "delete" | null };
export type Rels = Map<string, { target: string; external: boolean }>;

const on = (el: El | undefined) => !!el && !["0", "false", "off"].includes(el.attrs["w:val"] ?? "true");

function runMarks(rPr: El | undefined, link: Mark | null): readonly Mark[] {
  let set: readonly Mark[] = [];
  if (on(child(rPr, "w:b"))) set = schema.marks.strong.create().addToSet(set);
  if (on(child(rPr, "w:i"))) set = schema.marks.em.create().addToSet(set);
  if (link) set = link.addToSet(set);
  const u = child(rPr, "w:u");
  if (u && (u.attrs["w:val"] ?? "single") !== "none") set = schema.marks.underline.create().addToSet(set);
  if (on(child(rPr, "w:strike")) || on(child(rPr, "w:dstrike"))) set = schema.marks.strike.create().addToSet(set);
  return set;
}

function imageAttrs(drawing: El, rels: Rels): Record<string, unknown> | null {
  const inline = child(drawing, "wp:inline");
  if (!inline) return null;
  const blip = descendants(inline, "a:blip")[0];
  const rId = blip ? attr(blip, "r:embed") : undefined;
  if (!rId) return null;
  const docPr = child(inline, "wp:docPr");
  const rel = rels.get(rId);
  return { src: rel ? rel.target : null, alt: attr(docPr, "descr") ?? null, title: attr(docPr, "title") ?? null, ref: rId };
}

/** Accepted-view projection of one w:p: pending insertions excluded, pending deletions included. */
export function readParagraph(p: El, rels: Rels): PRead {
  const items: PItem[] = [];
  const revisions: PRevision[] = [];
  let text = "";
  const refs: (CharRef | null)[] = [];
  const leaves = new Map<number, El[]>();
  let locked: string | null = null;
  const lock = (why: string) => { locked ??= why; };
  let field: { depth: number; mode: "instr" | "result"; instr: string; result: string; rev: RevRef | null; nodes: El[] } | null = null;

  const pPr = child(p, "w:pPr");
  const markRPr = child(pPr, "w:rPr");
  if (child(markRPr, "w:moveFrom") || child(markRPr, "w:moveTo")) lock("moveRevision");
  const mark = child(markRPr, "w:ins") ? "insert" : child(markRPr, "w:del") ? "delete" : null;
  if (child(pPr, "w:pPrChange")) lock("formatRevision");

  const pushText = (s: string, marks: readonly Mark[], nd: El, rev: RevRef | null, base = 0) => {
    if (!s) return;
    const last = items[items.length - 1];
    const r: CharRef[] = [];
    for (let i = 0; i < s.length; i++) r.push({ "node": nd, offset: base + i, rev });
    if (last && last.kind === "text" && last.marks.length === marks.length && last.marks.every((m, i) => m.eq(marks[i]))) {
      last.text += s;
      last.refs.push(...r);
    } else items.push({ kind: "text", text: s, marks, refs: r });
    text += s;
    refs.push(...r);
  };
  const pushLeaf = (type: "image" | "opaque_inline", attrs: Record<string, unknown>, rev: RevRef | null, nodes: El[]) => {
    if (rev) lock("revisionObject");
    if (rev?.kind === "insert") return;
    items.push({ kind: "leaf", type, attrs });
    leaves.set(text.length, nodes);
    text += OBJECT;
    refs.push(null);
  };
  const pushBreak = (nd: El, rev: RevRef | null) => {
    if (rev?.kind === "insert") { pendingInsert(rev, "\n"); return; }
    const ref = { "node": nd, offset: 0, rev };
    items.push({ kind: "break", ref });
    text += "\n";
    refs.push(ref);
  };
  const revRecords = new Map<El, PRevision>();
  const record = (rev: RevRef): PRevision => {
    let r = revRecords.get(rev.el);
    if (!r) {
      r = { kind: rev.kind, id: rev.id, author: rev.author, date: rev.date, from: text.length, to: text.length, text: "" };
      revRecords.set(rev.el, r);
      revisions.push(r);
    }
    return r;
  };
  const pendingInsert = (rev: RevRef, s: string) => { record(rev).text += s; };

  const run = (r: El, link: Mark | null, rev: RevRef | null) => {
    const rPr = child(r, "w:rPr");
    if (child(rPr, "w:rPrChange")) lock("formatRevision");
    const marks = runMarks(rPr, link);
    for (const c of kids(r)) {
      const n = c.name;
      if (field && n !== "w:rPr") field.nodes.push(c);
      if (field && n !== "w:fldChar") {
        if (n === "w:instrText" || n === "w:delInstrText") field.instr += textOf(c);
        else if ((n === "w:t" || n === "w:delText") && field.mode === "result") field.result += textOf(c);
        continue;
      }
      switch (n) {
        case "w:rPr": break;
        case "w:t":
        case "w:delText": {
          const s = textOf(c);
          if (rev?.kind === "insert") pendingInsert(rev, s);
          else {
            if (rev) record(rev);
            pushText(s, marks, c, rev);
            if (rev) record(rev).to = text.length;
          }
          break;
        }
        case "w:tab":
        case "w:ptab":
          if (rev?.kind === "insert") pendingInsert(rev, "\t");
          else { if (rev) record(rev); pushText("\t", marks, c, rev); if (rev) record(rev).to = text.length; }
          break;
        case "w:noBreakHyphen":
          if (rev?.kind === "insert") pendingInsert(rev, "\u2011");
          else { if (rev) record(rev); pushText("\u2011", marks, c, rev); if (rev) record(rev).to = text.length; }
          break;
        case "w:br":
        case "w:cr": {
          const type = attr(c, "w:type");
          if (type === "page" || type === "column") pushLeaf("opaque_inline", { kind: "break", label: type, ref: null }, rev, [c]);
          else { if (rev && rev.kind === "delete") record(rev); pushBreak(c, rev); if (rev && rev.kind === "delete") record(rev).to = text.length; }
          break;
        }
        case "w:drawing": {
          const img = imageAttrs(c, rels);
          pushLeaf(img ? "image" : "opaque_inline", img ?? { kind: "drawing", label: "drawing", ref: null }, rev, [c]);
          break;
        }
        case "w:pict":
        case "w:object":
        case "mc:AlternateContent":
          pushLeaf("opaque_inline", { kind: "object", label: n, ref: null }, rev, [c]);
          break;
        case "w:sym":
          pushLeaf("opaque_inline", { kind: "symbol", label: attr(c, "w:char") ?? "", ref: null }, rev, [c]);
          break;
        case "w:footnoteReference":
        case "w:endnoteReference":
          pushLeaf("opaque_inline", { kind: "note", label: n === "w:footnoteReference" ? "footnote" : "endnote", ref: attr(c, "w:id") ?? null }, rev, [c]);
          break;
        case "w:fldChar": {
          const t = attr(c, "w:fldCharType");
          if (t === "begin") {
            if (field) field.depth++;
            else field = { depth: 1, mode: "instr", instr: "", result: "", rev, nodes: [c] };
          } else if (t === "separate" && field && field.depth === 1) field.mode = "result";
          else if (t === "end" && field) {
            field.depth--;
            if (field.depth === 0) {
              const f = field;
              field = null;
              pushLeaf("opaque_inline", { kind: "field", label: f.result, ref: f.instr.trim() }, f.rev ?? rev, f.nodes);
            }
          }
          break;
        }
        default:
          break;
      }
    }
  };

  const visit = (el: El, link: Mark | null, rev: RevRef | null) => {
    for (const c of kids(el)) {
      switch (c.name) {
        case "w:pPr": break;
        case "w:r": run(c, link, rev); break;
        case "w:hyperlink": {
          const rid = attr(c, "r:id");
          const anchor = attr(c, "w:anchor");
          const href = rid ? rels.get(rid)?.target : anchor ? "#" + anchor : undefined;
          visit(c, href ? schema.marks.link.create({ href, title: attr(c, "w:tooltip") ?? null }) : link, rev);
          break;
        }
        case "w:ins":
        case "w:del": {
          if (rev) lock("nestedRevision");
          const r: RevRef = { kind: c.name === "w:ins" ? "insert" : "delete", id: attr(c, "w:id") ?? "", author: attr(c, "w:author") ?? "", date: attr(c, "w:date") ?? "", el: c };
          record(r);
          visit(c, link, r);
          break;
        }
        case "w:moveFrom":
        case "w:moveTo":
          lock("moveRevision");
          visit(c, link, rev);
          break;
        case "w:fldSimple":
          pushLeaf("opaque_inline", { kind: "field", label: runTextOf(c), ref: (attr(c, "w:instr") ?? "").trim() }, rev, [c]);
          break;
        case "w:sdt":
          pushLeaf("opaque_inline", { kind: "contentControl", label: runTextOf(c), ref: null }, rev, [c]);
          break;
        case "m:oMath":
        case "m:oMathPara":
          pushLeaf("opaque_inline", { kind: "math", label: "math", ref: null }, rev, [c]);
          break;
        case "mc:AlternateContent":
          pushLeaf("opaque_inline", { kind: "object", label: c.name, ref: null }, rev, [c]);
          break;
        case "w:smartTag":
        case "w:customXml":
        case "w:dir":
        case "w:bdo":
          visit(c, link, rev);
          break;
        default:
          if (descendants(c, "w:t").length) pushLeaf("opaque_inline", { kind: "unknown", label: c.name, ref: null }, rev, [c]);
          break;
      }
    }
  };
  visit(p, null, null);
  if (field) lock("openField");
  return { items, text, refs, leaves, revisions, locked, mark };
}

export function inlineNodesOf(r: PRead): Node[] {
  const out: Node[] = [];
  for (const it of r.items) {
    if (it.kind === "text") out.push(schema.text(it.text, it.marks));
    else if (it.kind === "break") out.push(schema.nodes.hard_break.create());
    else out.push(schema.nodes[it.type].create(it.attrs));
  }
  return out;
}

/** Group revisions: one author, one date, adjacent with no unrevised text between them. */
export function groupRevisions(r: PRead): { from: number; to: number; author: string; date: string; ids: string[]; newText: string }[] {
  const groups: { from: number; to: number; author: string; date: string; ids: string[]; newText: string }[] = [];
  for (const rev of r.revisions) {
    const last = groups[groups.length - 1];
    if (last && last.author === rev.author && last.date === rev.date && rev.from === last.to) {
      last.to = rev.to;
      last.ids.push(rev.id);
      if (rev.kind === "insert") last.newText += rev.text;
    } else groups.push({ from: rev.from, to: rev.to, author: rev.author, date: rev.date, ids: [rev.id], newText: rev.kind === "insert" ? rev.text : "" });
  }
  return groups;
}

// ---- body structure ------------------------------------------------------------------------
export type BodyItem =
  | { kind: "p"; el: El }
  | { kind: "table"; el: El; rows: El[][][] }
  | { kind: "opaque"; el: El; what: string; label: string };

function simpleTable(tbl: El): El[][][] | null {
  const rows: El[][][] = [];
  for (const tr of kids(tbl)) {
    if (tr.name === "w:tblPr" || tr.name === "w:tblGrid") continue;
    if (tr.name !== "w:tr") return null;
    if (child(child(tr, "w:trPr"), "w:ins") || child(child(tr, "w:trPr"), "w:del")) return null;
    const cells: El[][] = [];
    for (const tc of kids(tr)) {
      if (tc.name === "w:trPr" || tc.name === "w:tblPrEx") continue;
      if (tc.name !== "w:tc") return null;
      const tcPr = child(tc, "w:tcPr");
      const span = Number(attr(child(tcPr, "w:gridSpan"), "w:val") ?? "1");
      if (span !== 1 || child(tcPr, "w:vMerge") || child(tcPr, "w:hMerge")) return null;
      const ps: El[] = [];
      for (const c of kids(tc)) {
        if (c.name === "w:tcPr") continue;
        if (c.name !== "w:p") return null;
        ps.push(c);
      }
      if (!ps.length) return null;
      cells.push(ps);
    }
    if (!cells.length) return null;
    rows.push(cells);
  }
  return rows.length ? rows : null;
}

export function scanBody(body: El): BodyItem[] {
  const out: BodyItem[] = [];
  for (const c of kids(body)) {
    if (c.name === "w:p") out.push({ kind: "p", el: c });
    else if (c.name === "w:tbl") {
      const rows = simpleTable(c);
      out.push(rows ? { kind: "table", el: c, rows } : { kind: "opaque", el: c, what: "table", label: runTextOf(c).slice(0, 80) });
    } else if (c.name === "w:sectPr") continue;
    else if (c.name === "w:sdt") out.push({ kind: "opaque", el: c, what: "contentControl", label: runTextOf(c).slice(0, 80) });
    else if (descendants(c, "w:p").length || descendants(c, "w:t").length) out.push({ kind: "opaque", el: c, what: c.name, label: runTextOf(c).slice(0, 80) });
  }
  return out;
}

/** Source paragraphs in order: the ordinal is a paragraph's `src`. Tables count in reading order. */
export function sourceParagraphs(items: BodyItem[]): El[] {
  const out: El[] = [];
  let t = 0;
  for (const it of items) {
    if (it.kind === "p") out.push(it.el);
    else if (it.kind === "table") { t++; for (const row of it.rows) for (const cell of row) out.push(...cell); }
  }
  return out;
}

export function bodyOf(doc: DocxDocument): El {
  const body = child(doc.documentXml.root as unknown as El, "w:body");
  if (!body) throw new Error("document has no w:body");
  return body;
}

export type ParaInfo = { styleId: string | null; styleName: string | null; outline: number | null; list: { level: number; label: string | null } | null };
/**
 * Style, outline and list of each paragraph, as docxkeun reads them. It leaves out paragraphs whose mark is
 * deleted and counts inserted ones, so Doc's own open clauses are shown to it as undecided: `struck` marks are
 * set aside while it reads and `inserted` paragraphs take no list number.
 */
export function paragraphInfo(doc: DocxDocument, struck: Set<El> = new Set(), inserted: Set<El> = new Set()): (el: El) => ParaInfo {
  const ed = new DocxEditor(doc, undefined, { trackChanges: false });
  const marks = [...struck].flatMap((p) => { const rPr = child(child(p, "w:pPr"), "w:rPr"), del = child(rPr, "w:del"); return rPr && del ? [{ rPr, del, at: rPr.children.indexOf(del) }] : []; });
  for (const m of marks) m.rPr.children.splice(m.at, 1);
  const all = ed.paragraphs();
  for (const m of marks) m.rPr.children.splice(m.at, 0, m.del);
  const byEl = new Map<any, any>(all.map((p) => [p.el, p]));
  if (inserted.size) ed.paragraphs = () => all.filter((p) => !inserted.has(p.el as unknown as El));
  const labels = ed.listItems();
  return (el: El) => {
    const dp = byEl.get(el);
    const styleId = attr(child(child(el, "w:pPr"), "w:pStyle"), "w:val") ?? null;
    const styleName = (doc.styles.get(styleId ?? dp?.styleId) as any)?.name ?? null;
    const outline = dp?.props?.outlineLevel ?? null;
    const list = dp?.numbering ? { level: dp.numbering.ilvl, label: (labels.get(el as any) as any)?.label ?? null } : null;
    return { styleId, styleName, outline: typeof outline === "number" ? outline : null, list };
  };
}

/** Heading level for a paragraph, and whether it was inferred from a numbered bold clause title. */
export function headingOf(info: ParaInfo, r: PRead): { level: number; inferred: boolean } | null {
  if (info.outline !== null && info.outline < 9) return { level: Math.min(info.outline + 1, 6), inferred: false };
  const name = info.styleName ?? info.styleId ?? "";
  const m = /^heading\s*([1-9])$/i.exec(name);
  if (m) return { level: Math.min(Number(m[1]), 6), inferred: false };
  if (/^title$/i.test(name)) return { level: 1, inferred: false };
  if (info.list && isClauseTitle(r.text) && r.items.every((it) => it.kind === "text" && (!it.text.trim() || it.marks.some((mk) => mk.type.name === "strong"))))
    return { level: Math.min(info.list.level + 1, 6), inferred: true };
  return null;
}
/** Text that reads as a clause title when it is numbered and bold. */
export function isClauseTitle(text: string): boolean {
  const trimmed = text.trim();
  return trimmed.length > 0 && trimmed.length <= 80 && /\p{L}/u.test(trimmed) && !/[.:;,]$/.test(trimmed);
}
