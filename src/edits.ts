import { Fragment, Slice, type Node, type NodeType } from "prosemirror-model";
import { ReplaceStep, Transform, canJoin } from "prosemirror-transform";
import { refuse } from "./errors.ts";
import { LIMITS } from "./limits.ts";
import { blockInfo, containsOpaque, inlineFromJSON, specOf, subtreeIds, table, textblockInfo, validId, type BlockInfo } from "./model.ts";
import { schema } from "./schema.ts";
import { blockText, hasLeaf, inheritedMarks, inlineNodes, isBoundary, marksFrom, spansOf, textLength } from "./text.ts";

export type Range = { block: string; from: number; to: number };
export type LocalChange =
  | { kind: "text"; block: string; from: number; to: number; len: number }
  | { kind: "marks"; block: string; from: number; to: number }
  | { kind: "split"; block: string; at: number; right: string }
  | { kind: "join"; block: string; retired: string; leftLen: number }
  | { kind: "remove"; ids: string[] }
  | { kind: "insert"; ids: string[] }
  | { kind: "move"; block: string }
  | { kind: "attrs"; block: string };
export type Lineage = { op: "split"; block: string; into: string } | { op: "join"; block: string; retired: string };
export type Edit = Record<string, any>;

export const involved = (c: LocalChange): string[] =>
  c.kind === "remove" || c.kind === "insert" ? c.ids : c.kind === "split" ? [c.block, c.right] : c.kind === "join" ? [c.block, c.retired] : [c.block];

/** Map a range through one change. "handle" ignores mark changes; "proposal" treats them as touching. */
export function mapOne(r: Range, c: LocalChange, mode: "handle" | "proposal"): Range | "changed" | "vanished" {
  switch (c.kind) {
    case "text": {
      if (c.block !== r.block) return r;
      if (c.to > c.from) {
        if (c.from < r.to && c.to > r.from) return "changed";
        if (r.from === r.to && c.from < r.from && c.to > r.from) return "changed";
      } else {
        if (r.from < c.from && c.from < r.to) return "changed";
        if (r.from === r.to && c.from === r.from) return "changed";
      }
      const delta = c.len - (c.to - c.from);
      if (c.to <= r.from) return { block: r.block, from: r.from + delta, to: r.to + delta };
      return r;
    }
    case "marks":
      if (mode === "proposal" && c.block === r.block && c.from < r.to && c.to > r.from) return "changed";
      return r;
    case "split":
      if (c.block !== r.block) return r;
      if (r.to <= c.at) return r;
      if (r.from >= c.at) return { block: c.right, from: r.from - c.at, to: r.to - c.at };
      return "changed";
    case "join":
      if (r.block === c.retired) return { block: c.block, from: r.from + c.leftLen, to: r.to + c.leftLen };
      return r;
    case "remove":
      return c.ids.includes(r.block) ? "vanished" : r;
    default:
      return r;
  }
}

/** Best-effort position mapping that never fails (for anchors already stale). */
export function mapLoose(r: Range, c: LocalChange): Range {
  const m = mapOne(r, c, "handle");
  if (m === "vanished") return r;
  if (m !== "changed") return m;
  if (c.kind === "text") {
    const f = (p: number, end: boolean) => (p <= c.from ? p : p >= c.to ? p + c.len - (c.to - c.from) : end ? c.from + c.len : c.from);
    return { block: r.block, from: f(r.from, false), to: Math.max(f(r.from, false), f(r.to, true)) };
  }
  if (c.kind === "split") return { block: r.block, from: Math.min(r.from, c.at), to: Math.min(r.to, c.at) };
  return r;
}

export function mapList(r: Range, changes: LocalChange[], mode: "handle" | "proposal"): Range | "changed" | "vanished" {
  let cur: Range = r;
  for (const c of changes) {
    const m = mapOne(cur, c, mode);
    if (typeof m === "string") return m;
    cur = m;
  }
  return cur;
}

export function checkBoundaries(text: string, from: number, to: number, block: string) {
  if (!isBoundary(text, from) || !isBoundary(text, to)) refuse("PartialGrapheme", "range " + from + "–" + to + " splits a character", { block, from, to });
}

export interface IdSource {
  alloc(): string;
  claim(id: string): void;
  isLive(doc: Node, id: string): boolean;
}

