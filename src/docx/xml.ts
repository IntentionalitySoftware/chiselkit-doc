/** Minimal helpers over docxkeun's XML element objects (plain data: name, attrs, children). */
export type El = { type: "element"; name: string; attrs: Record<string, string>; children: any[] };

export const isEl = (n: any): n is El => !!n && n.type === "element";
export const kids = (el: El | undefined): El[] => (el ? el.children.filter(isEl) : []);
export const child = (el: El | undefined, name: string): El | undefined => kids(el).find((c) => c.name === name);
export const attr = (el: El | undefined, name: string): string | undefined => (el ? el.attrs[name] : undefined);
export function descendants(el: El, name: string, out: El[] = []): El[] {
  for (const c of kids(el)) {
    if (c.name === name) out.push(c);
    descendants(c, name, out);
  }
  return out;
}
export function textOf(el: El): string {
  let s = "";
  for (const c of el.children) {
    if (c && c.type === "text") s += c.value;
    else if (isEl(c)) s += c.name === "w:t" || c.name === "w:delText" || c.name === "w:instrText" ? textOf(c) : textOf(c);
  }
  return s;
}
export function runTextOf(el: El): string {
  let s = "";
  for (const t of descendants(el, "w:t")) s += textOf(t);
  return s;
}
