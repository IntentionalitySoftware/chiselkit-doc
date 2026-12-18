import { Fragment, type Node } from "prosemirror-model";
import { refuse } from "./errors.ts";
import { canonical } from "./hash.ts";
import { schema, TEXTBLOCKS } from "./schema.ts";
import { blockText, inlineJSON, marksFrom, type Inline } from "./text.ts";

export type BlockInfo = { id: string; "node": Node; pos: number; parent: string | null; index: number };
export type BlockState = { id: string; type: string; parent: string | null; attrs: Record<string, unknown>; content?: Inline[] };
export type Table = {
  order: string[];
  info: Map<string, BlockInfo>;
  children: Map<string | null, string[]>;
  parents: (string | null)[];
};

/** A cache of the few most recently used documents: history states keep no derived tables. */
export function recent<V>(size: number) {
  const m = new Map<Node, V>();
  return {
    get(k: Node) { const v = m.get(k); if (v !== undefined) { m.delete(k); m.set(k, v); } return v; },
    set(k: Node, v: V) { m.delete(k); m.set(k, v); if (m.size > size) m.delete(m.keys().next().value!); },
  };
}
const tables = recent<Table>(8);

/** Every block of a document by ID, in pre-order. Cached per (immutable) document node. */
export function table(doc: Node): Table {
  let t = tables.get(doc);
  if (t) return t;
  const order: string[] = [];
  const info = new Map<string, BlockInfo>();
  const children = new Map<string | null, string[]>();
  const parents: (string | null)[] = [null];
  const walk = (nd: Node, start: number, parent: string | null) => {
    const list: string[] = [];
    nd.forEach((child, offset, index) => {
      if (child.isInline) return;
      const id = String(child.attrs.id);
      const pos = start + offset;
      order.push(id);
      list.push(id);
      if (!info.has(id)) info.set(id, { id, "node": child, pos, parent, index });
      if (!child.isTextblock && !child.isAtom && child.childCount) {
        parents.push(id);
        walk(child, pos + 1, id);
      }
    });
    if (list.length) children.set(parent, list);
  };
  walk(doc, 0, null);
  t = { order, info, children, parents };
  tables.set(doc, t);
  return t;
}

export function blockInfo(doc: Node, id: unknown): BlockInfo {
  if (typeof id !== "string") return refuse("InvalidRequest", "block must be a block ID string");
  const b = table(doc).info.get(id);
  if (!b) return refuse("UnknownBlock", "no block " + JSON.stringify(id), { block: id });
  return b;
}

export function textblockInfo(doc: Node, id: unknown): BlockInfo {
  const b = blockInfo(doc, id);
  if (!b.node.isTextblock) refuse("InvalidEdit", "block " + b.id + " is not a textblock", { reason: "notTextblock", block: b.id });
  return b;
}

const stateCache = new WeakMap<Node, BlockState>();
export function blockState(b: BlockInfo): BlockState {
  const { id: _id, ...attrs } = b.node.attrs;
  const s: BlockState = { id: b.id, type: b.node.type.name, parent: b.parent, attrs };
  if (b.node.isTextblock) s.content = inlineJSON(b.node);
  return s;
}
/** Canonical form of a block state, cached per node when the parent is the same. */
export function stateKey(b: BlockInfo): string {
  const hit = stateCache.get(b.node);
  if (hit && hit.parent === b.parent) return (hit as any).__key;
  const s = blockState(b) as any;
  Object.defineProperty(s, "__key", { value: canonical(s), enumerable: false });
  stateCache.set(b.node, s);
  return s.__key;
}

export function view(doc: Node) {
  const t = table(doc);
  return {
    blocks: t.order.map((id) => blockState(t.info.get(id)!)),
    children: t.parents.filter((p) => t.children.has(p)).map((p) => ({ parent: p, children: t.children.get(p)! })),
  };
}

/** A BlockSpec that rebuilds `node` exactly (IDs and attributes included). */
export function specOf(nd: Node): Record<string, unknown> {
  const { id, ...attrs } = nd.attrs;
  const spec: Record<string, unknown> = { type: nd.type.name, id, attrs };
  if (nd.isTextblock) spec.content = inlineJSON(nd);
  else if (!nd.isAtom && nd.childCount) {
    const children: unknown[] = [];
    nd.forEach((c) => children.push(specOf(c)));
    spec.children = children;
  }
  return spec;
}

export function subtreeIds(nd: Node): string[] {
  const ids = [String(nd.attrs.id)];
  nd.descendants((c) => {
    if (c.isInline) return false;
    ids.push(String(c.attrs.id));
    return true;
  });
  return ids;
}

export function containsOpaque(nd: Node): boolean {
  if (nd.type.name === "opaque") return true;
  let found = false;
  nd.descendants((c) => { if (c.type.name === "opaque") found = true; return !found && !c.isInline; });
  return found;
}

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
export const validId = (id: unknown): id is string => typeof id === "string" && ID_RE.test(id);

/** Inline content from Inline[] (exact) for restore and revive. */
export function inlineFromJSON(content: unknown, code: boolean, where: string): Node[] {
  if (!Array.isArray(content)) refuse("InvalidRequest", where + ": content must be an array");
  const out: Node[] = [];
  for (const it of content as any[]) {
    if (it && typeof it.text === "string") {
      if (!it.text) continue;
      out.push(code ? schema.text(it.text) : schema.text(it.text, marksFrom(it.marks, where)));
    } else if (it && it.type === "hard_break") out.push(schema.nodes.hard_break.create());
    else if (it && (it.type === "image" || it.type === "opaque_inline")) {
      const type = schema.nodes[it.type];
      const attrs: Record<string, unknown> = {};
      for (const k of Object.keys(type.spec.attrs ?? {})) if (it.attrs && k in it.attrs) attrs[k] = it.attrs[k];
      out.push(type.create(attrs));
    } else refuse("InvalidRequest", where + ": bad inline content");
  }
  return out;
}

export function isTextblockType(name: string) {
  return TEXTBLOCKS.has(name);
}

export function textOfBlock(doc: Node, id: string): string | null {
  const b = table(doc).info.get(id);
  return b && b.node.isTextblock ? blockText(b.node) : null;
}

export const emptyFragment = Fragment.empty;