/** One transaction in progress. Nothing reaches the engine until it commits. */
export class Draft {
  tr: Transform;
  local: LocalChange[] = [];
  lineage: Lineage[] = [];
  edited = new Set<string>();
  inverse: Edit[] = [];
  created: string[] = [];
  results: Range[] = [];
  readonly ids: IdSource;
  /** Textblocks whose source paragraph mark carries a tracked change (p2 §8): not split, joined or removed. */
  private readonly tracked: (n: Node) => boolean;
  constructor(doc: Node, ids: IdSource, tracked: (n: Node) => boolean = () => false) {
    this.tr = new Transform(doc);
    this.ids = ids;
    this.tracked = tracked;
  }
  private markGuard(n: Node, id: string, what: string) {
    let hit = n.isTextblock && this.tracked(n);
    if (!hit) n.descendants((c) => { if (c.isTextblock && this.tracked(c)) hit = true; return !hit; });
    if (hit) refuse("UnsupportedRange", "a paragraph whose mark is a tracked change cannot be " + what, { block: id, reason: "paragraphMarkRevision" });
  }
  get doc() { return this.tr.doc; }

  private step(step: ReplaceStep, reason: string, block?: string) {
    const r = this.tr.maybeStep(step);
    if (r.failed) refuse("InvalidEdit", "the edit would make the document invalid", { reason, block });
  }
  private textTarget(range: Range, forEdit: string): { b: BlockInfo; start: number; text: string } {
    const b = textblockInfo(this.doc, range.block);
    if (b.node.attrs.locked) refuse("UnsupportedRange", "block " + b.id + " is preserved and cannot be edited (" + b.node.attrs.locked + ")", { block: b.id, reason: b.node.attrs.locked });
    const text = blockText(b.node);
    if (!Number.isInteger(range.from) || !Number.isInteger(range.to) || range.from < 0 || range.to < range.from || range.to > text.length)
      refuse("InvalidEdit", forEdit + ": range " + range.from + "–" + range.to + " is outside the block (length " + text.length + ")", { reason: "schema", block: b.id });
    if (hasLeaf(b.node, range.from, range.to)) refuse("UnsupportedRange", "range covers an image or preserved content", { block: b.id, from: range.from, to: range.to });
    checkBoundaries(text, range.from, range.to, b.id);
    return { b, start: b.pos + 1, text };
  }

  replace(range: Range, text: unknown) {
    if (textLength(text) > LIMITS.maxTextChars) refuse("TextTooLong", "text longer than maxTextChars", { limit: "maxTextChars", max: LIMITS.maxTextChars });
    const { b, start } = this.textTarget(range, "replace");
    const code = !!b.node.type.spec.code;
    const nodes = inlineNodes(text, inheritedMarks(b.node, range.from, range.to), code, "replace");
    const old = spansOf(b.node, range.from, range.to);
    const frag = Fragment.fromArray(nodes);
    this.step(new ReplaceStep(start + range.from, start + range.to, new Slice(frag, 0, 0)), "schema", b.id);
    const len = frag.size;
    this.local.push({ kind: "text", block: b.id, from: range.from, to: range.to, len });
    this.inverse.unshift({ op: "replace", at: { block: b.id, from: range.from, to: range.from + len }, text: old });
    this.edited.add(b.id);
    this.results.push({ block: b.id, from: range.from, to: range.from + len });
  }

  format(range: Range, add: unknown, remove: unknown) {
    const { b, start } = this.textTarget(range, "format");
    if (range.to <= range.from) refuse("InvalidEdit", "format needs a non-empty range", { reason: "emptyRange", block: b.id });
    if (b.node.type.spec.code) refuse("InvalidEdit", "code blocks carry no marks", { reason: "schema", block: b.id });
    const adds = add === undefined ? [] : (add as any[]);
    const removes = remove === undefined ? [] : (remove as any[]);
    if (!Array.isArray(adds) || !Array.isArray(removes)) refuse("InvalidRequest", "format: add and remove must be arrays");
    const old = spansOf(b.node, range.from, range.to);
    for (const name of removes) {
      const t = schema.marks[name as string];
      if (!t) refuse("InvalidRequest", "format: unknown mark " + JSON.stringify(name));
      this.tr.removeMark(start + range.from, start + range.to, t);
    }
    for (const m of marksFrom(adds, "format")) this.tr.addMark(start + range.from, start + range.to, m);
    this.local.push({ kind: "marks", block: b.id, from: range.from, to: range.to });
    this.inverse.unshift({ op: "replace", at: { block: b.id, from: range.from, to: range.to }, text: old });
    this.edited.add(b.id);
  }

