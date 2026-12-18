/** A positional XML tree over one part's text. Untouched elements serialize as their original slice. */
export type XText = { type: "text"; value: string; raw: string | null; parent?: XEl };
export type XRaw = { type: "raw"; raw: string; parent?: XEl };
export type XEl = {
  type: "element"; name: string; attrs: Record<string, string>; children: XNode[];
  parent: XEl | null; src: string; start: number; openEnd: number; end: number;
  dirty: boolean; attrsDirty: boolean; selfClose: boolean;
};
export type XNode = XEl | XText | XRaw;

const ENT: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };
export function unescapeXml(s: string): string {
  if (!s.includes("&")) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-z]+);/g, (m, e: string) => {
    if (e[0] === "#") return String.fromCodePoint(e[1] === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return ENT[e] ?? m;
  });
}
export const escText = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
export const escAttr = (s: string) => escText(s).replace(/"/g, "&quot;");

const NAME = /[^\s/>=]+/y;
const ATTR = /\s*([^\s/>=]+)\s*=\s*("([^"]*)"|'([^']*)')/y;

/** Parse a whole part. Returns a synthetic root whose children are the top-level nodes. */
export function parseXml(src: string): XEl {
  const root: XEl = { type: "element", name: "#root", attrs: {}, children: [], parent: null, src, start: 0, openEnd: 0, end: src.length, dirty: false, attrsDirty: false, selfClose: false };
  let cur = root;
  let i = 0;
  const n = src.length;
  while (i < n) {
    const lt = src.indexOf("<", i);
    if (lt < 0) { pushText(cur, src.slice(i)); break; }
    if (lt > i) pushText(cur, src.slice(i, lt));
    if (src.startsWith("<!--", lt)) { const e = src.indexOf("-->", lt); i = e < 0 ? n : e + 3; cur.children.push({ type: "raw", raw: src.slice(lt, i), parent: cur }); continue; }
    if (src.startsWith("<?", lt)) { const e = src.indexOf("?>", lt); i = e < 0 ? n : e + 2; cur.children.push({ type: "raw", raw: src.slice(lt, i), parent: cur }); continue; }
    if (src.startsWith("<![CDATA[", lt)) { const e = src.indexOf("]]>", lt); i = e < 0 ? n : e + 3; const raw = src.slice(lt, i); cur.children.push({ type: "text", value: raw.slice(9, -3), raw, parent: cur }); continue; }
    if (src.startsWith("<!", lt)) { const e = src.indexOf(">", lt); i = e < 0 ? n : e + 1; cur.children.push({ type: "raw", raw: src.slice(lt, i), parent: cur }); continue; }
    if (src[lt + 1] === "/") {
      const e = src.indexOf(">", lt);
      if (e < 0) throw new Error("unterminated end tag");
      const name = src.slice(lt + 2, e).trim();
      if (name !== cur.name) throw new Error("mismatched </" + name + "> for <" + cur.name + ">");
      cur.end = e + 1;
      cur = cur.parent!;
      i = e + 1;
      continue;
    }
    NAME.lastIndex = lt + 1;
    const nm = NAME.exec(src);
    if (!nm) throw new Error("bad tag at " + lt);
    let p = NAME.lastIndex;
    const attrs: Record<string, string> = {};
    for (;;) {
      ATTR.lastIndex = p;
      const a = ATTR.exec(src);
      if (!a) break;
      attrs[a[1]] = unescapeXml(a[3] ?? a[4]);
      p = ATTR.lastIndex;
    }
    while (p < n && /\s/.test(src[p])) p++;
    const selfClose = src[p] === "/";
    if (selfClose) p++;
    if (src[p] !== ">") throw new Error("bad tag <" + nm[0] + " at " + lt);
    const el: XEl = { type: "element", name: nm[0], attrs, children: [], parent: cur, src, start: lt, openEnd: p + 1, end: p + 1, dirty: false, attrsDirty: false, selfClose };
    cur.children.push(el);
    if (!selfClose) cur = el;
    i = p + 1;
  }
  if (cur !== root) throw new Error("unclosed <" + cur.name + ">");
  return root;
}
function pushText(parent: XEl, raw: string) {
  parent.children.push({ type: "text", value: unescapeXml(raw), raw, parent });
}

