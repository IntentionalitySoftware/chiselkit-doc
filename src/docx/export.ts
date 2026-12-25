import type { Node } from "prosemirror-model";
import { refuse } from "../errors.ts";
import { IMPORTED } from "../limits.ts";
import { canonical } from "../hash.ts";
import { gapKey, placeOf, planClauses, type Clause } from "../clauses.ts";
import { inlineFromJSON, table } from "../model.ts";
import { schema } from "../schema.ts";
import { inlineJSON, OBJECT, type Inline, type MarkJSON } from "../text.ts";
import { clauseSum, SUM_ATTR } from "./clauses.ts";
import { convertDocx, openPackage, type DocxSource } from "./import.ts";
import { readParagraph, scanBody, type BodyItem, type PRead } from "./read.ts";
import { entryData, readZip, spliceZip } from "./zip.ts";
import { cloneTree, findAll, insertAfter, insertAt, insertBefore, isX, make, markDirty, parseXml, remove, rename, serialize, setAttr, textNode, unwrap, xkids, type XEl } from "./xtree.ts";
import type { El } from "./xml.ts";

export type ExportProposal = { id: string; status: string; stale: boolean; block: string; from: number; to: number; oldText: string; newText: string; author: string; createdAt: string; source: "core" | typeof IMPORTED; revisions: string[]; clause?: Clause };
type Insertion = Extract<Clause, { op: "insert" }>;
export type ExportInput = { bytes: Uint8Array; source: DocxSource; base: Node; doc: Node; proposals: ExportProposal[]; mode: "tracked" | "clean" };

const unsupported = (reason: string, blocks: string[], message: string): never => refuse("ExportUnsupported", message, { reason, blocks });
const REVISION = new Set(["w:ins", "w:del"]);
const ANNOTATIONS = ["w:commentRangeStart", "w:commentRangeEnd", "w:commentReference"];
const CLIMB = new Set(["w:ins", "w:del", "w:moveFrom", "w:moveTo", "w:fldSimple", "w:sdtContent", "w:sdt"]);
const RPR_ORDER = ["w:rStyle", "w:rFonts", "w:b", "w:bCs", "w:i", "w:iCs", "w:caps", "w:smallCaps", "w:strike", "w:dstrike", "w:outline", "w:shadow", "w:emboss", "w:imprint", "w:noProof", "w:snapToGrid", "w:vanish", "w:webHidden", "w:color", "w:spacing", "w:w", "w:kern", "w:position", "w:sz", "w:szCs", "w:highlight", "w:u", "w:effect", "w:bdr", "w:shd", "w:fitText", "w:vertAlign", "w:rtl", "w:cs", "w:em", "w:lang", "w:eastAsianLayout", "w:specVanish", "w:oMath"];
const PH = "\uE000";

const xchild = (el: XEl | null | undefined, name: string): XEl | undefined => (el ? xkids(el).find((c) => c.name === name) : undefined);
const content = (el: XEl) => xkids(el).filter((c) => !c.name.endsWith("Pr"));
const isOn = (el: XEl | undefined) => !!el && !["0", "false", "off", "none"].includes(el.attrs["w:val"] ?? "true");
const read = (p: XEl, rels: DocxSource["relMap"]): PRead => readParagraph(p as unknown as El, rels);