  /** Build a node from a BlockSpec. `restore` permits any ID not used twice within the spec set. */
  build(spec: any, live: (id: string) => boolean, seen: Set<string>, where: string, restore = false): Node {
    if (!spec || typeof spec !== "object" || typeof spec.type !== "string") return refuse("InvalidRequest", where + ": block needs a type");
    const type: NodeType | undefined = schema.nodes[spec.type];
    if (!type || type.isInline || type.name === "doc" || (type.name === "opaque" && !restore)) refuse("InvalidEdit", where + ": cannot insert a block of type " + JSON.stringify(spec.type), { reason: "schema" });
    const attrSpec = type!.spec.attrs ?? {};
    const attrs: Record<string, unknown> = {};
    if (spec.attrs !== undefined && (typeof spec.attrs !== "object" || spec.attrs === null)) refuse("InvalidRequest", where + ": attrs must be an object");
    for (const [k, v] of Object.entries(spec.attrs ?? {})) {
      if (k === "id") continue;
      if (!(k in attrSpec)) refuse("InvalidRequest", where + ": " + type!.name + " has no attribute " + k);
      attrs[k] = v;
    }
    if (spec.level !== undefined) attrs.level = spec.level;
    if (spec.language !== undefined) attrs.language = spec.language;
    if ("level" in attrs && (!Number.isInteger(attrs.level) || (attrs.level as number) < 1 || (attrs.level as number) > 6)) refuse("InvalidRequest", where + ": level must be 1–6");
    let id: string;
    if (spec.id !== undefined && spec.id !== null) {
      if (!validId(spec.id)) refuse("InvalidRequest", where + ": bad id");
      if (seen.has(spec.id) || (!restore && live(spec.id))) refuse("InvalidEdit", where + ": id " + spec.id + " is in use", { reason: "idTaken" });
      id = spec.id;
      this.ids.claim(id);
    } else id = this.ids.alloc();
    seen.add(id);
    attrs.id = id;
    if (!restore && attrs.src !== undefined && attrs.src !== null) {
      const used = table(this.doc).order.some((bid) => table(this.doc).info.get(bid)!.node.attrs.src === attrs.src && (table(this.doc).info.get(bid)!.node.type.name === "table") === (type!.name === "table"));
      if (used) refuse("InvalidEdit", where + ": source paragraph " + attrs.src + " is in use", { reason: "idTaken" });
    }
    let content: Node[] = [];
    if (type!.isTextblock) {
      const code = !!type!.spec.code;
      if (spec.content !== undefined) content = inlineFromJSON(spec.content, code, where);
      else if (spec.text !== undefined) {
        if (textLength(spec.text) > LIMITS.maxTextChars) refuse("TextTooLong", "text longer than maxTextChars", { limit: "maxTextChars", max: LIMITS.maxTextChars });
        content = inlineNodes(spec.text, [], code, where);
      }
    } else if (!type!.isLeaf) {
      if (spec.children !== undefined && !Array.isArray(spec.children)) refuse("InvalidRequest", where + ": children must be an array");
      content = (spec.children ?? []).map((c: any) => this.build(c, live, seen, where, restore));
    }
    try {
      return type!.createChecked(attrs, content);
    } catch {
      return refuse("InvalidEdit", where + ": content not allowed in " + type!.name, { reason: "schema" });
    }
  }

  insertBlock(e: Edit) {
    const ref = this.sibling(e);
    const doc = this.doc;
    const live = (id: string) => table(doc).info.has(id);
    const node = this.build(e.block, live, new Set(), "insertBlock");
    const parentNode = ref.parent === null ? doc : table(doc).info.get(ref.parent)!.node;
    const index = ref.info.index + (e.after !== undefined ? 1 : 0);
    if (!parentNode.canReplace(index, index, Fragment.from(node))) refuse("InvalidEdit", "a " + node.type.name + " is not allowed there", { reason: "schema", block: ref.info.id });
    const pos = e.after !== undefined ? ref.info.pos + ref.info.node.nodeSize : ref.info.pos;
    this.step(new ReplaceStep(pos, pos, new Slice(Fragment.from(node), 0, 0)), "schema");
    const ids = subtreeIds(node);
    this.local.push({ kind: "insert", ids });
    ids.forEach((i) => this.edited.add(i));
    this.created.push(...ids);
    this.inverse.unshift({ op: "removeBlock", block: node.attrs.id });
  }

  private sibling(e: Edit): { info: BlockInfo; parent: string | null } {
    const hasB = e.before !== undefined, hasA = e.after !== undefined;
    if (hasB === hasA) refuse("InvalidRequest", "give exactly one of before or after");
    const info = blockInfo(this.doc, hasB ? e.before : e.after);
    return { info, parent: info.parent };
  }

