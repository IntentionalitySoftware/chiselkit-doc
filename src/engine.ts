import { Fragment, type Node } from "prosemirror-model";
import { refuse, Refusal, outcome, outcomeAsync, type Outcome } from "./errors.ts";
import { canonical, clone, sha256Hex, utf8Length } from "./hash.ts";
import { IMPORTED, LIMITS, RELEASE, RELEASE_BEFORE_MODES, SNAPSHOT_FORMAT } from "./limits.ts";
import { blockInfo, table, blockState, stateKey, view as viewOf, specOf, validId, type BlockState } from "./model.ts";
import { factsOf, gapKey, isParagraph, mapClause, placeOf, planClauses, type Clause, type ClauseBlock } from "./clauses.ts";
import { schema } from "./schema.ts";
import { blockText, hasLeaf, inlineJSON, marksFrom, OBJECT } from "./text.ts";
import { Draft, involved, mapList, mapLoose, mapOne, checkBoundaries, type Edit, type LocalChange, type Range, type Lineage, type IdSource } from "./edits.ts";
import { describeValue, findAll, outline, parseHandle, readBlock, scope } from "./reads.ts";
import { convertDocx, openPackage, unusedStoryParts, type DocxSource, type ImportedProposal, type Region } from "./docx/import.ts";
import { exportDocx } from "./docx/export.ts";
import { isClauseTitle } from "./docx/read.ts";
import { parseMarkdown, serializeMarkdown } from "./markdown.ts";

export type Actor = { id: string; kind: "person" | "agent" | "system"; name?: string; onBehalfOf?: string };
export type Ctx = { actor: Actor; time: string };
export type Source = { kind: "blank" } | { kind: "markdown"; text: string } | { kind: "docx"; bytes: Uint8Array };
/** Fixed when a document is opened (p3b §1): in review, agents propose and people decide. */
export type Mode = "review" | "edit";
export type Status = "pending" | "accepted" | "rejected" | "withdrawn";
export type Proposal = {
  id: string; status: Status; stale: boolean; block: string; from: number; to: number; oldText: string; newText: string;
  author: string; actor: Actor | null; authenticated: boolean; reason: string | null; createdTx: number; createdAt: string;
  decidedTx: number | null; decidedBy: Actor | null; source: "core" | typeof IMPORTED; revisions: string[];
  /** Whole paragraphs inserted or struck (p3b §3); absent for a text change. */
  clause?: Clause;
};
export type ChangeSet = {
  tx: number; kind: string; actor: Actor; time: string; digest: string;
  blocks: { id: string; op: "insert" | "update" | "remove"; state?: BlockState; range?: { from: number; to: number; length: number } }[] | null;
  structure: { parent: string | null; children: string[] }[] | null;
  lineage: Lineage[];
  review: { proposal: string; from: { status: Status; stale: boolean } | null; to: { status: Status; stale: boolean } | null }[];
  counts: { inserted: number; updated: number; removed: number; structure: number; review: number };
  truncated?: true; invalidate?: string[] | "all";
  previous: Edit[] | null;
};
type State = { doc: Node; proposals: Proposal[]; contentDigest: string; reviewDigest: string; digest: string };
type Transition = { id: string; before: Proposal | null; after: Proposal | null };
type Entry = {
  tx: number; release: string; op: string; ctx: Ctx | null; input: Record<string, unknown>; digest: string;
  changes: ChangeSet | null; local: LocalChange[]; inverse: Edit[]; transitions: Transition[]; edited: string[];
  kind: string; proposalsBefore?: Proposal[];
};
type SourceRec = { kind: "blank" | "markdown" | "docx"; sha256: string; bytes?: Uint8Array; docx?: DocxSource };
/** Provenance of one tx (H1 `log({ detail: true })`, H2 `history`). */
export type Detail = { tx: number; release: string; op: string; kind: string; ctx: Ctx | null; edited: string[]; review: ChangeSet["review"] };

const TIME_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T([01]\d|2[0-3]):[0-5]\d:[0-5]\dZ$/;
const KINDS = new Set(["person", "agent", "system"]);
const pstate = (p: Proposal | null | undefined) => (p ? { status: p.status, stale: p.stale } : null);
const isMode = (v: unknown): v is Mode => v === "review" || v === "edit";
const intIn = (v: unknown, lo: number, hi: number) => Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi;

function checkCtx(ctx: unknown): Ctx {
  const c = ctx as Ctx;
  if (!c || typeof c !== "object" || !c.actor || typeof c.actor !== "object") return refuse("InvalidRequest", "ctx with an actor is required");
  const a = c.actor;
  if (typeof a.id !== "string" || a.id.length < 1 || a.id.length > 200) refuse("InvalidRequest", "actor.id must be 1–200 characters");
  if (!KINDS.has(a.kind)) refuse("InvalidRequest", "actor.kind must be person, agent or system");
  if (a.name !== undefined && (typeof a.name !== "string" || a.name.length > 200)) refuse("InvalidRequest", "actor.name must be a string");
  if (a.onBehalfOf !== undefined && (typeof a.onBehalfOf !== "string" || a.onBehalfOf.length > 200)) refuse("InvalidRequest", "actor.onBehalfOf must be a string");
  if (typeof c.time !== "string" || !TIME_RE.test(c.time)) refuse("InvalidRequest", "ctx.time must be YYYY-MM-DDTHH:MM:SSZ");
  const actor: Actor = { id: a.id, kind: a.kind };
  if (a.name !== undefined) actor.name = a.name;
  if (a.onBehalfOf !== undefined) actor.onBehalfOf = a.onBehalfOf;
  return { actor, time: c.time };
}

function digestsOf(doc: Node, proposals: Proposal[]) {
  const contentDigest = sha256Hex(canonical(doc.toJSON()));
  const reviewDigest = sha256Hex(canonical(proposals));
  return { contentDigest, reviewDigest, digest: sha256Hex(contentDigest + ":" + reviewDigest) };
}

/** Local changes that turn one document into another, derived by comparing blocks. */
export function diffLocal(a: Node, b: Node): { local: LocalChange[]; edited: string[] } {
  const ta = table(a), tb = table(b);
  const local: LocalChange[] = [];
  const edited: string[] = [];
  const removed = ta.order.filter((id) => !tb.info.has(id));
  if (removed.length) local.push({ kind: "remove", ids: removed });
  const inserted = tb.order.filter((id) => !ta.info.has(id));
  if (inserted.length) { local.push({ kind: "insert", ids: inserted }); edited.push(...inserted); }
  for (const id of tb.order) {
    const x = ta.info.get(id), y = tb.info.get(id)!;
    if (!x || x.node === y.node && x.parent === y.parent) continue;
    if (stateKey(x) === stateKey(y)) continue;
    edited.push(id);
    if (x.node.isTextblock && y.node.isTextblock) {
      const s = blockText(x.node), t = blockText(y.node);
      if (s !== t) {
        let p = 0;
        while (p < s.length && p < t.length && s[p] === t[p]) p++;
        let q = 0;
        while (q < s.length - p && q < t.length - p && s[s.length - 1 - q] === t[t.length - 1 - q]) q++;
        local.push({ kind: "text", block: id, from: p, to: s.length - q, len: t.length - q - p });
      } else if (canonical(blockState(x).content) !== canonical(blockState(y).content)) local.push({ kind: "marks", block: id, from: 0, to: s.length });
    }
    if (x.parent !== y.parent) local.push({ kind: "move", block: id });
    else local.push({ kind: "attrs", block: id });
  }
  return { local, edited };
}

function changedSpan(a: string, b: string) {
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let q = 0;
  while (q < a.length - p && q < b.length - p && a[a.length - 1 - q] === b[b.length - 1 - q]) q++;
  return { from: p, to: a.length - q, length: b.length - q - p };
}

export class DocCore {
  private source: SourceRec;
  private idSeed: string;
  readonly #mode: Mode;
  private seq = 0;
  private known = new Set<string>();
  private base = 0;
  private states: State[] = [];
  private entries: Entry[] = [];
  /** The import's state: the DOCX export base and the untouched-bytes reference. */
  private origin: State | null = null;
  /** Provenance of tx 0 to `base` on a restored core (H2). */
  private history: Detail[] | null = null;

  /** @internal */
  constructor(source: SourceRec, idSeed: string, mode: Mode) {
    this.#mode = mode;
    this.source = source;
    this.idSeed = idSeed;
  }

  // ---- construction -----------------------------------------------------------------------
  /** @internal */
  static async create(ctxIn: unknown, idSeed: unknown, sourceIn: unknown, modeIn?: unknown, beforeModes = false): Promise<DocCore> {
    const ctx = checkCtx(ctxIn);
    if (typeof idSeed !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(idSeed)) refuse("InvalidRequest", "idSeed must be 1–64 characters of A–Z a–z 0–9 _ -");
    const { rec, input } = DocCore.checkSource(sourceIn);
    if (modeIn !== undefined && !isMode(modeIn)) refuse("InvalidRequest", "mode must be review or edit");
    const mode: Mode = beforeModes ? "edit" : (modeIn as Mode | undefined) ?? (rec.kind === "docx" ? "review" : "edit");
    if (!beforeModes && mode === "edit" && rec.kind === "docx" && ctx.actor.kind === "agent") reviewRequired("mode", "open", ctx.actor.kind);
    const core = new DocCore(rec, idSeed as string, mode);
    const ids = core.idSource();
    let doc: Node;
    let imported: ImportedProposal[] = [];
    if (rec.kind === "docx") {
      const pkg = await openPackage(rec.bytes!);
      const r = convertDocx(pkg, () => ids.alloc());
      doc = r.doc;
      imported = r.proposals;
      r.source.parts.push(...(await unusedStoryParts(pkg, r.source.parts)));
      rec.docx = r.source;
    } else if (rec.kind === "markdown") doc = parseMarkdown((sourceIn as any).text, () => ids.alloc());
    else doc = schema.nodes.doc.create(null, [schema.nodes.paragraph.create({ id: ids.alloc() })]);
    const proposals: Proposal[] = imported.map((p) => ({
      id: ids.alloc("p"), status: "pending", stale: false, block: p.block, from: p.from, to: p.to, oldText: p.oldText, newText: p.newText,
      author: p.author, actor: null, authenticated: false, reason: null, createdTx: 0, createdAt: p.date, decidedTx: null, decidedBy: null,
      source: IMPORTED, revisions: p.revisions, ...(p.clause ? { clause: p.clause } : {}),
    }));
    core.commitIds(ids);
    const d = digestsOf(doc, proposals);
    core.states.push({ doc, proposals, ...d });
    core.origin = core.states[0];
    core.entries.push({ tx: 0, release: RELEASE, op: "open", ctx, input: { idSeed, source: input, ...(beforeModes ? {} : { mode }) }, digest: d.digest, changes: null, local: [], inverse: [], transitions: [], edited: [], kind: "open" });
    return core;
  }