/** Write an export of `doc` over the source package (p1 §9). */
export async function exportDocx(inp: ExportInput): Promise<{ bytes: Uint8Array; revisions: Record<string, string[]> }> {
  const { bytes, source, base, doc, mode } = inp;
  const rels = source.relMap;
  const pending = inp.proposals.filter((p) => p.status === "pending");
  if (mode === "tracked") {
    const stale = pending.filter((p) => p.stale);
    if (stale.length) refuse("StaleProposals", "stale proposals cannot be exported as tracked changes; accept, reject or propose again", { proposals: stale.map((p) => p.id) });
  }
  const codeBlocks: string[] = [];
  doc.descendants((n) => { if (n.type.name === "code_block") codeBlocks.push(n.attrs.id); return !n.isTextblock; });
  if (codeBlocks.length) unsupported("codeBlock", codeBlocks, "code blocks have no DOCX form");

  const zip = readZip(bytes);
  const entry = zip.entries.find((e) => e.name === "word/document.xml");
  if (!entry) return unsupported("noSource", [], "the source package has no word/document.xml");
  const xml = new TextDecoder("utf-8", { ignoreBOM: true }).decode(entryData(bytes, entry));
  const root = parseXml(xml);
  const body = xchild(xchild(root, "w:document"), "w:body");
  if (!body) return unsupported("noSource", [], "the source has no document body");
  const items = scanBody(body as unknown as El) as unknown as (BodyItem & { el: XEl })[];

  // Source paragraphs and their XML elements, in import order.
  const srcEl: XEl[] = [];
  const bodyIndex = new Map<string, number>();
  const tableItems: { el: XEl; rows: XEl[][][] }[] = [];
  let opaqueCount = 0;
  items.forEach((it, i) => {
    if (it.kind === "p") { bodyIndex.set("p" + srcEl.length, i); srcEl.push(it.el); }
    else if (it.kind === "table") {
      bodyIndex.set("t" + tableItems.length, i);
      tableItems.push({ el: it.el, rows: it.rows as unknown as XEl[][][] });
      for (const row of it.rows) for (const cell of row) srcEl.push(...(cell as unknown as XEl[]));
    } else bodyIndex.set("o" + opaqueCount++, i);
  });
  if (srcEl.length !== source.paragraphs) unsupported("noSource", [], "the source package does not match what was imported");

  const baseT = table(base);
  const baseBySrc = new Map<number, Node>();
  const baseTable = new Map<number, Node>();
  for (const id of baseT.order) {
    const n = baseT.info.get(id)!.node;
    if (n.type.name === "table") baseTable.set(n.attrs.src, n);
    else if (n.isTextblock && n.attrs.src !== null) baseBySrc.set(n.attrs.src, n);
  }

  // How each imported revision is written: kept (pending, tracked, still anchored to that block), accepted or rejected.
  const treatment = new Map<string, { how: "accept" | "reject" | "keep"; block: string; clause: boolean }>();
  for (const p of inp.proposals) {
    if (p.source !== IMPORTED) continue;
    const how = p.status === "accepted" ? "accept" : p.status === "pending" && mode === "tracked" ? "keep" : "reject";
    for (const r of p.revisions) treatment.set(r, { how, block: p.block, clause: !!p.clause });
  }
  const corePending = new Map<string, ExportProposal[]>();
  if (mode === "tracked") for (const p of pending) if (p.source === "core" && !p.clause) (corePending.get(p.block) ?? corePending.set(p.block, []).get(p.block)!).push(p);

  // Clauses (p3b §4): the paragraphs an insertion adds, where each open one goes and the marks that carry it.
  const clauses = mode === "tracked" ? pending.filter((p) => p.clause) : [];
  const plan = planClauses(doc, source, clauses);
  if (plan.blocked.size) unsupported("clauseBoundary", [...plan.blocked.values()].map((x) => x.block), "an open clause has no paragraph mark left to carry it; decide it, or propose it again");
  const ownClauses = new Map(clauses.filter((p) => p.source === "core").map((p) => [p.id, p]));
  const strikes = new Map<string, ExportProposal>();
  const insertions = new Map<string, ExportProposal[]>();
  for (const p of clauses) {
    const at = placeOf(doc, p)!;
    if (p.clause!.op === "strike") { if (ownClauses.has(p.id)) for (const id of p.clause!.blocks) strikes.set(id, p); continue; }
    const key = gapKey(at.parent, at.index);
    const list = insertions.get(key) ?? insertions.set(key, []).get(key)!;
    if (p.clause!.side === "after") list.splice(list.filter((x) => (x.clause as Insertion).side === "after").length, 0, p); else list.push(p);
  }
  const added = new Set<string>();
  for (const p of inp.proposals) if (p.clause?.op === "insert") for (const b of p.clause.blocks) {
    if (typeof b.attrs.src === "number") baseBySrc.set(b.attrs.src, schema.nodes[b.type].create({ ...b.attrs, id: b.id }));
    else added.add(b.id);
  }

  const phOwner: string[] = [];
  const placeholder = (proposal: string) => { phOwner.push(proposal); return PH + (phOwner.length - 1) + PH; };

  // ---- one paragraph ------------------------------------------------------------------------
  const linkOf = (el: XEl | null, stop: XEl): string | null => {
    for (let e = el; e && e !== stop; e = e.parent) if (e.name === "w:hyperlink") {
      const rid = e.attrs["r:id"];
      return rid ? rels.get(rid)?.target ?? null : e.attrs["w:anchor"] ? "#" + e.attrs["w:anchor"] : null;
    }
    return null;
  };
  const nodeAt = (r: PRead, i: number, last = false): XEl | null => {
    const ref = r.refs[i];
    if (ref) return ref.node as unknown as XEl;
    const ls = r.leaves.get(i) as unknown as XEl[] | undefined;
    return ls ? ls[last ? ls.length - 1 : 0] : null;
  };
  const runAt = (r: PRead, i: number): XEl | null => {
    const n = i >= 0 ? nodeAt(r, i) : null;
    return n && n.parent && n.parent.name === "w:r" ? n.parent : null;
  };
  const unitAt = (r: PRead, i: number, last: boolean): XEl => {
    const n = nodeAt(r, i, last)!;
    return n.parent && n.parent.name === "w:r" ? n.parent : n;
  };

  function splitAt(P: XEl, k: number) {
    const r = read(P, rels);
    if (k <= 0 || k >= r.text.length) return;
    let node = nodeAt(r, k)!;
    const off = r.refs[k]?.offset ?? 0;
    if (off > 0) {
      const value = node.children.map((c) => (c.type === "text" ? c.value : "")).join("");
      const right = make(node.name, { "xml:space": "preserve" }, [textNode(value.slice(off))]);
      node.children = [];
      insertAt(node, 0, [textNode(value.slice(0, off))]);
      setAttr(node, "xml:space", "preserve");
      insertAfter(node, [right]);
      node = right;
    }
    const run = node.parent!;
    if (run.name !== "w:r") return;
    const idx = run.children.indexOf(node);
    if (!run.children.slice(0, idx).some((c) => isX(c) && c.name !== "w:rPr")) return;
    const moved = run.children.splice(idx);
    markDirty(run);
    const rPr = xchild(run, "w:rPr");
    const r2 = make("w:r", { ...run.attrs }, [...(rPr ? [cloneTree(rPr)] : []), ...moved]);
    insertAfter(run, [r2]);
  }

  function prune(el: XEl | null, P: XEl) {
    while (el && el !== P && content(el).length === 0) {
      const up = el.parent;
      remove(el);
      el = up;
    }
  }

  function rPrFor(tpl: XEl | null, marks: MarkJSON[], block: string): XEl | null {
    const has = (t: string) => marks.some((m) => m.type === t);
    if (has("code")) unsupported("marks", [block], "code formatting has no DOCX form");
    const rPr = tpl ? cloneTree(tpl) : make("w:rPr");
    const want: [string, boolean][] = [["w:b", has("strong")], ["w:i", has("em")], ["w:u", has("underline")], ["w:strike", has("strike")]];
    for (const [tag, on] of want) {
      const cur = xchild(rPr, tag);
      const now = tag === "w:strike" ? isOn(cur) || isOn(xchild(rPr, "w:dstrike")) : isOn(cur);
      if (now === on) continue;
      if (cur) remove(cur);
      if (tag === "w:strike" && !on) { const d = xchild(rPr, "w:dstrike"); if (d) remove(d); }
      if (on) {
        const el = make(tag, tag === "w:u" ? { "w:val": "single" } : {});
        const rank = RPR_ORDER.indexOf(tag);
        const after = xkids(rPr).find((c) => RPR_ORDER.indexOf(c.name) > rank);
        if (after) insertBefore(after, [el]); else insertAt(rPr, rPr.children.length, [el]);
      }
    }
    return xkids(rPr).length ? rPr : null;
  }

  function runContent(text: string): XEl[] {
    const out: XEl[] = [];
    for (const part of text.split(/(\n|\t|\u2011)/)) {
      if (!part) continue;
      if (part === "\n") out.push(make("w:br"));
      else if (part === "\t") out.push(make("w:tab"));
      else if (part === "\u2011") out.push(make("w:noBreakHyphen"));
      else out.push(make("w:t", { "xml:space": "preserve" }, [textNode(part)]));
    }
    return out;
  }

  function buildRuns(seg: Inline[], tpl: XEl | null, block: string): { runs: XEl[]; link: string | null } {
    const runs: XEl[] = [];
    const links = new Set<string | null>();
    for (const it of seg) {
      if ("text" in it) {
        const marks = it.marks ?? [];
        const link = marks.find((m) => m.type === "link");
        links.add(link ? link.href! : null);
        const rPr = rPrFor(tpl, marks, block);
        runs.push(make("w:r", {}, [...(rPr ? [rPr] : []), ...runContent(it.text)]));
      } else if (it.type === "hard_break") {
        const rPr = rPrFor(tpl, [], block);
        links.add(null);
        runs.push(make("w:r", {}, [...(rPr ? [rPr] : []), make("w:br")]));
      } else unsupported("leaf", [block], "new images and preserved objects cannot be written to DOCX");
    }
    if (links.size > 1) unsupported("link", [block], "mixed link and plain text in one insertion");
    return { runs, link: links.size ? [...links][0] : null };
  }

  /** Insert nodes at accepted-text offset `a` of P (a run boundary), inside a hyperlink only when `link` names it. */
  function place(P: XEl, a: number, nodes: XEl[], link: string | null, block: string) {
    const r = read(P, rels);
    let ref: XEl | null = null;
    let side: "after" | "before" | "append" = "append";
    if (a > 0) { ref = unitAt(r, a - 1, true); side = "after"; }
    else if (r.text.length) { ref = unitAt(r, 0, false); side = "before"; }
    let container = ref ? ref.parent! : P;
    while (container !== P) {
      const hyper = container.name === "w:hyperlink";
      if (!CLIMB.has(container.name) && !(hyper && linkOf(container, P) !== link)) break;
      const ks = content(container);
      if ((side === "after" && ks[ks.length - 1] !== ref) || (side === "before" && ks[0] !== ref)) unsupported("link", [block], "the insertion splits a link or preserved region");
      ref = container;
      container = container.parent!;
    }
    if (link !== null && linkOf(container, P) !== link) unsupported("link", [block], "new links cannot be written to DOCX");
    if (side === "after") insertAfter(ref!, nodes);
    else if (side === "before") insertBefore(ref!, nodes);
    else insertAt(P, P.children.length, nodes);
  }

  function applyHunk(P: XEl, a: number, b: number, seg: Inline[], block: string) {
    let r = read(P, rels);
    const tplRun = runAt(r, b > a ? a : a > 0 ? a - 1 : r.text.length ? 0 : -1);
    const tpl = xchild(tplRun, "w:rPr") ?? null;
    const tplCopy = tpl ? cloneTree(tpl) : null;
    if (b > a) {
      splitAt(P, a);
      splitAt(P, b);
      r = read(P, rels);
      const nodes = new Set<XEl>();
      for (let i = a; i < b; i++) {
        const ref = r.refs[i];
        if (ref) nodes.add(ref.node as unknown as XEl);
        else for (const n of (r.leaves.get(i) ?? []) as unknown as XEl[]) nodes.add(n);
      }
      for (const n of nodes) { const up = n.parent; remove(n); prune(up, P); }
    }
    if (!seg.length) return;
    splitAt(P, a);
    const { runs, link } = buildRuns(seg, tplCopy, block);
    place(P, a, runs, link, block);
  }

  function applyProposal(P: XEl, p: ExportProposal) {
    let r = read(P, rels);
    const tplRun = runAt(r, p.to > p.from ? p.from : p.from > 0 ? p.from - 1 : r.text.length ? 0 : -1);
    const tpl = xchild(tplRun, "w:rPr");
    const link = linkOf(tplRun, P);
    let lastDel: XEl | null = null;
    if (p.to > p.from) {
      splitAt(P, p.from);
      splitAt(P, p.to);
      r = read(P, rels);
      const runs: XEl[] = [];
      for (let i = p.from; i < p.to; i++) {
        const run = runAt(r, i);
        if (!run) unsupported("leaf", [p.block], "a proposal covers content that is not text");
        if (!runs.includes(run!)) runs.push(run!);
      }
      for (const run of runs) {
        const del = make("w:del", { "w:id": placeholder(p.id), "w:author": p.author, "w:date": p.createdAt });
        insertBefore(run, [del]);
        remove(run);
        insertAt(del, 0, [run]);
        for (const t of findAll(run, "w:t")) rename(t, "w:delText");
        for (const t of findAll(run, "w:instrText")) rename(t, "w:delInstrText");
        lastDel = del;
      }
    }
    if (!p.newText) return;
    const run = make("w:r", {}, [...(tpl ? [cloneTree(tpl)] : []), ...runContent(p.newText)]);
    const ins = make("w:ins", { "w:id": placeholder(p.id), "w:author": p.author, "w:date": p.createdAt }, [run]);
    if (lastDel) insertAfter(lastDel, [ins]);
    else { splitAt(P, p.from); place(P, p.from, [ins], link, p.block); }
  }

  const revisionOf = (p: ExportProposal) => ({ "w:id": placeholder(p.id), "w:author": p.author, "w:date": p.createdAt });

  /** Track a paragraph's own mark (w:pPr/w:rPr). */
  function trackMark(P: XEl, name: "w:ins" | "w:del", p: ExportProposal) {
    let pPr = xchild(P, "w:pPr");
    if (!pPr) insertAt(P, 0, [pPr = make("w:pPr")]);
    let rPr = xchild(pPr, "w:rPr");
    if (!rPr) {
      rPr = make("w:rPr");
      const after = xkids(pPr).find((c) => c.name === "w:sectPr" || c.name === "w:pPrChange");
      if (after) insertBefore(after, [rPr]); else insertAt(pPr, pPr.children.length, [rPr]);
    }
    insertAt(rPr, 0, [make(name, revisionOf(p))]);
  }
  /** Make a tracked mark an ordinary one again. */
  function clearMark(rv: XEl) {
    const rPr = rv.parent!, pPr = rPr.parent!;
    remove(rv);
    if (xkids(rPr).length) return;
    remove(rPr);
    if (!xkids(pPr).length) remove(pPr);
  }

  function strikeRuns(P: XEl, p: ExportProposal) {
    let del: XEl | null = null;
    for (const run of findAll(P, "w:r")) {
      const up = run.parent!;
      const joined: boolean = !!del && del.parent === up && up.children[up.children.indexOf(run) - 1] === del;
      if (!joined) { del = make("w:del", revisionOf(p)); insertBefore(run, [del]); }
      remove(run);
      insertAt(del!, del!.children.length, [run]);
      for (const t of findAll(run, "w:t")) rename(t, "w:delText");
    }
  }

  /** Open text proposals, a struck clause's runs and the mark a clause tracks. */
  function finish(P: XEl, n: Node): string {
    const block = n.attrs.id as string;
    for (const p of [...(corePending.get(block) ?? [])].sort((x, y) => y.from - x.from)) applyProposal(P, p);
    const mark = plan.marks.get(block);
    const owner = mark && ownClauses.get(mark.proposal);
    if (owner) trackMark(P, mark!.kind === "insert" ? "w:ins" : "w:del", owner);
    const strike = strikes.get(block);
    if (strike) {
      strikeRuns(P, strike);
      setAttr(P, SUM_ATTR.strike, clauseSum("strike", strike.author, strike.createdAt, strike.oldText));
    }
    return serialize(P);
  }

  function paragraphXml(n: Node, srcP: XEl, derived: boolean): string {
    const block = n.attrs.id as string;
    const P = cloneTree(srcP, null);
    for (const rv of [...findAll(P, "w:ins"), ...findAll(P, "w:del")]) {
      let inProps = false;
      for (let e = rv.parent; e && e !== P; e = e.parent) if (e.name.endsWith("Pr")) inProps = true;
      if (!rv.parent) continue;
      const t = treatment.get(rv.attrs["w:id"] ?? "");
      if (t?.clause) {
        if (t.how === "keep" && !derived) continue;
        if (rv.name === "w:del" && P.attrs[SUM_ATTR.strike] !== undefined) setAttr(P, SUM_ATTR.strike, null);
        if (inProps) { clearMark(rv); continue; }
      }
      if (inProps || !t) continue;
      const how = t.how === "keep" && t.block !== block ? "reject" : t.how;
      if (how === "keep") continue;
      const isIns = rv.name === "w:ins";
      if ((how === "accept") === isIns) {
        if (!isIns) { for (const x of findAll(rv, "w:delText")) rename(x, "w:t"); for (const x of findAll(rv, "w:delInstrText")) rename(x, "w:instrText"); }
        unwrap(rv);
      } else remove(rv);
    }
    if (derived) {
      for (const name of ["w:bookmarkStart", "w:bookmarkEnd", "w:commentRangeStart", "w:commentRangeEnd", "w:commentReference"]) for (const x of findAll(P, name)) { const up = x.parent; remove(x); prune(up, P); }
      const sect = xchild(xchild(P, "w:pPr"), "w:sectPr");
      if (sect) remove(sect);
      for (const k of Object.keys(P.attrs)) if (k.startsWith("w14:")) setAttr(P, k, null);
    }
    // Direct changes: token diff between the written paragraph and the model block.
    const target = inlineJSON(n);
    const want = units(target);
    const have = units(itemsInline(read(P, rels)));
    const hunks = diffUnits(have, want);
    for (let h = hunks.length - 1; h >= 0; h--) {
      const [a, b, c, d] = hunks[h];
      applyHunk(P, a, b, sliceInline(target, c, d), block);
    }
    return finish(P, n);
  }

  function templateFor(n: Node, siblings: readonly Node[], index: number): XEl | null {
    const heading = n.type.name === "heading";
    let allStrong = n.childCount > 0;
    n.forEach((c) => { if (!c.isText || !c.marks.some((m) => m.type.name === "strong")) allStrong = false; });
    const fits = (m: Node) => m.type === n.type && (!heading || m.attrs.level === n.attrs.level) && !(heading && m.attrs.inferred && !allStrong);
    const srcOf = (m: Node): number | null => (m.attrs.src ?? m.attrs.like ?? null);
    for (let j = index - 1; j >= 0; j--) { const m = siblings[j]; if (m.isTextblock && fits(m) && srcOf(m) !== null) return srcEl[srcOf(m)!]; }
    for (let j = index + 1; j < siblings.length; j++) { const m = siblings[j]; if (m.isTextblock && fits(m) && srcOf(m) !== null) return srcEl[srcOf(m)!]; }
    if (heading) for (const [k, m] of baseBySrc) if (fits(m)) return srcEl[k];
    return null;
  }

  function newParagraphXml(n: Node, siblings: readonly Node[], index: number): string {
    const heading = n.type.name === "heading";
    const tplP = templateFor(n, siblings, index);
    if (heading && !tplP) unsupported("blockType", [n.attrs.id], "no heading of this level whose style could be copied");
    let firstRPr: XEl | null = null;
    if (tplP) {
      const tr = read(tplP, rels);
      for (let i = 0; i < tr.text.length && !firstRPr; i++) if (tr.refs[i]) firstRPr = xchild((tr.refs[i]!.node as unknown as XEl).parent, "w:rPr") ?? null;
    }
    return finish(buildParagraph(n, tplP, firstRPr, heading), n);
  }

  /** A new paragraph with a template's paragraph properties and one run format. */
  function buildParagraph(n: Node, tplP: XEl | null, rPr: XEl | null, numbered: boolean): XEl {
    const children: XEl[] = [];
    const pPr = xchild(tplP, "w:pPr");
    if (pPr) {
      const copy = cloneTree(pPr);
      for (const name of ["w:sectPr", "w:pPrChange", "w:rPrChange", "w:ins", "w:del", "w:moveFrom", "w:moveTo", ...(numbered ? [] : ["w:numPr"])]) for (const x of findAll(copy, name)) remove(x);
      children.push(copy);
    }
    const P = make("w:p", {}, children);
    const { runs, link } = buildRuns(inlineJSON(n), rPr ? cloneTree(rPr) : null, n.attrs.id);
    if (link !== null) unsupported("link", [n.attrs.id], "new links cannot be written to DOCX");
    insertAt(P, P.children.length, runs);
    return P;
  }

  /** The run format a clause paragraph takes from the paragraph it is like: its first character's outside links. */
  function formatOf(tplP: XEl): XEl | null {
    const r = read(tplP, rels);
    const inLink = (run: XEl) => { for (let e = run.parent; e && e !== tplP; e = e.parent) if (e.name === "w:hyperlink") return true; return false; };
    const accepted = r.refs.flatMap((x) => { const run = x && (x.node as unknown as XEl).parent; return run && run.name === "w:r" ? [run] : []; });
    const run = [...accepted, ...findAll(tplP, "w:r").filter((x) => xchild(x, "w:t"))].find((x) => !inLink(x));
    if (run) return xchild(run, "w:rPr") ?? null;
    const mark = xchild(xchild(tplP, "w:pPr"), "w:rPr");
    if (!mark) return null;
    const copy = cloneTree(mark);
    for (const x of xkids(copy)) if (/^w:(ins|del|moveFrom|moveTo|rPrChange)$/.test(x.name)) remove(x);
    return copy;
  }
  const likeParagraph = (n: Node) => {
    const tplP = srcEl[n.attrs.like as number];
    const P = buildParagraph(n, tplP, formatOf(tplP), true);
    const pPr = xchild(P, "w:pPr"), mark = xchild(pPr, "w:rPr");
    if (mark && !xkids(mark).length) remove(mark);
    if (pPr && !xkids(pPr).length) remove(pPr);
    return P;
  };

  /** An open insertion's paragraphs: text and mark inside w:ins (p3b §4). */
  function insertionXml(p: ExportProposal): string {
    const blocks = (p.clause as Insertion).blocks;
    return blocks.map((b, i) => {
      const P = likeParagraph(schema.nodes[b.type].create({ ...b.attrs, id: b.id }, inlineFromJSON(b.content, false, "clause")));
      if (!(plan.previous.has(p.id) && i === blocks.length - 1)) trackMark(P, "w:ins", p);
      const runs = xkids(P).filter((x) => x.name !== "w:pPr");
      const ins = make("w:ins", revisionOf(p));
      insertBefore(runs[0], [ins]);
      for (const run of runs) { remove(run); insertAt(ins, ins.children.length, [run]); }
      setAttr(P, SUM_ATTR.insert, clauseSum("insert", p.author, p.createdAt, p.newText));
      return serialize(P);
    }).join("");
  }

  // ---- structure ------------------------------------------------------------------------------
  type Op = { start: number; end: number; text: string; kind: number; seq: number };
  const ops: Op[] = [];
  const keep = new Set<XEl>();
  const add = (start: number, end: number, text: string, kind: number) => ops.push({ start, end, text, kind, seq: ops.length });

  function textblockAt(n: Node, siblings: readonly Node[], i: number, container: string, last: { end: number; idx: number }, indexOf: (k: number) => number) {
    const block = n.attrs.id as string;
    const src = n.attrs.src as number | null;
    if (src !== null) {
      const el = srcEl[src];
      const b = baseBySrc.get(src);
      if (!el || !b || source.containers[src] !== container) unsupported("move", [block], "moved paragraphs cannot be written to DOCX");
      const idx = indexOf(src);
      if (idx <= last.idx) unsupported("move", [block], "moved paragraphs cannot be written to DOCX");
      if (b!.type !== n.type || (n.type.name === "heading" && b!.attrs.level !== n.attrs.level)) unsupported("blockType", [block], "changing a paragraph's type or level is not written to DOCX");
      keep.add(el);
      const out = paragraphXml(n, el, false);
      if (out !== xml.slice(el.start, el.end)) add(el.start, el.end, out, 1);
      last.end = el.end;
      last.idx = idx;
      return;
    }
    const like = n.attrs.like as number | null;
    let out: string;
    if (like !== null && added.has(block)) out = finish(likeParagraph(n), n);
    else if (like !== null && srcEl[like] && baseBySrc.get(like)) {
      const b = baseBySrc.get(like)!;
      if (b.type !== n.type || (n.type.name === "heading" && b.attrs.level !== n.attrs.level)) unsupported("blockType", [block], "changing a paragraph's type or level is not written to DOCX");
      out = paragraphXml(n, srcEl[like], true);
    } else out = newParagraphXml(n, siblings, i);
    add(last.end, last.end, out, 0);
  }

  function container(children: readonly Node[], name: string, firstStart: number, origEls: XEl[], indexOf: (k: number) => number, bodyLevel: boolean, parent: string | null) {
    const last = { end: firstStart, idx: -1 };
    let opaque = 0;
    const insertionsAt = (i: number) => {
      for (const p of insertions.get(gapKey(parent, i)) ?? []) {
        if (ownClauses.has(p.id)) { add(last.end, last.end, insertionXml(p), 0); continue; }
        for (const b of (p.clause as Insertion).blocks) {
          const k = b.attrs.src as number, idx = indexOf(k);
          if (source.containers[k] !== name || idx <= last.idx) unsupported("clauseBoundary", [p.block], "content moved around an open clause cannot be written to DOCX");
          keep.add(srcEl[k]);
          last.end = srcEl[k].end;
          last.idx = idx;
        }
      }
    };
    children.forEach((n, i) => {
      insertionsAt(i);
      const block = n.attrs.id as string;
      if (n.type.name === "paragraph" || n.type.name === "heading") return textblockAt(n, children, i, name, last, indexOf);
      if (!bodyLevel) return unsupported("blockType", [block], n.type.name + " cannot be written inside a table cell");
      if (n.type.name === "opaque") {
        const idx = bodyIndex.get("o" + opaque++);
        if (idx === undefined || idx <= last.idx) return unsupported("move", [block], "preserved content moved");
        const el = items[idx].el;
        keep.add(el);
        last.end = el.end;
        last.idx = idx;
        return;
      }
      if (n.type.name === "table") {
        const t = n.attrs.src as number | null;
        const idx = t === null ? undefined : bodyIndex.get("t" + t);
        if (t === null || idx === undefined) return unsupported("table", [block], "new tables cannot be written to DOCX");
        if (idx <= last.idx) return unsupported("move", [block], "moved tables cannot be written to DOCX");
        const orig = tableItems[t];
        const bt = baseTable.get(t);
        const shape = (x: Node) => { const s: string[] = []; x.forEach((row) => { s.push(row.attrs.id); row.forEach((cell) => s.push(cell.attrs.id)); s.push("/"); }); return s.join(","); };
        if (!bt || shape(bt) !== shape(n) || orig.rows.length !== n.childCount) return unsupported("table", [block], "table structure changes cannot be written to DOCX");
        keep.add(orig.el);
        n.forEach((row, _o, ri) => row.forEach((cell, _p, ci) => {
          const paras = orig.rows[ri]?.[ci];
          if (!paras || paras.length === 0) return unsupported("table", [block], "table structure changes cannot be written to DOCX");
          const kids: Node[] = [];
          cell.forEach((c) => kids.push(c));
          const firstSrc = srcEl.indexOf(paras[0]);
          container(kids, "t" + t + "/" + ri + "/" + ci, paras[0].start, paras, (k) => k - firstSrc, false, cell.attrs.id);
          for (const p of paras) if (!keep.has(p)) add(p.start, p.end, "", 1);
        }));
        last.end = orig.el.end;
        last.idx = idx;
        return;
      }
      return unsupported("blockType", [block], n.type.name + " blocks cannot be written to DOCX");
    });
    insertionsAt(children.length);
    void origEls;
  }

  const top: Node[] = [];
  doc.forEach((c) => top.push(c));
  const firstStart = items.length ? items[0].el.start : body.openEnd;
  container(top, "body", firstStart, items.map((x) => x.el), (k) => bodyIndex.get("p" + k) ?? -1, true, null);
  for (const it of items) if (!keep.has(it.el)) add(it.el.start, it.el.end, "", 1);
  const annotated = srcEl.flatMap((el, i) => (!keep.has(el) && ANNOTATIONS.some((n) => findAll(el, n).length) ? [(baseBySrc.get(i)?.attrs.id as string) ?? ""] : []));
  if (annotated.length) unsupported("annotation", annotated, "removing or joining away a paragraph that holds a comment anchor cannot be written to DOCX");

  ops.sort((x, y) => x.start - y.start || x.kind - y.kind || x.seq - y.seq);
  let outXml = "";
  let cur = 0;
  for (const op of ops) { outXml += xml.slice(cur, op.start) + op.text; cur = Math.max(cur, op.end); }
  outXml += xml.slice(cur);

  // Fresh revision IDs above every w:id in the package, in document order.
  const revisions: Record<string, string[]> = {};
  if (mode === "tracked") for (const p of pending) if (p.source === IMPORTED) revisions[p.id] = [...p.revisions];
  if (phOwner.length) {
    let max = 0;
    for (const e of zip.entries) {
      if (!/^word\/.*\.xml$/.test(e.name)) continue;
      const text = e.name === "word/document.xml" ? xml : new TextDecoder().decode(entryData(bytes, e));
      for (const m of text.matchAll(/\bw:id="(\d+)"/g)) max = Math.max(max, Number(m[1]));
    }
    let next = max + 1;
    outXml = outXml.replace(new RegExp(PH + "(\\d+)" + PH, "g"), (_m, k: string) => {
      const id = String(next++);
      (revisions[phOwner[Number(k)]] ??= []).push(id);
      return id;
    });
  }
  if (outXml === xml) return { bytes: bytes.slice(), revisions };
  const out = spliceZip(bytes, new Map([["word/document.xml", new TextEncoder().encode(outXml)]]));
  await verify(out, inp);
  return { bytes: out, revisions };
}