  private position(info: BlockInfo): Edit {
    const t = table(this.doc);
    const sibs = t.children.get(info.parent)!;
    const i = sibs.indexOf(info.id);
    return i + 1 < sibs.length ? { before: sibs[i + 1] } : { after: sibs[i - 1] };
  }

  removeBlock(id: unknown) {
    const info = blockInfo(this.doc, id);
    if (containsOpaque(info.node)) refuse("UnsupportedRange", "preserved content cannot be removed", { block: info.id });
    if (info.node.attrs.locked) refuse("UnsupportedRange", "block " + info.id + " is preserved", { block: info.id });
    this.markGuard(info.node, info.id, "removed");
    const parentNode = info.parent === null ? this.doc : table(this.doc).info.get(info.parent)!.node;
    if (!parentNode.canReplace(info.index, info.index + 1, Fragment.empty)) refuse("InvalidEdit", "its parent needs this block", { reason: "lastChild", block: info.id });
    const where = this.position(info);
    const spec = specOf(info.node);
    this.step(new ReplaceStep(info.pos, info.pos + info.node.nodeSize, Slice.empty), "lastChild", info.id);
    this.local.push({ kind: "remove", ids: subtreeIds(info.node) });
    this.edited.add(info.id);
    this.inverse.unshift({ op: "insertBlock", ...where, block: spec });
  }

  splitBlock(e: Edit) {
    const b = textblockInfo(this.doc, e.block);
    if (b.node.attrs.locked) refuse("UnsupportedRange", "block " + b.id + " is preserved", { block: b.id });
    this.markGuard(b.node, b.id, "split");
    const text = blockText(b.node);
    if (!Number.isInteger(e.offset) || e.offset < 0 || e.offset > text.length) refuse("InvalidEdit", "offset outside the block", { reason: "schema", block: b.id });
    checkBoundaries(text, e.offset, e.offset, b.id);
    let right: string;
    if (e.id !== undefined) {
      if (!validId(e.id)) refuse("InvalidRequest", "bad id");
      if (table(this.doc).info.has(e.id)) refuse("InvalidEdit", "id " + e.id + " is in use", { reason: "idTaken" });
      right = e.id;
      this.ids.claim(right);
    } else right = this.ids.alloc();
    const attrs: Record<string, unknown> = { ...b.node.attrs, id: right };
    if ("src" in attrs) { attrs.like = b.node.attrs.src ?? b.node.attrs.like; attrs.src = null; }
    try {
      this.tr.split(b.pos + 1 + e.offset, 1, [{ type: b.node.type, attrs }]);
    } catch {
      refuse("InvalidEdit", "cannot split here", { reason: "schema", block: b.id });
    }
    this.local.push({ kind: "split", block: b.id, at: e.offset, right });
    this.lineage.push({ op: "split", block: b.id, into: right });
    this.edited.add(b.id).add(right);
    this.created.push(right);
    this.inverse.unshift({ op: "joinBlocks", block: b.id });
  }

  joinBlocks(e: Edit) {
    const b = textblockInfo(this.doc, e.block);
    const t = table(this.doc);
    const sibs = t.children.get(b.parent)!;
    const nextId = sibs[sibs.indexOf(b.id) + 1];
    const next = nextId ? t.info.get(nextId)! : null;
    if (!next || !next.node.isTextblock) return refuse("InvalidEdit", "no following textblock to join", { reason: "schema", block: b.id });
    if (b.node.attrs.locked || next.node.attrs.locked) refuse("UnsupportedRange", "preserved blocks cannot be joined", { block: b.id });
    this.markGuard(b.node, b.id, "joined");
    this.markGuard(next.node, next.id, "joined");
    const leftLen = b.node.content.size;
    const pos = b.pos + b.node.nodeSize;
    if (!canJoin(this.doc, pos)) refuse("InvalidEdit", "these blocks cannot be joined", { reason: "schema", block: b.id });
    const { id: _id, ...rightAttrs } = next.node.attrs;
    this.tr.join(pos);
    this.local.push({ kind: "join", block: b.id, retired: next.id, leftLen });
    this.lineage.push({ op: "join", block: b.id, retired: next.id });
    this.edited.add(b.id);
    this.inverse.unshift({ op: "splitBlock", block: b.id, offset: leftLen, id: next.id }, { op: "setBlock", block: next.id, type: next.node.type.name, attrs: rightAttrs });
  }