  private static checkSource(s: unknown): { rec: SourceRec; input: Record<string, unknown> } {
    const src = s as Source;
    if (!src || typeof src !== "object") return refuse("InvalidRequest", "source is required");
    if (src.kind === "blank") return { rec: { kind: "blank", sha256: sha256Hex("") }, input: { kind: "blank" } };
    if (src.kind === "markdown") {
      if (typeof src.text !== "string") refuse("InvalidRequest", "markdown source needs text");
      if (utf8Length(src.text) > LIMITS.maxMarkdownBytes) refuse("ImportTooLarge", "Markdown larger than maxMarkdownBytes", { limit: "maxMarkdownBytes", max: LIMITS.maxMarkdownBytes });
      const sha = sha256Hex(src.text);
      return { rec: { kind: "markdown", sha256: sha }, input: { kind: "markdown", sha256: sha } };
    }
    if (src.kind === "docx") {
      if (!(src.bytes instanceof Uint8Array)) refuse("InvalidRequest", "docx source needs bytes");
      const bytes = src.bytes.slice();
      const sha = sha256Hex(bytes);
      return { rec: { kind: "docx", sha256: sha, bytes }, input: { kind: "docx", sha256: sha } };
    }
    return refuse("InvalidRequest", "source.kind must be blank, markdown or docx");
  }

  private idSource(): IdSource & { alloc(prefix?: string): string; seq: number; fresh: string[] } {
    const self = this;
    const pending = new Set<string>();
    const src = {
      seq: this.seq,
      fresh: [] as string[],
      alloc(prefix = "b") {
        for (;;) {
          const id = prefix + sha256Hex(self.idSeed + "/" + src.seq++).slice(0, 10);
          if (!self.known.has(id) && !pending.has(id)) { pending.add(id); src.fresh.push(id); return id; }
        }
      },
      claim(id: string) { if (!self.known.has(id) && !pending.has(id)) { pending.add(id); src.fresh.push(id); } },
      isLive(doc: Node, id: string) { return table(doc).info.has(id); },
    };
    return src;
  }
  private commitIds(ids: { seq: number; fresh: string[] }) {
    this.seq = ids.seq;
    for (const id of ids.fresh) this.known.add(id);
  }

  // ---- state access -----------------------------------------------------------------------
  private get headTx() { return this.base + this.states.length - 1; }
  private get cur(): State { return this.states[this.states.length - 1]; }
  private stateAt(at: unknown): { tx: number; s: State } {
    if (at === undefined || at === null) return { tx: this.headTx, s: this.cur };
    if (!Number.isInteger(at)) refuse("InvalidRequest", "at must be an integer tx");
    if ((at as number) < this.base || (at as number) > this.headTx) refuse("TxOutOfRange", "tx " + at + " is outside " + this.base + "–" + this.headTx, { headTx: this.headTx });
    return { tx: at as number, s: this.states[(at as number) - this.base] };
  }
  private entry(tx: number) { return this.entries[tx - this.base]; }
  /** The oldest tx whose provenance this core knows. */
  private get floor() { return this.history ? 0 : this.base; }
  /** Provenance of tx `t`: the restored history at or before the base, else the entry. */
  private meta(t: number): Detail | undefined {
    if (this.history && t <= this.base) return this.history[t];
    const e = this.entry(t);
    return e && { tx: e.tx, release: e.release, op: e.op, kind: e.kind, ctx: e.ctx, edited: e.edited, review: e.changes?.review ?? [] };
  }
  private args(a: unknown): Record<string, any> {
    if (a === undefined) return {};
    if (!a || typeof a !== "object" || Array.isArray(a)) return refuse("InvalidRequest", "arguments must be an object");
    return a as Record<string, any>;
  }
  private checkTx(v: unknown, name: string): number {
    if (!Number.isInteger(v)) refuse("InvalidRequest", name + " must be an integer tx");
    if ((v as number) < this.base || (v as number) > this.headTx) refuse("TxOutOfRange", name + " " + v + " is outside " + this.base + "–" + this.headTx, { headTx: this.headTx });
    return v as number;
  }
  private diffLimit(v: unknown): number {
    if (v === undefined) return LIMITS.defaultDiffLimit;
    if (!intIn(v, LIMITS.minDiffLimit, LIMITS.maxDiffLimit)) refuse("InvalidRequest", "diffLimit must be " + LIMITS.minDiffLimit + "–" + LIMITS.maxDiffLimit);
    return v as number;
  }