// ---- diff -------------------------------------------------------------------------------------
type Unit = { key: string; from: number; to: number };
function itemsInline(r: PRead): Inline[] {
  const out: Inline[] = [];
  for (const it of r.items) {
    if (it.kind === "text") {
      const marks = it.marks.map((m) => { const j: MarkJSON = { type: m.type.name }; if (m.type.name === "link") { j.href = m.attrs.href; if (m.attrs.title != null) j.title = m.attrs.title; } return j; });
      out.push(marks.length ? { text: it.text, marks } : { text: it.text });
    } else if (it.kind === "break") out.push({ type: "hard_break" });
    else out.push({ type: it.type, attrs: it.attrs });
  }
  return out;
}
/** Diff tokens: words (letters and digits with one set of marks) and single other characters. */
function units(content: Inline[]): Unit[] {
  const out: Unit[] = [];
  let pos = 0;
  for (const it of content) {
    if ("text" in it) {
      const mk = JSON.stringify(it.marks ?? []);
      const re = /[\p{L}\p{N}\p{M}_]+|[\uD800-\uDBFF][\uDC00-\uDFFF]|[\s\S]/gu;
      for (const m of it.text.matchAll(re)) out.push({ key: "t" + m[0] + "\u0000" + mk, from: pos + m.index!, to: pos + m.index! + m[0].length });
      pos += it.text.length;
    } else {
      out.push({ key: it.type === "hard_break" ? "b" : "l" + canonical(it.attrs), from: pos, to: pos + 1 });
      pos += 1;
    }
  }
  return out;
}
function sliceInline(content: Inline[], from: number, to: number): Inline[] {
  const out: Inline[] = [];
  let pos = 0;
  for (const it of content) {
    const len = "text" in it ? it.text.length : 1;
    const a = Math.max(from, pos), b = Math.min(to, pos + len);
    if (a < b) out.push("text" in it ? (it.marks ? { text: it.text.slice(a - pos, b - pos), marks: it.marks } : { text: it.text.slice(a - pos, b - pos) }) : it);
    pos += len;
  }
  return out;
}
/** Myers diff over unit keys; hunks as [fromA, toA, fromB, toB] in character offsets. */
function diffUnits(A: Unit[], B: Unit[]): [number, number, number, number][] {
  const a = A.map((u) => u.key), b = B.map((u) => u.key);
  const N = a.length, M = b.length, max = N + M;
  const matches: [number, number][] = [];
  let s = 0;
  while (s < N && s < M && a[s] === b[s]) s++;
  let e = 0;
  while (e < N - s && e < M - s && a[N - 1 - e] === b[M - 1 - e]) e++;
  for (let i = 0; i < s; i++) matches.push([i, i]);
  const n = N - s - e, m = M - s - e;
  if (n > 0 && m > 0) {
    const off = n + m + 1;
    const V = new Int32Array(2 * off + 2);
    const trace: Int32Array[] = [];
    let found = -1;
    const LIMIT = 2000;
    for (let d = 0; d <= Math.min(n + m, LIMIT); d++) {
      trace.push(V.slice());
      for (let k = -d; k <= d; k += 2) {
        let x = k === -d || (k !== d && V[off + k - 1] < V[off + k + 1]) ? V[off + k + 1] : V[off + k - 1] + 1;
        let y = x - k;
        while (x < n && y < m && a[s + x] === b[s + y]) { x++; y++; }
        V[off + k] = x;
        if (x >= n && y >= m) { found = d; break; }
      }
      if (found >= 0) break;
    }
    if (found >= 0) {
      const mid: [number, number][] = [];
      let x = n, y = m;
      for (let d = found; d > 0; d--) {
        const v = trace[d];
        const k = x - y;
        const prevK = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? k + 1 : k - 1;
        const px = v[off + prevK], py = px - prevK;
        while (x > px && y > py) { mid.push([s + x - 1, s + y - 1]); x--; y--; }
        x = px; y = py;
      }
      while (x > 0 && y > 0) { mid.push([s + x - 1, s + y - 1]); x--; y--; }
      matches.push(...mid.reverse());
    }
  }
  for (let i = 0; i < e; i++) matches.push([N - e + i, M - e + i]);
  void max;
  const hunks: [number, number, number, number][] = [];
  const posA = (i: number) => (i < N ? A[i].from : N ? A[N - 1].to : 0);
  const posB = (i: number) => (i < M ? B[i].from : M ? B[M - 1].to : 0);
  let pi = 0, pj = 0;
  for (const [i, j] of [...matches, [N, M] as [number, number]]) {
    if (i > pi || j > pj) hunks.push([posA(pi), posA(i), posB(pj), posB(j)]);
    pi = i + 1;
    pj = j + 1;
  }
  return hunks;
}

