import { Fragment, type Mark, type Node } from "prosemirror-model";
import { refuse } from "./errors.ts";
import { schema, MARK_TYPES } from "./schema.ts";

export const OBJECT = "\uFFFC";

export type MarkJSON = { type: string; href?: string; title?: string };
export type Inline = { text: string; marks?: MarkJSON[] } | { type: "hard_break" } | { type: "image" | "opaque_inline"; attrs: Record<string, unknown> };
export type Span = { text: string; marks?: MarkJSON[] };

/** A textblock's text: hard_break is "\n", other leaves are U+FFFC; offsets are UTF-16 units. */
export function blockText(nd: Node): string {
  let s = "";
  nd.forEach((child) => {
    if (child.isText) s += child.text;
    else if (child.type.name === "hard_break") s += "\n";
    else s += OBJECT;
  });
  return s;
}

export function marksJSON(marks: readonly Mark[]): MarkJSON[] {
  return marks.map((m) => {
    const j: MarkJSON = { type: m.type.name };
    if (m.type.name === "link") {
      j.href = m.attrs.href;
      if (m.attrs.title != null) j.title = m.attrs.title;
    }
    return j;
  });
}

export function inlineJSON(nd: Node): Inline[] {
  const out: Inline[] = [];
  nd.forEach((child) => {
    if (child.isText) {
      const marks = marksJSON(child.marks);
      out.push(marks.length ? { text: child.text!, marks } : { text: child.text! });
    } else if (child.type.name === "hard_break") out.push({ type: "hard_break" });
    else out.push({ type: child.type.name as "image" | "opaque_inline", attrs: { ...child.attrs } });
  });
  return out;
}

export function marksFrom(list: unknown, where: string): Mark[] {
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list)) refuse("InvalidRequest", where + ": marks must be an array");
  const marks: Mark[] = [];
  for (const m of list as any[]) {
    if (!m || typeof m !== "object" || !MARK_TYPES.has(m.type)) refuse("InvalidRequest", where + ": unknown mark " + JSON.stringify(m?.type));
    if (m.type === "link") {
      if (typeof m.href !== "string" || !m.href) refuse("InvalidRequest", where + ": link needs href");
      marks.push(schema.marks.link.create({ href: m.href, title: typeof m.title === "string" ? m.title : null }));
    } else marks.push(schema.marks[m.type].create());
  }
  let set: readonly Mark[] = [];
  for (const m of marks) set = m.addToSet(set);
  return set as Mark[];
}

/** Inline nodes for replacement text. `inherit` marks apply to plain strings. */
export function inlineNodes(text: unknown, inherit: readonly Mark[], code: boolean, where: string): Node[] {
  const spans: { text: string; marks: readonly Mark[] }[] = [];
  if (typeof text === "string") spans.push({ text, marks: inherit });
  else if (Array.isArray(text)) {
    for (const s of text as any[]) {
      if (!s || typeof s !== "object" || typeof s.text !== "string") refuse("InvalidRequest", where + ": spans need text");
      spans.push({ text: s.text, marks: marksFrom(s.marks, where) });
    }
  } else refuse("InvalidRequest", where + ": text must be a string or spans");
  const out: Node[] = [];
  for (const s of spans) {
    if (s.text.includes(OBJECT)) refuse("InvalidEdit", where + ": U+FFFC cannot be inserted as text", { reason: "schema" });
    if (code) {
      if (s.text) out.push(schema.text(s.text));
      continue;
    }
    const parts = s.text.split("\n");
    parts.forEach((p, i) => {
      if (i > 0) out.push(schema.nodes.hard_break.create());
      if (p) out.push(schema.text(p, s.marks));
    });
  }
  return out;
}

export function textLength(text: unknown): number {
  if (typeof text === "string") return text.length;
  if (Array.isArray(text)) return (text as any[]).reduce((n, s) => n + (typeof s?.text === "string" ? s.text.length : 0), 0);
  return 0;
}

/** Marks a plain string takes at [from,to): the first character's, else the one before, else after. */
export function inheritedMarks(nd: Node, from: number, to: number): readonly Mark[] {
  const at = (k: number): readonly Mark[] | null => {
    if (k < 0 || k >= nd.content.size) return null;
    const child = nd.childAfter(k).node;
    return child && child.isText ? child.marks : null;
  };
  if (to > from) return at(from) ?? [];
  return at(from - 1) ?? at(from) ?? [];
}

/** Spans (with marks) of [from,to) for inverse edits. Leaves are not representable. */
export function spansOf(nd: Node, from: number, to: number): Span[] {
  const out: Span[] = [];
  const slice = nd.content.cut(from, to);
  slice.forEach((child) => {
    let text: string;
    if (child.isText) text = child.text!;
    else if (child.type.name === "hard_break") text = "\n";
    else text = OBJECT;
    const marks = child.isText ? marksJSON(child.marks) : [];
    const last = out[out.length - 1];
    if (last && JSON.stringify(last.marks ?? []) === JSON.stringify(marks)) last.text += text;
    else out.push(marks.length ? { text, marks } : { text });
  });
  return out;
}

export function hasLeaf(nd: Node, from: number, to: number): boolean {
  let found = false;
  nd.forEach((child, offset) => {
    const end = offset + child.nodeSize;
    if (!child.isText && child.type.name !== "hard_break" && end > from && offset < to) found = true;
  });
  return found;
}

const AFTER_BREAKERS = /^(?:\p{M}|\p{Emoji_Modifier}|[\u200D\uFE00-\uFE0F\u{E0100}-\u{E01EF}])/u;
/** Whether UTF-16 offset k is a grapheme boundary for the clusters people and agents type. */
export function isBoundary(text: string, k: number): boolean {
  if (k <= 0 || k >= text.length) return true;
  const prev = text.charCodeAt(k - 1), next = text.charCodeAt(k);
  if (prev >= 0xd800 && prev <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) return false;
  if (AFTER_BREAKERS.test(text.slice(k, k + 2))) return false;
  if (prev === 0x200d) return false;
  return true;
}

export function fragmentText(f: Fragment): string {
  let s = "";
  f.forEach((c) => { s += c.isText ? c.text : c.type.name === "hard_break" ? "\n" : OBJECT; });
  return s;
}