  /**
   * @internal Why review mode refuses a write, or null (p3b §1). `unverified` holds an actor recorded as a
   * person to the agent rules: the Worker's guests (p3b §2).
   */
  reviewRefusal(op: string, actor: Actor, tx?: unknown, unverified = false): "proposalOnly" | "humanDecision" | null {
    if (this.#mode !== "review" || (actor.kind === "person" && !unverified) || op === "propose") return null;
    if (op === "apply") return "proposalOnly";
    if (op === "undo") {
      const e = Number.isInteger(tx) && (tx as number) >= this.floor && (tx as number) <= this.headTx ? this.meta(tx as number) : undefined;
      if (!e || (e.op === "propose" && e.ctx?.actor.id === actor.id && e.ctx.actor.kind === actor.kind)) return null;
    }
    return "humanDecision";
  }
  private guard(op: string, actor: Actor, tx?: unknown) {
    const reason = this.reviewRefusal(op, actor, tx);
    if (reason) reviewRequired(reason, op, actor.kind);
  }

  // ---- reads ------------------------------------------------------------------------------
  head(): Outcome<{ tx: number; digest: string; contentDigest: string; reviewDigest: string; release: string }> {
    return outcome(() => {
      const s = this.cur;
      return { tx: this.headTx, digest: s.digest, contentDigest: s.contentDigest, reviewDigest: s.reviewDigest, release: RELEASE };
    });
  }

  view(a?: unknown) {
    return outcome(() => {
      const { tx, s } = this.stateAt(this.args(a).at);
      return { tx, ...viewOf(s.doc) };
    });
  }

  describe(a?: unknown) {
    return outcome(() => {
      const args = this.args(a);
      const { tx, s } = this.stateAt(args.at);
      const budget = args.budget === undefined ? LIMITS.defaultDescribeBudget : args.budget;
      if (!intIn(budget, LIMITS.minDescribeBudget, LIMITS.maxDescribeBudget)) refuse("InvalidRequest", "budget must be " + LIMITS.minDescribeBudget + "–" + LIMITS.maxDescribeBudget);
      const o = outline(s.doc);
      const entries = o.headings.map((h, k) => {
        const b = o.blocks[h.i];
        const end = k + 1 < o.headings.length ? o.headings.slice(k + 1).find((x) => x.level <= h.level)?.i ?? o.blocks.length : o.blocks.length;
        const blocks = o.blocks.slice(h.i + 1, end).filter((x) => x.heading === null).length;
        let text = b.text.trim();
        if (text.length > LIMITS.outlineTextChars) text = text.slice(0, LIMITS.outlineTextChars - (/[\uD800-\uDBFF]/.test(text[LIMITS.outlineTextChars - 1]) ? 1 : 0));
        const e: Record<string, unknown> = { id: b.id, level: h.level, text };
        if (b.node.attrs.list?.label) e.label = b.node.attrs.list.label;
        e.blocks = blocks;
        return e;
      });
      const regions: Record<string, unknown>[] = [];
      const t = table(s.doc);
      for (const id of t.order) {
        const n = t.info.get(id)!.node;
        if (n.type.name === "opaque") regions.push({ kind: n.attrs.kind, block: id, label: String(n.attrs.label).slice(0, 80) });
        else if (n.isTextblock && n.attrs.locked) regions.push({ kind: "locked", block: id, label: n.attrs.locked });
        else if (n.isTextblock) n.forEach((c) => { if (c.type.name === "opaque_inline") regions.push({ kind: c.attrs.kind, block: id, label: String(c.attrs.label).slice(0, 80) }); });
      }
      for (const p of this.source.docx?.parts ?? []) regions.push({ ...p });
      const pending = s.proposals.filter((p) => p.status === "pending");
      return describeValue({ tx, digest: s.digest, mode: this.#mode, proposals: { pending: pending.length, stale: pending.filter((p) => p.stale).length }, blocks: o.blocks.length }, entries, regions, budget);
    });
  }

  /** What the agent can edit, what is preserved and why (p2 §2). */
  capabilities(a?: unknown) {
    return outcome(() => {
      const { tx, s } = this.stateAt(this.args(a).at);
      const t = table(s.doc);
      type Reg = { kind: string; status: "editable" | "preserved"; count: number; reason?: string; blocks?: string[] };
      const regs = new Map<string, Reg>();
      const add = (kind: string, status: Reg["status"], block: string | null, reason?: string) => {
        let r = regs.get(kind);
        if (!r) { r = { kind, status, count: 0 }; if (reason) r.reason = reason; if (block !== null) r.blocks = []; regs.set(kind, r); }
        r.count++;
        if (block !== null && r.blocks!.length < LIMITS.capabilityBlocks && r.blocks![r.blocks!.length - 1] !== block) r.blocks!.push(block);
      };
      const blocks = { textblocks: 0, editable: 0, locked: 0, opaque: 0 };
      for (const id of t.order) {
        const info = t.info.get(id)!;
        const n = info.node;
        if (n.type.name === "opaque") { blocks.opaque++; add("opaque:" + n.attrs.kind, "preserved", id, "preserved block, written back unchanged"); continue; }
        if (!n.isTextblock) continue;
        blocks.textblocks++;
        if (n.attrs.locked) { blocks.locked++; add("locked:" + n.attrs.locked, "preserved", id, "paragraph with " + n.attrs.locked + ", read-only"); }
        else {
          blocks.editable++;
          const inCell = info.parent !== null && t.info.get(info.parent)?.node.type.name === "table_cell";
          add(inCell ? "tableCell" : n.type.name === "heading" ? "heading" : "paragraph", "editable", id);
        }
        n.forEach((c) => {
          if (c.type.name === "opaque_inline") add("inline:" + c.attrs.kind, "preserved", id, "inline content kept in place; edits and proposals cannot cover it");
          else if (c.type.name === "image") add("inline:image", "preserved", id, "inline content kept in place; edits and proposals cannot cover it");
        });
      }
      const docx = this.source.docx;
      for (const p of docx?.parts ?? []) add("part:" + p.kind, "preserved", null, "package part, written back byte for byte");
      const rank = (r: Reg) => (r.status === "editable" ? 0 : /^locked:/.test(r.kind) ? 1 : /^opaque:/.test(r.kind) ? 2 : /^inline:/.test(r.kind) ? 3 : 4);
      const regions = [...regs.values()].sort((x, y) => rank(x) - rank(y) || (x.kind < y.kind ? -1 : x.kind > y.kind ? 1 : 0));
      const pending = s.proposals.filter((p) => p.status === "pending");
      return {
        tx, mode: this.#mode, source: this.source.kind, blocks, regions,
        revisions: { proposals: pending.length, revisionIds: pending.flatMap((p) => p.revisions), preserved: { ...(docx?.preserved ?? {}) } },
        notes: { ...(docx?.notes ?? { footnotes: 0, endnotes: 0 }) },
        comments: { ...(docx?.comments ?? { count: 0, anchors: 0 }) },
      };
    });
  }

  find(a?: unknown) {
    return outcome(() => {
      const args = this.args(a);
      const { tx, s } = this.stateAt(args.at);
      const limit = args.limit === undefined ? LIMITS.defaultFindResults : args.limit;
      if (!intIn(limit, 1, LIMITS.maxFindResults)) refuse("InvalidRequest", "limit must be 1–" + LIMITS.maxFindResults);
      const all = findAll(s.doc, tx, args.text, args.under, limit);
      return { tx, total: all.total, matches: all.matches, truncated: all.total > limit };
    });
  }

  read(a?: unknown) {
    return outcome(() => {
      const args = this.args(a);
      const { tx, s } = this.stateAt(args.at);
      const o = outline(s.doc);
      let list;
      if (args.block !== undefined) {
        const t = table(s.doc);
        const info = t.info.get(args.block);
        if (typeof args.block !== "string" || !info) refuse("UnknownBlock", "no block " + JSON.stringify(args.block), { block: args.block });
        list = info!.node.isTextblock ? o.blocks.filter((b) => b.id === args.block) : scope(s.doc, args.block);
      } else if (args.under !== undefined) list = scope(s.doc, args.under);
      else if (args.from !== undefined) {
        const i = o.blocks.findIndex((b) => b.id === args.from);
        if (i < 0) refuse("UnknownBlock", "no textblock " + JSON.stringify(args.from), { block: args.from });
        const count = args.count === undefined ? LIMITS.maxReadBlocks : args.count;
        if (!intIn(count, 1, LIMITS.maxReadBlocks)) refuse("InvalidRequest", "count must be 1–" + LIMITS.maxReadBlocks);
        list = o.blocks.slice(i, i + count);
        return { tx, blocks: list.map((b) => readBlock(b, tx, this.openOn(s, b.id))), more: i + count < o.blocks.length };
      } else return refuse("InvalidRequest", "read needs one of block, under or from (with count)");
      const more = list!.length > LIMITS.maxReadBlocks;
      return { tx, blocks: list!.slice(0, LIMITS.maxReadBlocks).map((b) => readBlock(b, tx, this.openOn(s, b.id))), more };
    });
  }
  private openOn(s: State, block: string) {
    return s.proposals.filter((p) => p.status === "pending" && (p.clause?.op === "strike" ? p.clause.blocks.includes(block) : p.block === block)).map((p) => p.id);
  }

  proposals(a?: unknown) {
    return outcome(() => {
      const args = this.args(a);
      const { tx, s } = this.stateAt(args.at);
      if (args.status !== undefined && !["pending", "accepted", "rejected", "withdrawn"].includes(args.status)) refuse("InvalidRequest", "unknown status");
      const t = table(s.doc);
      const order = new Map(t.order.map((id, i) => [id, i]));
      const open = s.proposals.filter((p) => p.status === "pending").sort((x, y) => (order.get(x.block) ?? 1e9) - (order.get(y.block) ?? 1e9) || x.from - y.from || x.createdTx - y.createdTx || (x.id < y.id ? -1 : 1));
      const closed = s.proposals.filter((p) => p.status !== "pending").sort((x, y) => x.createdTx - y.createdTx || (x.id < y.id ? -1 : 1));
      const list = [...open, ...closed].filter((p) => args.status === undefined || p.status === args.status);
      return { tx, proposals: clone(list) };
    });
  }

  lastEdited(a?: unknown) {
    return outcome(() => {
      const args = this.args(a);
      const { tx, s } = this.stateAt(args.at);
      if (typeof args.block !== "string" || !table(s.doc).info.has(args.block)) refuse("UnknownBlock", "no block " + JSON.stringify(args.block), { block: args.block });
      for (let t = tx; t > this.floor; t--) {
        const e = this.meta(t)!;
        if (e.edited.includes(args.block)) return { tx, block: args.block, actor: clone(e.ctx!.actor), editTx: t, time: e.ctx!.time };
      }
      const e = this.meta(this.floor)!;
      return { tx, block: args.block, actor: clone(e.ctx?.actor ?? null), editTx: this.floor, time: e.ctx?.time ?? null };
    });
  }

  trace(a?: unknown) {
    return outcome(() => {
      const args = this.args(a);
      if (args.proposal !== undefined) {
        const p = this.cur.proposals.find((x) => x.id === args.proposal);
        if (!p) return refuse("ProposalNotFound", "no proposal " + JSON.stringify(args.proposal), { proposal: args.proposal });
        const history: unknown[] = [];
        for (let t = this.floor; t <= this.headTx; t++) {
          const e = this.meta(t)!;
          for (const r of e.review) if (r.proposal === p.id) history.push({ tx: e.tx, op: e.op, actor: clone(e.ctx?.actor ?? null), time: e.ctx?.time ?? null, from: r.from, to: r.to });
        }
        const created = p.createdTx >= this.floor && p.createdTx <= this.headTx ? this.meta(p.createdTx) : undefined;
        const proposer = p.source === IMPORTED ? { actor: null, tx: p.createdTx, time: p.createdAt } : { actor: clone(p.actor), tx: p.createdTx, time: created?.ctx?.time ?? p.createdAt };
        const reviewer = p.decidedTx !== null && (p.status === "accepted" || p.status === "rejected")
          ? { actor: clone(p.decidedBy), tx: p.decidedTx, time: this.meta(p.decidedTx)!.ctx!.time, decision: p.status === "accepted" ? "accept" : "reject" }
          : null;
        return { proposal: p.id, author: p.author, authenticated: p.authenticated, proposer, reviewer, reason: p.reason, revisions: [...p.revisions], status: p.status, stale: p.stale, history };
      }
      if (args.block !== undefined) {
        if (typeof args.block !== "string") refuse("InvalidRequest", "block must be a string");
        const history: unknown[] = [];
        for (let t = this.headTx; t > this.floor && history.length < 50; t--) {
          const e = this.meta(t)!;
          if (e.edited.includes(args.block)) history.push({ tx: t, op: e.op, kind: e.kind, actor: clone(e.ctx!.actor), time: e.ctx!.time });
        }
        if (!history.length && !table(this.cur.doc).info.has(args.block)) refuse("UnknownBlock", "no block " + JSON.stringify(args.block), { block: args.block });
        return { block: args.block, history };
      }
      return refuse("InvalidRequest", "trace needs proposal or block");
    });
  }

  verifyIntegrity(a?: unknown) {
    return outcome(() => {
      const { tx, s } = this.stateAt(this.args(a).at);
      const flags: { kind: string; block?: string; proposal?: string; detail: string }[] = [];
      try { s.doc.check(); } catch (e) { flags.push({ kind: "schema", detail: e instanceof Error ? e.message : String(e) }); }
      const seen = new Map<string, number>();
      const srcSeen = new Set<unknown>();
      const docx = this.source.docx;
      s.doc.descendants((n) => {
        if (n.isInline) {
          if (n.type.name === "image" && docx && n.attrs.ref !== null && !docx.rels.has(n.attrs.ref)) flags.push({ kind: "packageRef", detail: "image relationship " + n.attrs.ref + " is not in the package" });
          return false;
        }
        const id = n.attrs.id;
        if (!validId(id)) flags.push({ kind: "schema", detail: "block without a valid id" });
        else seen.set(id, (seen.get(id) ?? 0) + 1);
        if (n.type.name === "table") return true;
        for (const key of ["src", "like"] as const) {
          const v = n.attrs[key];
          if (v === null || v === undefined) continue;
          if (!docx || !Number.isInteger(v) || v < 0 || v >= docx.paragraphs) flags.push({ kind: "packageRef", block: String(id), detail: key + " " + v + " is not a source paragraph" });
          else if (key === "src") {
            if (srcSeen.has(v)) flags.push({ kind: "packageRef", block: String(id), detail: "source paragraph " + v + " used twice" });
            srcSeen.add(v);
          }
        }
        return true;
      });
      for (const [id, n] of seen) if (n > 1) flags.push({ kind: "duplicateId", block: id, detail: id + " appears " + n + " times" });
      const t = table(s.doc);
      for (const p of s.proposals) {
        if (p.status !== "pending") continue;
        if (p.clause) {
          if (!p.stale && !placeOf(s.doc, p)) flags.push({ kind: "anchor", proposal: p.id, block: p.block, detail: "the clause has no place in the document" });
          continue;
        }
        const b = t.info.get(p.block);
        if (!b || !b.node.isTextblock) { if (!p.stale) flags.push({ kind: "anchor", proposal: p.id, detail: "block " + p.block + " is missing" }); continue; }
        const text = blockText(b.node);
        if (!(p.from >= 0 && p.from <= p.to && p.to <= text.length)) { flags.push({ kind: "anchor", proposal: p.id, block: p.block, detail: "range outside the block" }); continue; }
        if (hasLeaf(b.node, p.from, p.to)) flags.push({ kind: "anchor", proposal: p.id, block: p.block, detail: "range covers a leaf" });
        else if (!p.stale && text.slice(p.from, p.to) !== p.oldText) flags.push({ kind: "anchor", proposal: p.id, block: p.block, detail: "old text no longer matches" });
      }
      return { tx, ok: flags.length === 0, flags };
    });
  }

  snapshot(a?: unknown) {
    return outcome(() => {
      const { tx, s } = this.stateAt(this.args(a).at);
      return { format: SNAPSHOT_FORMAT, tx, release: RELEASE, mode: this.#mode, idSeed: this.idSeed, seq: this.seq, known: [...this.known].sort(), source: { kind: this.source.kind, sha256: this.source.sha256 }, doc: s.doc.toJSON(), proposals: clone(s.proposals) };
    });
  }

  /** The replay log (p1 §9); H1: `from` keeps entries with tx >= from, `detail` gives provenance instead. */
  log(a?: unknown) {
    return outcome(() => {
      const args = this.args(a);
      const from = args.from === undefined ? 0 : args.from;
      if (!Number.isInteger(from)) refuse("InvalidRequest", "from must be an integer tx");
      if (args.detail !== undefined && typeof args.detail !== "boolean") refuse("InvalidRequest", "detail must be a boolean");
      if (args.detail === true) {
        const out: Detail[] = [];
        for (let t = Math.max(from, this.floor); t <= this.headTx; t++) out.push(clone(this.meta(t)!));
        return { entries: out };
      }
      return { entries: this.entries.filter((e) => e.tx >= from).map((e) => ({ tx: e.tx, release: e.release, op: e.op, ctx: clone(e.ctx), input: clone(e.input), digest: e.digest })) };
    });
  }

  changesSince(a?: unknown) {
    return outcome(() => {
      const args = this.args(a);
      if (!Number.isInteger(args.tx)) refuse("InvalidRequest", "tx must be an integer");
      if (args.tx > this.headTx || args.tx < 0) refuse("TxOutOfRange", "tx " + args.tx + " is past the head", { headTx: this.headTx });
      const maxBytes = args.maxBytes === undefined ? LIMITS.maxChangesBytes : args.maxBytes;
      if (!intIn(maxBytes, 1, 16 * LIMITS.maxChangesBytes)) refuse("InvalidRequest", "maxBytes out of range");
      const headTx = this.headTx;
      const unavailable = (reason: string) => refuse("ChangesUnavailable", "reload instead (" + reason + ")", { headTx, reason });
      if (headTx - args.tx > LIMITS.maxChangesSinceTx || args.tx < this.base) unavailable("gap");
      const list = this.entries.slice(args.tx - this.base + 1);
      if (list.some((e) => e.release !== RELEASE)) unavailable("release");
      let bytes = 2;
      for (const e of list) {
        if (!e.changes || e.changes.truncated) unavailable("size");
        bytes += utf8Length(JSON.stringify(e.changes)) + 1;
        if (bytes > maxBytes) unavailable("size");
      }
      return { tx: headTx, changes: list.map((e) => clone(e.changes!)) };
    });
  }

  exportMarkdown(a?: unknown) {
    return outcome(() => {
      const args = this.args(a);
      const { tx, s } = this.stateAt(args.at);
      const open = s.proposals.filter((p) => p.status === "pending").length;
      const r = serializeMarkdown(s.doc);
      const omitted = [...r.omitted];
      if (omitted.length && args.allowLossy !== true) refuse("Lossy", "Markdown cannot hold " + omitted.map((o) => o.kind).join(", ") + "; pass allowLossy", { omitted });
      if (open) omitted.push({ kind: "proposals", count: open });
      return { tx, markdown: r.markdown, omitted };
    });
  }

  async exportDocx(a?: unknown) {
    return outcomeAsync(async () => {
      const args = this.args(a);
      if (args.mode !== "tracked" && args.mode !== "clean") refuse("InvalidRequest", "mode must be tracked or clean");
      const { tx, s } = this.stateAt(args.at);
      if (this.source.kind !== "docx") refuse("ExportUnsupported", "this document was not imported from DOCX", { reason: "noSource", blocks: [] });
      const pr = this.source.docx!.preserved;
      if (args.mode === "clean" && Object.keys(pr).length) refuse("ExportUnsupported", "the document holds tracked changes that are preserved, not editable (" + Object.keys(pr).join(", ") + "); a clean export would have to resolve them", { reason: "preservedRevisions", blocks: [...this.source.docx!.preservedBlocks] });
      const first = this.origin ?? this.states[0];
      const contentSame = s.contentDigest === first.contentDigest && (this.origin !== null || this.base === 0);
      const untouched = contentSame && (args.mode === "tracked" ? s.reviewDigest === first.reviewDigest : first.proposals.length === 0);
      if (untouched) return { tx, bytes: this.source.bytes!.slice(), mode: args.mode, untouched: true, revisions: {} };
      const r = await exportDocx({ bytes: this.source.bytes!, source: this.source.docx!, base: first.doc, doc: s.doc, proposals: s.proposals, mode: args.mode });
      return { tx, bytes: r.bytes, mode: args.mode, untouched: false, revisions: r.revisions };
    });
  }

  // ---- target resolution --------------------------------------------------------------------
  private mapAcross(r: Range, fromTx: number, mode: "handle" | "proposal"): Range | "changed" | "vanished" {
    let cur = r;
    for (let t = fromTx + 1; t <= this.headTx; t++) {
      const m = mapList(cur, this.entry(t).local, mode);
      if (typeof m === "string") return m;
      cur = m;
    }
    return cur;
  }
  private conflict(reason: string, block: string, extra: Record<string, unknown> = {}): never {
    const text = table(this.cur.doc).info.has(block) ? blockText(table(this.cur.doc).info.get(block)!.node) : null;
    return refuse("Conflict", "the target " + reason + " since it was read", { headTx: this.headTx, reason, blocks: [block], current: text === null ? null : { block, text }, ...extra });
  }

  /** Resolve a target to a range at the head. */
  private resolve(at: unknown): Range {
    const doc = this.cur.doc;
    if (typeof at === "string") {
      const h = parseHandle(at);
      if (!h || h.tx > this.headTx || h.tx < 0) return refuse("HandleExpired", "not a valid handle; read again");
      if (this.headTx - h.tx > LIMITS.handleMaxAge) refuse("HandleExpired", "handle is older than " + LIMITS.handleMaxAge + " transactions; read again", { tx: h.tx, headTx: this.headTx });
      if (h.tx < this.base) refuse("HandleExpired", "not a valid handle; read again");
      const m = this.mapAcross({ block: h.block, from: h.from, to: h.to }, h.tx, "handle");
      if (m === "changed" || m === "vanished") this.conflict(m, h.block);
      const r = m as Range;
      const b = table(doc).info.get(r.block);
      if (!b || !b.node.isTextblock) this.conflict("vanished", h.block);
      if (blockText(b!.node).slice(r.from, r.to) !== h.expected) this.conflict("changed", r.block);
      return r;
    }
    if (!at || typeof at !== "object") return refuse("InvalidRequest", "at must be a handle, a range or a match");
    const t = at as Record<string, any>;
    if (typeof t.match === "string") {
      const found = findAll(doc, this.headTx, t.match, t.under, 5);
      const all = found.matches;
      if (!found.total) refuse("NoMatch", "no match for " + JSON.stringify(t.match), { text: t.match });
      if (found.total > 1) refuse("AmbiguousMatch", JSON.stringify(t.match) + " matches " + found.total + " times; use a handle or narrow with under", { count: found.total, candidates: all.slice(0, 5).map((m) => ({ block: m.block, from: m.from, to: m.to, quote: m.quote, path: m.path, handle: m.handle })) });
      return { block: all[0].block, from: all[0].from, to: all[0].to };
    }
    if (typeof t.block === "string") {
      if (!Number.isInteger(t.from) || !Number.isInteger(t.to)) refuse("InvalidRequest", "range needs integer from and to");
      const b = table(doc).info.get(t.block);
      if (!b) refuse("UnknownBlock", "no block " + JSON.stringify(t.block), { block: t.block });
      if (b!.node.type.name === "opaque") refuse("UnsupportedRange", "block " + t.block + " is preserved content", { block: t.block });
      if (!b!.node.isTextblock) refuse("InvalidEdit", "block " + t.block + " is not a textblock", { reason: "notTextblock", block: t.block });
      const text = blockText(b!.node);
      if (t.from < 0 || t.to < t.from || t.to > text.length) refuse("InvalidEdit", "range " + t.from + "–" + t.to + " is outside the block (length " + text.length + ")", { reason: "schema", block: t.block });
      if (t.expect !== undefined && text.slice(t.from, t.to) !== t.expect) this.conflict("changed", t.block);
      return { block: t.block, from: t.from, to: t.to };
    }
    return refuse("InvalidRequest", "at must be a handle, { block, from, to } or { match }");
  }

  private checkBase(baseTx: unknown, blocks: string[]) {
    if (baseTx === undefined) return;
    const b = this.checkTx(baseTx, "baseTx");
    const touched = new Set<string>();
    for (let t = b + 1; t <= this.headTx; t++) for (const c of this.entry(t).local) involved(c).forEach((i) => touched.add(i));
    const hit = [...new Set(blocks)].filter((i) => touched.has(i));
    if (hit.length) {
      const doc = this.cur.doc;
      const first = hit[0];
      const text = table(doc).info.has(first) && table(doc).info.get(first)!.node.isTextblock ? blockText(table(doc).info.get(first)!.node) : null;
      refuse("Conflict", "changed since baseTx " + b, { headTx: this.headTx, reason: "stale", blocks: hit, current: text === null ? null : { block: first, text } });
    }
  }

  // ---- writes -------------------------------------------------------------------------------
  private draft(deciding?: Proposal) {
    const ids = this.idSource();
    const marks = new Set(this.source.docx?.trackedMarks ?? []);
    for (const c of this.source.docx?.clauses ?? []) {
      const p = this.cur.proposals.find((x) => x.clause && x.revisions[0] === c.revisions[0]);
      if (p && p.status === "pending" && p !== deciding) c.marks.forEach((k) => marks.add(k));
    }
    return { d: new Draft(this.cur.doc, ids, marks.size ? (n) => n.attrs.src !== null && n.attrs.src !== undefined && marks.has(n.attrs.src) : undefined), ids };
  }

  private runEdits(d: Draft, edits: Edit[], resolved: (Range | null)[], restoreDiff = diffLocal) {
    edits.forEach((e, i) => {
      const where = "edit " + i;
      let range: Range | null = null;
      if (resolved[i]) {
        const m = mapList(resolved[i]!, d.local, "proposal");
        if (typeof m === "string") refuse("InvalidEdit", where + " touches a range an earlier edit in this batch changed", { reason: "overlap", index: i });
        range = m as Range;
      }
      switch (e.op) {
        case "replace": d.replace(range!, e.text); break;
        case "format": d.format(range!, e.add, e.remove); break;
        case "insertBlock": d.insertBlock(e); break;
        case "removeBlock": d.removeBlock(e.block); break;
        case "splitBlock": d.splitBlock(e); break;
        case "joinBlocks": d.joinBlocks(e); break;
        case "moveBlock": d.moveBlock(e); break;
        case "setBlock": d.setBlock(e); break;
        case "restore": d.restore(e.blocks, restoreDiff); break;
        default: refuse("InvalidRequest", where + ": unknown op " + JSON.stringify(e.op));
      }
    });
  }

  private validateEdits(edits: unknown): Edit[] {
    if (!Array.isArray(edits) || edits.length === 0) return refuse("InvalidRequest", "edits must be a non-empty array");
    if (edits.length > LIMITS.maxEdits) refuse("BatchLimitExceeded", "more than " + LIMITS.maxEdits + " edits", { limit: "maxEdits", max: LIMITS.maxEdits });
    for (const e of edits) if (!e || typeof e !== "object" || typeof (e as any).op !== "string") refuse("InvalidRequest", "every edit needs an op");
    return edits as Edit[];
  }

  private targetBlocks(edits: Edit[], resolved: (Range | null)[]): string[] {
    const out: string[] = [];
    edits.forEach((e, i) => {
      if (resolved[i]) out.push(resolved[i]!.block);
      for (const k of ["block", "before", "after"]) if (typeof e[k] === "string") out.push(e[k]);
    });
    return out;
  }

  /** Map open anchors through this transaction's changes; mark touched ones stale. */
  private mapProposals(list: Proposal[], local: LocalChange[], doc: Node): Proposal[] {
    if (!local.length) return list;
    const t = table(doc);
    return list.map((p) => {
      if (p.status === "accepted") return p;
      if (p.clause) return mapClause(p, this.cur.doc, doc, local);
      const r = { block: p.block, from: p.from, to: p.to };
      const m = mapList(r, local, "proposal");
      let next: Proposal = p;
      if (typeof m === "string") {
        let cur = r;
        for (const c of local) cur = mapLoose(cur, c);
        next = { ...p, block: cur.block, from: cur.from, to: cur.to, stale: true };
      } else if (m.block !== p.block || m.from !== p.from || m.to !== p.to) next = { ...p, block: m.block, from: m.from, to: m.to };
      if (!next.stale) {
        const b = t.info.get(next.block);
        if (!b || !b.node.isTextblock || blockText(b.node).slice(next.from, next.to) !== next.oldText) next = { ...next, stale: true };
      }
      return next;
    });
  }

  private commit(kind: string, op: string, ctx: Ctx, input: Record<string, unknown>, d: Draft, ids: { seq: number; fresh: string[] }, proposals: Proposal[], diffLimit: number, extra: Partial<Entry> = {}) {
    const before = this.cur;
    const doc = d.doc;
    if (table(doc).order.length > LIMITS.maxBlocks) refuse("InvalidEdit", "the document would exceed maxBlocks", { reason: "schema", limit: "maxBlocks", max: LIMITS.maxBlocks });
    const dg = digestsOf(doc, proposals);
    const tx = this.headTx + 1;
    const changes = this.changeSet(tx, kind, ctx, dg.digest, before, doc, proposals, d, diffLimit);
    const transitions: Transition[] = [];
    const prevById = new Map(before.proposals.map((p) => [p.id, p]));
    const nextById = new Map(proposals.map((p) => [p.id, p]));
    for (const p of proposals) { const q = prevById.get(p.id) ?? null; if (q !== p) transitions.push({ id: p.id, before: q, after: p }); }
    for (const q of before.proposals) if (!nextById.has(q.id)) transitions.push({ id: q.id, before: q, after: null });
    this.commitIds(ids);
    this.states.push({ doc, proposals, ...dg });
    this.entries.push({ tx, release: RELEASE, op, ctx, input, digest: dg.digest, changes, local: d.local, inverse: d.inverse, transitions, edited: [...d.edited], kind, ...extra });
    return { tx, digest: dg.digest, changes: clone(changes) };
  }

  private changeSet(tx: number, kind: string, ctx: Ctx, digest: string, before: State, doc: Node, proposals: Proposal[], d: Draft, diffLimit: number): ChangeSet {
    const ta = table(before.doc), tb = table(doc);
    const blocks: NonNullable<ChangeSet["blocks"]> = [];
    let inserted = 0, updated = 0, removed = 0;
    for (const id of tb.order) {
      const y = tb.info.get(id)!;
      const x = ta.info.get(id);
      if (!x) { blocks.push({ id, op: "insert", state: blockState(y) }); inserted++; continue; }
      if (x.node === y.node && x.parent === y.parent) continue;
      if (stateKey(x) === stateKey(y)) continue;
      const ch: NonNullable<ChangeSet["blocks"]>[number] = { id, op: "update", state: blockState(y) };
      if (x.node.isTextblock && y.node.isTextblock) ch.range = changedSpan(blockText(x.node), blockText(y.node));
      blocks.push(ch);
      updated++;
    }
    for (const id of ta.order) if (!tb.info.has(id)) { blocks.push({ id, op: "remove" }); removed++; }
    const structure: NonNullable<ChangeSet["structure"]> = [];
    for (const p of tb.parents) {
      const now = tb.children.get(p) ?? [];
      const then = p === null || ta.info.has(p) ? ta.children.get(p) ?? [] : null;
      if (then === null || then.length !== now.length || then.some((x, i) => x !== now[i])) structure.push({ parent: p, children: now });
    }
    const review: ChangeSet["review"] = [];
    const prev = new Map(before.proposals.map((p) => [p.id, p]));
    const nextIds = new Set(proposals.map((p) => p.id));
    for (const p of proposals) {
      const q = prev.get(p.id);
      if (!q || q.status !== p.status || q.stale !== p.stale) review.push({ proposal: p.id, from: pstate(q), to: pstate(p) });
    }
    for (const q of before.proposals) if (!nextIds.has(q.id)) review.push({ proposal: q.id, from: pstate(q), to: null });
    let previous: Edit[] | null = d.inverse;
    if (previous.length > LIMITS.maxPreviousEdits) previous = null;
    else if (previous.some((e) => e.op === "restore") && utf8Length(JSON.stringify(previous)) > diffLimit) previous = null;
    const cs: ChangeSet = {
      tx, kind, actor: ctx.actor, time: ctx.time, digest, blocks, structure, lineage: d.lineage, review,
      counts: { inserted, updated, removed, structure: structure.length, review: review.length }, previous,
    };
    if (utf8Length(JSON.stringify(blocks)) + utf8Length(JSON.stringify(structure)) > diffLimit) {
      const ids = blocks.map((b) => b.id);
      cs.blocks = null;
      cs.structure = null;
      cs.truncated = true;
      cs.invalidate = utf8Length(JSON.stringify(ids)) > diffLimit ? "all" : ids;
    }
    return clone(cs);
  }

  private write<T>(f: () => T): Outcome<T> {
    return outcome(f);
  }

  apply(a?: unknown) {
    return this.write(() => {
      const args = this.args(a);
      const ctx = checkCtx(args.ctx);
      this.guard("apply", ctx.actor);
      const edits = this.validateEdits(args.edits);
      const diffLimit = this.diffLimit(args.diffLimit);
      const resolved = edits.map((e) => (e.op === "replace" || e.op === "format" ? this.resolve(e.at) : null));
      this.checkBase(args.baseTx, this.targetBlocks(edits, resolved));
      const { d, ids } = this.draft();
      this.runEdits(d, edits, resolved);
      const proposals = this.mapProposals(this.cur.proposals, d.local, d.doc);
      const input = clone({ edits, baseTx: args.baseTx, diffLimit: args.diffLimit });
      const v = this.commit("apply", "apply", ctx, input, d, ids, proposals, diffLimit);
      return { ...v, created: [...d.created] };
    });
  }

  propose(a?: unknown) {
    return this.write(() => {
      const args = this.args(a);
      const ctx = checkCtx(args.ctx);
      const diffLimit = this.diffLimit(args.diffLimit);
      if (args.insert !== undefined || args.strike !== undefined) return this.proposeClause(args, ctx, diffLimit);
      if (typeof args.text !== "string") refuse("InvalidRequest", "text must be a string");
      if (args.text.length > LIMITS.maxTextChars) refuse("TextTooLong", "text longer than maxTextChars", { limit: "maxTextChars", max: LIMITS.maxTextChars });
      const reason = checkReason(args.reason);
      const r = this.resolve(args.at);
      const doc = this.cur.doc;
      const b = table(doc).info.get(r.block)!;
      if (b.node.type.spec.code) refuse("InvalidEdit", "proposals are for paragraph and heading text, not code blocks", { reason: "notText", block: r.block });
      if (b.node.attrs.locked) refuse("UnsupportedRange", "block " + r.block + " is preserved", { block: r.block });
      const text = blockText(b.node);
      if (hasLeaf(b.node, r.from, r.to)) refuse("UnsupportedRange", "range covers an image or preserved content", { block: r.block });
      checkBoundaries(text, r.from, r.to, r.block);
      if (args.text.includes("￼")) refuse("InvalidEdit", "U+FFFC cannot be proposed", { reason: "schema" });
      const oldText = text.slice(r.from, r.to);
      if (oldText === args.text) refuse("InvalidEdit", "the proposal changes nothing", { reason: "noop", block: r.block });
      const open = this.cur.proposals.filter((p) => p.status === "pending");
      const dup = open.find((p) => !p.stale && !p.clause && p.actor?.id === ctx.actor.id && p.block === r.block && p.from === r.from && p.to === r.to && p.oldText === oldText && p.newText === args.text && p.reason === reason);
      if (dup) return { tx: this.headTx, digest: this.cur.digest, changes: null, proposal: dup.id, duplicate: true as const };
      const hits = open.filter((p) => (p.clause ? p.clause.op === "strike" && p.clause.blocks.includes(r.block) : p.block === r.block && overlaps(p, r)));
      if (hits.length) refuse("ProposalOverlap", "an open proposal already covers this range", { proposals: hits.map((p) => p.id), block: r.block });
      this.checkBase(args.baseTx, [r.block]);
      const { d, ids } = this.draft();
      const tx = this.headTx + 1;
      const p: Proposal = {
        id: ids.alloc("p"), status: "pending", stale: false, block: r.block, from: r.from, to: r.to, oldText, newText: args.text,
        author: ctx.actor.name ?? ctx.actor.id, actor: ctx.actor, authenticated: true, reason, createdTx: tx, createdAt: ctx.time,
        decidedTx: null, decidedBy: null, source: "core", revisions: [],
      };
      const input = clone({ at: args.at, text: args.text, reason: args.reason, baseTx: args.baseTx, diffLimit: args.diffLimit });
      const v = this.commit("propose", "propose", ctx, input, d, ids, [...this.cur.proposals, p], diffLimit);
      return { ...v, proposal: p.id };
    });
  }

  /** Propose whole paragraphs, inserted or struck (p3b §3). */
  private proposeClause(args: Record<string, any>, ctx: Ctx, diffLimit: number) {
    if (args.at !== undefined || args.text !== undefined || (args.insert !== undefined && args.strike !== undefined)) refuse("InvalidRequest", "propose takes exactly one of { at, text }, { insert } or { strike }");
    const reason = checkReason(args.reason);
    const doc = this.cur.doc;
    const t = table(doc);
    const docx = this.source.docx;
    const unsupported = (block: string, why: string | undefined, message: string): never => refuse("UnsupportedRange", message, why ? { block, reason: why } : { block });
    const { d, ids } = this.draft();
    let block: string, clause: Clause;
    if (args.insert !== undefined) {
      const spec = checkInsert(args.insert);
      const side = spec.after !== undefined ? "after" : "before";
      const anchor = blockInfo(doc, spec[side]);
      if (!isParagraph(anchor.node)) unsupported(anchor.id, "notParagraph", "clauses go before or after a paragraph or heading");
      const likes = spec.blocks.map((b) => {
        const n = blockInfo(doc, b.like ?? anchor.id).node;
        const id = n.attrs.id as string;
        if (!isParagraph(n) || (n.attrs.locked && b.like !== undefined)) unsupported(id, "notParagraph", "like must be an editable paragraph or heading");
        if (n.attrs.locked) unsupported(id, n.attrs.locked, "block " + id + " is preserved and its formatting cannot be copied; name another paragraph with like");
        const src = n.attrs.src ?? n.attrs.like;
        const f = docx && n.attrs.src !== null ? docx.facts[n.attrs.src] : null;
        if (docx && (src === null || (f && (f.type !== n.type.name || f.level !== (n.attrs.level ?? null))))) unsupported(id, "template", "block " + id + " has no source formatting to copy; name another paragraph with like");
        return n;
      });
      block = anchor.id;
      clause = { op: "insert", side, blocks: spec.blocks.map((b, i) => clauseBlock(likes[i], b.text, ids.alloc())) };
      const parent = anchor.parent === null ? doc : t.info.get(anchor.parent)!.node;
      const index = anchor.index + (side === "after" ? 1 : 0);
      if (!parent.canReplace(index, index, Fragment.fromArray(clause.blocks.map((b) => schema.nodes[b.type].create())))) refuse("InvalidEdit", "a " + clause.blocks[0].type + " is not allowed there", { reason: "schema", block });
    } else {
      const list = checkStrike(args.strike);
      const infos = list.map((id) => blockInfo(doc, id));
      for (const b of infos) {
        if (!isParagraph(b.node)) unsupported(b.id, "notParagraph", "only paragraphs and headings can be struck");
        if (b.node.attrs.locked) unsupported(b.id, b.node.attrs.locked, "block " + b.id + " is preserved");
        if (hasLeaf(b.node, 0, b.node.content.size)) unsupported(b.id, undefined, "block " + b.id + " holds an image or preserved content");
      }
      block = list[0];
      clause = { op: "strike", blocks: list };
      if (!placeOf(doc, { block, clause })) refuse("InvalidEdit", "struck paragraphs must be consecutive and in document order", { reason: "notContiguous", block });
      const parent = infos[0].parent === null ? doc : t.info.get(infos[0].parent)!.node;
      if (!parent.canReplace(infos[0].index, infos[0].index + list.length, Fragment.empty)) refuse("InvalidEdit", "their container needs one of these paragraphs", { reason: "lastChild", block });
      if (docx) {
        const facts = infos.map((b) => factsOf(docx, b.node.attrs));
        const bad = (test: (f: (typeof facts)[number]) => boolean) => infos[facts.findIndex(test)]?.id;
        const noted = bad((f) => f.comment), section = bad((f) => f.sect);
        if (noted) unsupported(noted, "annotation", "block " + noted + " holds a comment anchor");
        if (section) unsupported(section, "sectionBreak", "block " + section + " ends a section");
        const opens = facts.flatMap((f) => f.opens), closes = facts.flatMap((f) => f.closes);
        const half = bad((f) => f.opens.some((x) => !closes.includes(x)) || f.closes.some((x) => !opens.includes(x)));
        if (half) unsupported(half, "bookmark", "a bookmark starts or ends in block " + half + " and not in the other struck paragraphs");
      }
    }
    const open = this.cur.proposals.filter((p) => p.status === "pending");
    const at = placeOf(doc, { block, clause })!;
    const target = (c: Clause) => canonical(c.op === "strike" ? c.blocks : c.blocks.map((b) => [b.type, b.attrs, b.content]));
    const samePlace = (p: Proposal) => { const x = p.clause && placeOf(doc, p); return !!x && x.parent === at.parent && x.index === at.index && x.count === at.count; };
    const dup = open.find((p) => !p.stale && p.clause?.op === clause.op && p.actor?.id === ctx.actor.id && p.reason === reason && samePlace(p) && target(p.clause) === target(clause));
    if (dup) return { tx: this.headTx, digest: this.cur.digest, changes: null, proposal: dup.id, duplicate: true as const };
    const within = (gap: { parent: string | null; index: number }, r: { parent: string | null; index: number; count: number }) => gap.parent === r.parent && gap.index > r.index && gap.index < r.index + r.count;
    const hits = open.filter((p) => {
      if (!p.clause) return clause.op === "strike" && clause.blocks.includes(p.block);
      if (p.clause.op === "strike" && clause.op === "strike") return p.clause.blocks.some((id) => clause.blocks.includes(id));
      const x = placeOf(doc, p);
      if (!x) return false;
      if (p.clause.op === "insert" && clause.op === "insert") return samePlace(p);
      return clause.op === "insert" ? within(at, x) : within(x, at);
    });
    if (hits.length) refuse("ProposalOverlap", "an open proposal is already there", { proposals: hits.map((p) => p.id), block });
    this.checkBase(args.baseTx, clause.op === "strike" ? clause.blocks : [block]);
    const oldText = clause.op === "strike" ? clause.blocks.map((id) => blockText(t.info.get(id)!.node)).join("\n") : "";
    const newText = clause.op === "insert" ? args.insert.blocks.map((b: { text: string }) => b.text).join("\n") : "";
    const p: Proposal = {
      id: ids.alloc("p"), status: "pending", stale: false, block, from: 0, to: 0, oldText, newText,
      author: ctx.actor.name ?? ctx.actor.id, actor: ctx.actor, authenticated: true, reason, createdTx: this.headTx + 1, createdAt: ctx.time,
      decidedTx: null, decidedBy: null, source: "core", revisions: [], clause,
    };
    if (docx) {
      const x = planClauses(doc, docx, [...open.filter((q) => q.clause && !q.stale), p]).blocked.get(p.id);
      if (x) unsupported(x.block, x.reason, x.reason === "clauseBoundary" ? "Word needs a paragraph after this clause, or a matching one before it whose mark is free, to track it"
        : x.reason === "sectionBreak" ? "block " + x.block + " ends a section" : "the mark of block " + x.block + " already carries a tracked change");
    }
    const input = clone({ insert: args.insert, strike: args.strike, reason: args.reason, baseTx: args.baseTx, diffLimit: args.diffLimit });
    const v = this.commit("propose", "propose", ctx, input, d, ids, [...this.cur.proposals, p], diffLimit);
    return { ...v, proposal: p.id };
  }

  /** Put an undone clause decision back in its place: the paragraphs around it in `before`, the state being undone. */
  private reopenClause(p: Proposal, before: Node, after: Node): Proposal {
    const c = p.clause!;
    if (c.op === "strike") return placeOf(after, p) ? { ...p, stale: false } : { ...p, stale: true };
    const t = table(before);
    const first = t.info.get(c.blocks[0].id), last = t.info.get(c.blocks[c.blocks.length - 1].id);
    if (!first || !last) return { ...p, stale: true };
    const sibs = t.children.get(first.parent)!;
    const left = sibs[first.index - 1], right = sibs[last.index + 1];
    if (p.block === (c.side === "after" ? left : right)) return { ...p, stale: false };
    if (!left && !right) return { ...p, stale: true };
    return { ...p, stale: false, block: left ?? right, clause: { ...c, side: left ? "after" : "before" } };
  }

  private decide(a: unknown, decision: "accept" | "reject") {
    return this.write(() => {
      const args = this.args(a);
      const ctx = checkCtx(args.ctx);
      this.guard(decision, ctx.actor);
      const diffLimit = this.diffLimit(args.diffLimit);
      if (decision === "reject" && args.reason !== undefined && (typeof args.reason !== "string" || args.reason.length > LIMITS.maxReasonChars)) refuse("InvalidRequest", "reason too long");
      const p = this.cur.proposals.find((x) => x.id === args.proposal);
      if (!p) return refuse("ProposalNotFound", "no proposal " + JSON.stringify(args.proposal), { proposal: args.proposal });
      if (p.status !== "pending") refuse("ProposalClosed", "proposal " + p.id + " is " + p.status, { proposal: p.id, status: p.status });
      const { d, ids } = this.draft(p);
      const tx = this.headTx + 1;
      let proposals = this.cur.proposals;
      if (decision === "accept") {
        if (p.stale) refuse("ProposalStale", "the target changed after this proposal; propose again", { proposal: p.id });
        if (p.clause?.op === "strike") for (const id of p.clause.blocks) d.removeBlock(id);
        else if (p.clause) {
          let where: Edit = { [p.clause.side]: p.block };
          for (const b of p.clause.blocks) { d.insertBlock({ ...where, block: b }); where = { after: b.id }; }
        } else d.replace({ block: p.block, from: p.from, to: p.to }, p.newText);
        proposals = this.mapProposals(proposals.filter((x) => x.id !== p.id), d.local, d.doc);
        const done: Proposal = { ...p, status: "accepted", decidedTx: tx, decidedBy: ctx.actor, to: p.clause ? 0 : p.from + d.results[0].to - d.results[0].from };
        proposals = this.cur.proposals.map((x) => (x.id === p.id ? done : proposals.find((y) => y.id === x.id)!));
      } else {
        proposals = proposals.map((x) => (x.id === p.id ? { ...p, status: "rejected" as Status, decidedTx: tx, decidedBy: ctx.actor } : x));
      }
      const input = clone({ proposal: args.proposal, reason: args.reason, diffLimit: args.diffLimit });
      return this.commit(decision, decision, ctx, input, d, ids, proposals, diffLimit);
    });
  }
  accept(a?: unknown) { return this.decide(a, "accept"); }
  reject(a?: unknown) { return this.decide(a, "reject"); }

  undo(a?: unknown) {
    return this.write(() => {
      const args = this.args(a);
      const ctx = checkCtx(args.ctx);
      this.guard("undo", ctx.actor, args.tx);
      const diffLimit = this.diffLimit(args.diffLimit);
      if (args.tx === 0 && this.base === 0) refuse("InvalidRequest", "the import cannot be undone; use revertTo");
      const T = this.checkTx(args.tx, "tx");
      const E = this.entry(T);
      if (E.op === "open" || E.op === "restore") refuse("InvalidRequest", "tx " + T + " cannot be undone");
      const later: LocalChange[] = [];
      for (let t = T + 1; t <= this.headTx; t++) later.push(...this.entry(t).local);
      const dependent = (why: string): never => refuse("Conflict", "later work depends on tx " + T + " (" + why + ")", { headTx: this.headTx, reason: "dependent", blocks: [], tx: T });
      const laterIds = new Set(later.flatMap(involved));
      const mapped: Edit[] = [];
      const resolved: (Range | null)[] = [];
      for (const e of E.inverse) {
        if (e.op === "restore") { if (T < this.headTx) dependent("revert"); mapped.push(e); resolved.push(null); continue; }
        if (e.op === "replace" || e.op === "format") {
          const m = mapList(e.at as Range, later, "proposal");
          if (typeof m === "string") dependent("text " + m);
          mapped.push({ ...e, at: m });
          resolved.push(m as Range);
          continue;
        }
        for (const k of ["block", "before", "after", "id"]) if (typeof e[k] === "string" && laterIds.has(e[k])) dependent("block " + e[k]);
        if (e.op === "insertBlock" && e.block?.id && laterIds.has(e.block.id)) dependent("block " + e.block.id);
        mapped.push(e);
        resolved.push(null);
      }
      const now = new Map(this.cur.proposals.map((p) => [p.id, p]));
      for (const tr of E.transitions) {
        const cur = now.get(tr.id);
        if (tr.after === null) { if (cur) dependent("proposal " + tr.id); continue; }
        if (!cur || cur.status !== tr.after.status) dependent("proposal " + tr.id);
      }
      const { d, ids } = this.draft();
      this.runEdits(d, mapped, resolved.map((r) => r));
      let proposals: Proposal[];
      if (E.proposalsBefore) proposals = clone(E.proposalsBefore);
      else {
        proposals = this.mapProposals(this.cur.proposals, d.local, d.doc);
        const content = d.results.length === 1 ? d.results[0] : null;
        const changed = new Map<string, Proposal | null>();
        for (const tr of E.transitions) {
          if (tr.before === null && tr.after === null) continue;
          if (!tr.before || !tr.after) { if (tr.after && !tr.before) changed.set(tr.id, { ...proposals.find((p) => p.id === tr.id)!, status: "withdrawn" }); continue; }
          if (tr.before.status === tr.after.status && tr.before.stale === tr.after.stale) continue;
          const cur = proposals.find((p) => p.id === tr.id)!;
          let next: Proposal = { ...cur, status: tr.before.status, decidedTx: tr.before.decidedTx, decidedBy: tr.before.decidedBy };
          if (next.clause && tr.before.status === "pending" && tr.after.status === "accepted") next = this.reopenClause(next, this.cur.doc, d.doc);
          else if ((tr.before.status === "accepted") !== (tr.after.status === "accepted") && content) next = { ...next, block: content.block, from: content.from, to: content.to, stale: false };
          else if (tr.before.status === "pending") next = { ...next, stale: tr.before.stale || cur.stale };
          changed.set(tr.id, next);
        }
        proposals = proposals.map((p) => (changed.has(p.id) ? changed.get(p.id)! : p));
      }
      const input = clone({ tx: T, diffLimit: args.diffLimit });
      const extra: Partial<Entry> = E.proposalsBefore ? { proposalsBefore: clone(this.cur.proposals) } : {};
      return { ...this.commit("undo", "undo", ctx, input, d, ids, proposals, diffLimit, extra) };
    });
  }

  revertTo(a?: unknown) {
    return this.write(() => {
      const args = this.args(a);
      const ctx = checkCtx(args.ctx);
      this.guard("revertTo", ctx.actor);
      const diffLimit = this.diffLimit(args.diffLimit);
      const held = args.state !== undefined && Number.isInteger(args.tx) && args.tx >= 0 && args.tx < this.base;
      const T = held ? (args.tx as number) : this.checkTx(args.tx, "tx");
      if (args.baseTx !== undefined) {
        if (!Number.isInteger(args.baseTx)) refuse("InvalidRequest", "baseTx must be an integer tx");
        if (args.baseTx < 0 || args.baseTx > this.headTx) refuse("TxOutOfRange", "baseTx " + args.baseTx + " is outside " + (this.history ? 0 : this.base) + "–" + this.headTx, { headTx: this.headTx });
        const b = args.baseTx as number;
        if (b < this.headTx) refuse("Conflict", "changed since baseTx " + b, { headTx: this.headTx, reason: "stale", blocks: [] });
      }
      const target = held ? DocCore.stateOf(args.state, T) : this.states[T - this.base];
      const { d, ids } = this.draft();
      const blocks: unknown[] = [];
      target.doc.forEach((c) => blocks.push(specOf(c)));
      d.restore(blocks, diffLocal);
      const input = clone({ tx: T, baseTx: args.baseTx, diffLimit: args.diffLimit });
      return this.commit("revert", "revertTo", ctx, input, d, ids, clone(target.proposals), diffLimit, { proposalsBefore: clone(this.cur.proposals) });
    });
  }

  // ---- replay and restore -------------------------------------------------------------------
  /** @internal */
  setRelease(tx: number, release: string) { this.entry(tx).release = release; }
  /** @internal The document state a snapshot holds, for revertTo's `state` (H4). */
  static stateOf(snap: any, tx: number): State {
    if (!snap || snap.format !== SNAPSHOT_FORMAT || snap.tx !== tx) refuse("InvalidRequest", "state must be the snapshot of tx " + tx);
    let doc: Node;
    try { doc = schema.nodeFromJSON(snap.doc); } catch (e) { return refuse("InvalidRequest", "state document unreadable"); }
    const proposals: Proposal[] = clone(snap.proposals ?? []);
    return { doc, proposals, ...digestsOf(doc, proposals) };
  }
  /** @internal Replays log entries after the head (replayDoc's loop; H2, H3). */
  async replay(log: any[], verify: boolean, from: number) {
    const mismatch = (tx: number, why: string): never => refuse("ReplayMismatch", "replay differs at tx " + tx + ": " + why, { tx });
    for (let i = from; i < log.length; i++) {
      const e = log[i];
      const want = this.headTx + 1;
      if (!e || e.tx !== want) mismatch(want, "entries must be consecutive");
      const call = { ...(e.input ?? {}), ctx: e.ctx };
      let r: Outcome<unknown>;
      switch (e.op) {
        case "apply": r = this.apply(call); break;
        case "propose": r = this.propose(call); break;
        case "accept": r = this.accept(call); break;
        case "reject": r = this.reject(call); break;
        case "undo": r = this.undo(call); break;
        case "revertTo": r = this.revertTo(call); break;
        default: return mismatch(e.tx, "unknown op " + e.op);
      }
      if (!r.ok) mismatch(e.tx, r.code + " " + r.message);
      const h = this.head();
      if (!h.ok || h.value.tx !== e.tx || (verify && h.value.digest !== e.digest)) mismatch(e.tx, "digest");
      this.setRelease(e.tx, typeof e.release === "string" ? e.release : RELEASE);
    }
  }
  /** @internal */
  setHistory(history: unknown) {
    if (!Array.isArray(history) || history.length !== this.base + 1 || history.some((h, i) => !h || h.tx !== i || !Array.isArray(h.edited) || !Array.isArray(h.review))) refuse("InvalidRequest", "history must hold the provenance of tx 0 to the snapshot's tx");
    this.history = clone(history as Detail[]);
  }
  /** @internal */
  static async fromSnapshot(sourceIn: unknown, snap: any): Promise<DocCore> {
    if (!snap || snap.format !== SNAPSHOT_FORMAT) refuse("InvalidRequest", "not a " + SNAPSHOT_FORMAT + " snapshot");
    const beforeModes = snap.release === RELEASE_BEFORE_MODES;
    if (beforeModes ? snap.mode !== undefined : !isMode(snap.mode)) refuse("InvalidRequest", "the snapshot does not record a valid mode");
    const { rec } = DocCore.checkSource(sourceIn);
    if (snap.source?.sha256 !== rec.sha256) refuse("InvalidRequest", "snapshot belongs to another source");
    // Re-import with the snapshot's ID seed: the import's block IDs and parts, and the export base (H2).
    const imported = await DocCore.create({ actor: { id: "restore", kind: "system" }, time: "1970-01-01T00:00:00Z" }, snap.idSeed, sourceIn);
    const core = new DocCore(imported.source, snap.idSeed, beforeModes ? "edit" : snap.mode);
    core.origin = imported.states[0];
    let doc: Node;
    try { doc = schema.nodeFromJSON(snap.doc); } catch (e) { return refuse("ImportFailed", "snapshot document unreadable: " + (e instanceof Error ? e.message : String(e))); }
    const proposals: Proposal[] = clone(snap.proposals ?? []);
    core.seq = snap.seq;
    core.known = new Set(snap.known);
    core.base = snap.tx;
    const dg = digestsOf(doc, proposals);
    core.states.push({ doc, proposals, ...dg });
    core.entries.push({ tx: snap.tx, release: snap.release, op: "restore", ctx: null, input: {}, digest: dg.digest, changes: null, local: [], inverse: [], transitions: [], edited: [], kind: "restore" });
    return core;
  }
}

export const REVIEW_MESSAGES = {
  mode: "only a person or the host can open a Word document for direct editing; open it in review",
  proposalOnly: "this document is in review: propose the change instead",
  humanDecision: "this document is in review: a person decides",
} as const;
const reviewRequired = (reason: keyof typeof REVIEW_MESSAGES, op: string, actor: string): never => refuse("ReviewRequired", REVIEW_MESSAGES[reason], { mode: "review", reason, op, actor });

function checkReason(reason: unknown): string | null {
  if (reason !== undefined && (typeof reason !== "string" || reason.length > LIMITS.maxReasonChars)) refuse("InvalidRequest", "reason must be a string of at most " + LIMITS.maxReasonChars + " characters");
  return (reason as string | undefined) ?? null;
}
const clauseCount = (list: unknown, what: string): any[] => {
  if (!Array.isArray(list) || !list.length) return refuse("InvalidRequest", what + " must be a non-empty array");
  if (list.length > LIMITS.maxClauseBlocks) refuse("BatchLimitExceeded", "more than " + LIMITS.maxClauseBlocks + " paragraphs", { limit: "maxClauseBlocks", max: LIMITS.maxClauseBlocks });
  return list;
};
const closed = (v: unknown, keys: string[], what: string): Record<string, any> => {
  if (!v || typeof v !== "object" || Array.isArray(v)) return refuse("InvalidRequest", what + " must be an object");
  const extra = Object.keys(v).find((k) => !keys.includes(k) && (v as any)[k] !== undefined);
  if (extra) refuse("InvalidRequest", what + " has no field " + JSON.stringify(extra));
  return v as Record<string, any>;
};
function checkInsert(v: unknown): { after?: string; before?: string; blocks: { text: string; like?: string }[] } {
  const spec = closed(v, ["after", "before", "blocks"], "insert");
  if ((spec.after === undefined) === (spec.before === undefined)) refuse("InvalidRequest", "insert needs exactly one of after or before");
  let chars = 0;
  for (const b of clauseCount(spec.blocks, "insert.blocks")) {
    const { text, like } = closed(b, ["text", "like"], "an inserted paragraph");
    if (typeof text !== "string") refuse("InvalidRequest", "every inserted paragraph needs text");
    if (like !== undefined && typeof like !== "string") refuse("InvalidRequest", "like must be a block ID");
    if ((chars += text.length) > LIMITS.maxTextChars) refuse("TextTooLong", "text longer than maxTextChars", { limit: "maxTextChars", max: LIMITS.maxTextChars });
    if (/[\n\r\u2028\u2029]/.test(text)) refuse("InvalidEdit", "a line break in one paragraph; give each paragraph its own entry", { reason: "newline" });
    if (text.includes(OBJECT) || /[\u0000-\u0008\u000b-\u001f\uFFFE\uFFFF]/.test(text)) refuse("InvalidEdit", "the text holds characters Word cannot", { reason: "schema" });
    if (!text.trim()) refuse("InvalidEdit", "an inserted paragraph cannot be blank", { reason: "blank" });
  }
  return spec as any;
}
function checkStrike(v: unknown): string[] {
  const list = clauseCount(closed(v, ["blocks"], "strike").blocks, "strike.blocks");
  if (list.some((id) => typeof id !== "string")) refuse("InvalidRequest", "strike.blocks must hold block IDs");
  return [...list];
}
const FORMATS = ["strong", "em", "underline", "strike"];
/** A new paragraph formatted like `n` (p3b §3). */
function clauseBlock(n: Node, text: string, id: string): ClauseBlock {
  const runs: Node[] = [];
  n.forEach((c) => { if (c.isText && c.text!.trim()) runs.push(c); });
  const formats = runs.length ? FORMATS.filter((m) => runs.every((r) => r.marks.some((x) => x.type.name === m))) : [];
  const list = n.attrs.list ? { level: n.attrs.list.level as number, label: null } : null;
  const attrs: Record<string, unknown> = { src: null, like: n.attrs.src ?? n.attrs.like, style: n.attrs.style, list, locked: null };
  let type = "paragraph";
  if (n.type.name === "heading" && !n.attrs.inferred) { type = "heading"; attrs.level = n.attrs.level; attrs.inferred = false; }
  else if (list && formats.includes("strong") && isClauseTitle(text)) { type = "heading"; attrs.level = Math.min(list.level + 1, 6); attrs.inferred = true; }
  const content = inlineJSON(schema.nodes.paragraph.create(null, schema.text(text, marksFrom(formats.map((m) => ({ type: m })), "clause"))));
  return { type, id, attrs, content };
}

function overlaps(p: { from: number; to: number }, r: { from: number; to: number }) {
  if (p.from < p.to && r.from < r.to) return p.from < r.to && r.from < p.to;
  if (p.from === p.to && r.from === r.to) return p.from === r.from;
  const pt = p.from === p.to ? p : r, rg = p.from === p.to ? r : p;
  return rg.from < pt.from && pt.from < rg.to;
}

export async function openDoc(a: unknown): Promise<Outcome<DocCore>> {
  return outcomeAsync(async () => {
    const args = (a ?? {}) as Record<string, unknown>;
    return DocCore.create(args.ctx, args.idSeed, args.source, args.mode);
  });
}

export async function replayDoc(a: unknown): Promise<Outcome<DocCore>> {
  return outcomeAsync(async () => {
    const args = (a ?? {}) as Record<string, any>;
    const log = args.log;
    if (!Array.isArray(log) || !log.length || log[0]?.op !== "open") refuse("InvalidRequest", "log must start with the open entry");
    const mismatch = (tx: number, why: string): never => refuse("ReplayMismatch", "replay differs at tx " + tx + ": " + why, { tx });
    const e0 = log[0];
    const beforeModes = e0.release === RELEASE_BEFORE_MODES;
    if (beforeModes ? e0.input?.mode !== undefined : !isMode(e0.input?.mode)) mismatch(0, "the log does not record a valid mode");
    let core: DocCore;
    try {
      core = await DocCore.create(e0.ctx, e0.input?.idSeed, args.source, e0.input?.mode, beforeModes);
    } catch (e) {
      if (e instanceof Refusal && e.code === "InvalidRequest" && !args.source) throw e;
      return mismatch(0, e instanceof Error ? e.message : String(e));
    }
    const verify = args.verify !== false;
    const h0 = core.head();
    if (verify && (!h0.ok || h0.value.digest !== e0.digest)) mismatch(0, "import digest");
    core.setRelease(0, e0.release ?? RELEASE);
    await core.replay(log, verify, 1);
    return core;
  });
}

export async function restoreDoc(a: unknown): Promise<Outcome<DocCore>> {
  return outcomeAsync(async () => {
    const args = (a ?? {}) as Record<string, any>;
    const core = await DocCore.fromSnapshot(args.source, args.snapshot);
    if (args.history !== undefined) core.setHistory(args.history);
    if (args.log !== undefined) {
      if (!Array.isArray(args.log)) refuse("InvalidRequest", "log must be an array of entries");
      const verify = args.verify !== false;
      const log = args.log as any[];
      let i = 0;
      const S = (args.snapshot as any).tx;
      if (log[0]?.tx === S) {
        const h = core.head();
        if (verify && (!h.ok || h.value.digest !== log[0].digest)) refuse("ReplayMismatch", "replay differs at tx " + S + ": snapshot digest", { tx: S });
        i = 1;
      }
      await core.replay(log, verify, i);
    }
    return core;
  });
}