// ---- verification -------------------------------------------------------------------------------
async function verify(out: Uint8Array, inp: ExportInput) {
  let n = 0;
  const pkg = await openPackage(out).catch(() => null);
  if (!pkg) return refuse("ExportMismatch", "the exported package does not open");
  const back = convertDocx(pkg, () => "v" + n++);
  const shape = (doc: Node) => { const t = table(doc); return t.order.map((id) => { const x = t.info.get(id)!.node; return [x.type.name, x.type.name === "heading" ? x.attrs.level : null]; }); };
  const blocks = (doc: Node) => { const t = table(doc); return t.order.filter((id) => t.info.get(id)!.node.isTextblock); };
  const mismatch = (detail: string, block?: string): never => refuse("ExportMismatch", "the export does not re-import as the document (" + detail + ")", block ? { block } : { detail });
  if (canonical(shape(back.doc)) !== canonical(shape(inp.doc))) mismatch("block structure");
  const mine = blocks(inp.doc), theirs = blocks(back.doc);
  const ti = table(inp.doc), tb = table(back.doc);
  for (let i = 0; i < mine.length; i++) {
    if (canonical(inlineJSON(ti.info.get(mine[i])!.node)) !== canonical(inlineJSON(tb.info.get(theirs[i])!.node))) mismatch("text or marks", mine[i]);
  }
  const record = (doc: Node, order: string[]) => (p: { block: string; from: number; to: number; oldText: string; newText: string; clause?: Clause }) => {
    if (!p.clause) return [order.indexOf(p.block), p.from, p.to, p.oldText, p.newText];
    const at = placeOf(doc, p)!;
    return [p.clause.op, at.parent === null ? -1 : table(doc).order.indexOf(at.parent), at.index, at.count, p.oldText, p.clause.op === "insert" ? p.clause.blocks.map((b) => [b.type, b.attrs.level ?? null, b.content]) : null];
  };
  const want = inp.mode === "tracked" ? inp.proposals.filter((p) => p.status === "pending").map(record(inp.doc, mine)) : [];
  const got = back.proposals.map(record(back.doc, theirs));
  const sort = (l: unknown[][]) => l.map((x) => canonical(x)).sort();
  if (canonical(sort(want)) !== canonical(sort(got))) mismatch("open proposals");
}

export { OBJECT };