export const isX = (n: XNode | undefined | null): n is XEl => !!n && n.type === "element";
export const xkids = (el: XEl): XEl[] => el.children.filter(isX);

export function serialize(el: XEl): string {
  if (!el.dirty) return el.src.slice(el.start, el.end);
  let open: string;
  if (!el.attrsDirty && !el.selfClose) open = el.src.slice(el.start, el.openEnd);
  else open = "<" + el.name + Object.entries(el.attrs).map(([k, v]) => " " + k + '="' + escAttr(v) + '"').join("");
  if (!el.children.length) return (el.attrsDirty || el.selfClose ? open : open.slice(0, -1)) + "/>";
  if (el.attrsDirty || el.selfClose) open += ">";
  let s = open;
  for (const c of el.children) s += c.type === "element" ? serialize(c) : c.type === "text" ? (c.raw ?? escText(c.value)) : c.raw;
  return s + "</" + el.name + ">";
}

export function markDirty(el: XEl | null) {
  for (let e = el; e && !e.dirty; e = e.parent) e.dirty = true;
}
/** A new element (never from source). */
export function make(name: string, attrs: Record<string, string> = {}, children: XNode[] = []): XEl {
  const el: XEl = { type: "element", name, attrs, children: [], parent: null, src: "", start: 0, openEnd: 0, end: 0, dirty: true, attrsDirty: true, selfClose: false };
  for (const c of children) { c.parent = el; el.children.push(c); }
  return el;
}
export const textNode = (value: string): XText => ({ type: "text", value, raw: null });

export function cloneTree(el: XEl, parent: XEl | null = null): XEl {
  const c: XEl = { ...el, attrs: { ...el.attrs }, children: [], parent };
  for (const k of el.children) c.children.push(k.type === "element" ? cloneTree(k, c) : { ...k, parent: c });
  return c;
}
export function rename(el: XEl, name: string) {
  el.name = name;
  el.attrsDirty = true;
  markDirty(el);
}
export function setAttr(el: XEl, k: string, v: string | null) {
  if (v === null) delete el.attrs[k]; else el.attrs[k] = v;
  el.attrsDirty = true;
  markDirty(el);
}
export function remove(nd: XNode) {
  const p = nd.parent as XEl;
  const i = p.children.indexOf(nd);
  if (i >= 0) p.children.splice(i, 1);
  markDirty(p);
}
export function insertAt(parent: XEl, index: number, nodes: XNode[]) {
  for (const n of nodes) n.parent = parent;
  parent.children.splice(index, 0, ...nodes);
  markDirty(parent);
}
export function insertBefore(ref: XNode, nodes: XNode[]) {
  const p = ref.parent as XEl;
  insertAt(p, p.children.indexOf(ref), nodes);
}
export function insertAfter(ref: XNode, nodes: XNode[]) {
  const p = ref.parent as XEl;
  insertAt(p, p.children.indexOf(ref) + 1, nodes);
}
/** Replace an element by its children. */
export function unwrap(el: XEl) {
  const p = el.parent!;
  const i = p.children.indexOf(el);
  for (const c of el.children) c.parent = p;
  p.children.splice(i, 1, ...el.children);
  markDirty(p);
}
export function setText(t: XText, value: string) {
  t.value = value;
  t.raw = null;
  markDirty(t.parent ?? null);
}
export function findAll(el: XEl, name: string, out: XEl[] = []): XEl[] {
  for (const c of el.children) if (c.type === "element") { if (c.name === name) out.push(c); findAll(c, name, out); }
  return out;
}