  moveBlock(e: Edit) {
    const info = blockInfo(this.doc, e.block);
    const ref = this.sibling(e);
    if (info.node.type.name === "opaque" || containsOpaque(info.node)) refuse("UnsupportedRange", "preserved content cannot be moved", { block: info.id });
    if (ref.info.id === info.id || (ref.info.pos > info.pos && ref.info.pos < info.pos + info.node.nodeSize)) refuse("InvalidEdit", "cannot move a block next to itself or into itself", { reason: "sameBlock", block: info.id });
    const back = this.position(info);
    const target = e.after !== undefined ? ref.info.pos + ref.info.node.nodeSize : ref.info.pos;
    const node = info.node;
    this.step(new ReplaceStep(info.pos, info.pos + node.nodeSize, Slice.empty), "lastChild", info.id);
    const at = this.tr.mapping.maps[this.tr.mapping.maps.length - 1].map(target, e.after !== undefined ? -1 : 1);
    this.step(new ReplaceStep(at, at, new Slice(Fragment.from(node), 0, 0)), "schema", info.id);
    this.local.push({ kind: "move", block: info.id });
    this.edited.add(info.id);
    this.inverse.unshift({ op: "moveBlock", block: info.id, ...back });
  }

  setBlock(e: Edit) {
    const info = blockInfo(this.doc, e.block);
    const node = info.node;
    if (node.attrs.locked) refuse("UnsupportedRange", "block " + info.id + " is preserved", { block: info.id });
    let type = node.type;
    if (e.type !== undefined) {
      const t = schema.nodes[e.type];
      if (!t || !node.isTextblock || !t.isTextblock) refuse("InvalidEdit", "only textblocks can change type, to paragraph, heading or code_block", { reason: "schema", block: info.id });
      type = t;
    }
    if (e.attrs !== undefined && (typeof e.attrs !== "object" || e.attrs === null)) refuse("InvalidRequest", "attrs must be an object");
    const spec = type.spec.attrs ?? {};
    const attrs: Record<string, unknown> = {};
    for (const k of Object.keys(spec)) attrs[k] = k in node.attrs ? node.attrs[k] : (spec[k] as any).default;
    for (const [k, v] of Object.entries(e.attrs ?? {})) {
      if (k === "id") continue;
      if (!(k in spec)) refuse("InvalidRequest", type.name + " has no attribute " + k);
      attrs[k] = v;
    }
    if (e.level !== undefined) attrs.level = e.level;
    if (e.language !== undefined) attrs.language = e.language;
    attrs.id = node.attrs.id;
    if ("level" in attrs && (!Number.isInteger(attrs.level) || (attrs.level as number) < 1 || (attrs.level as number) > 6)) refuse("InvalidRequest", "level must be 1–6");
    if ("src" in attrs && attrs.src !== null && attrs.src !== node.attrs.src) {
      const t = table(this.doc);
      if (t.order.some((bid) => bid !== info.id && t.info.get(bid)!.node.attrs.src === attrs.src && t.info.get(bid)!.node.type.name !== "table")) refuse("InvalidEdit", "source paragraph in use", { reason: "idTaken" });
    }
    if (!type.validContent(node.content)) refuse("InvalidEdit", "content not allowed in " + type.name, { reason: "schema", block: info.id });
    const { id: _id, ...oldAttrs } = node.attrs;
    this.tr.setNodeMarkup(info.pos, type, attrs);
    this.local.push({ kind: "attrs", block: info.id });
    this.edited.add(info.id);
    this.inverse.unshift({ op: "setBlock", block: info.id, type: node.type.name, attrs: oldAttrs });
  }

  restore(blocks: unknown, diffLocal: (a: Node, b: Node) => { local: LocalChange[]; edited: string[] }) {
    if (!Array.isArray(blocks) || !blocks.length) refuse("InvalidRequest", "restore needs a non-empty blocks array");
    const before = this.doc;
    const seen = new Set<string>();
    const nodes = (blocks as any[]).map((s) => this.build(s, () => false, seen, "restore", true));
    const old: unknown[] = [];
    before.forEach((c) => old.push(specOf(c)));
    this.step(new ReplaceStep(0, before.content.size, new Slice(Fragment.fromArray(nodes), 0, 0)), "schema");
    const d = diffLocal(before, this.doc);
    this.local.push(...d.local);
    d.edited.forEach((i) => this.edited.add(i));
    this.inverse.unshift({ op: "restore", blocks: old });
  }
}

