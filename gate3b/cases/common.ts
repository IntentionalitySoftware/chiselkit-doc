// Shared P3b case helpers: opening fixtures, proposing clauses, and the checks every export must pass.
import { readFileSync } from "node:fs";
import { ACT, check, eq, fail, ok, refused, resolveWithDocxkeun, sameEntriesExcept, time } from "../../gate/lib.ts";
import { annotationIds, relIds, revisionXml } from "../../gate2/lib2.ts";
import { align, all, attr, bare, child, digest, doc, els, isN, locate, markRev, outcome, parse, read, resolve, text, textOf, tidy, type Ins, type N, type P, type Strike } from "../lib3b.ts";

export const dir = new URL("../", import.meta.url);
export const X = JSON.parse(readFileSync(new URL("expected.json", dir), "utf8")).files as Record<string, any>;
export const F = JSON.parse(readFileSync(new URL("fixtures.json", dir), "utf8")).files as Record<string, any>;
export const manifest = JSON.parse(readFileSync(new URL("../gate2/corpus/manifest.json", dir), "utf8")).files as any[];
export const file = (id: string) => (id === "L1" ? "gate3/corpus/L1-licence-agreement.docx" : "gate2/corpus/" + manifest.find((m) => m.id === id).file);
export const corpus = (id: string) => new Uint8Array(readFileSync(new URL("../" + file(id), dir)));
/** Outputs for the validator: name, bytes and the bytes of the file they were made from. */
export const outputs = new Map<string, { bytes: Uint8Array; source: Uint8Array }>();

export const WHO: Record<string, any> = { ...ACT, system: { id: "system:host", kind: "system", name: "Host" }, person2: { id: "person:lee", kind: "person", name: "Lee Park" } };
export const ctx = (who: string, sec = 0) => ({ actor: { ...WHO[who] }, time: time(sec) });
export const AGENT = WHO.agent.name as string, AGENT2 = WHO.agent2.name as string;

export async function open(api: any, id: string, mode?: string, who = "importer", seed = "p3b-" + id): Promise<any> {
  return openBytes(api, corpus(id), seed, mode, who);
}
export async function openBytes(api: any, bytes: Uint8Array, seed: string, mode?: string, who = "importer"): Promise<any> {
  return ok<any>(await api.openDoc({ ctx: ctx(who), idSeed: seed, source: { kind: "docx", bytes }, ...(mode ? { mode } : {}) }), "openDoc " + seed);
}
export async function markdown(api: any, md: string, mode?: string): Promise<any> {
  return ok<any>(await api.openDoc({ ctx: ctx("importer"), idSeed: "p3b-md", source: { kind: "markdown", text: md }, ...(mode ? { mode } : {}) }), "openDoc markdown");
}
/** Block IDs by paragraph index of the document's current source XML (untouched documents only). */
export function ids(d: any, bytes: Uint8Array): string[] {
  const at: string[] = [];
  for (const [id, i] of align(ok<any>(d.view({}), "view"), doc(bytes))) at[i] = id;
  return at;
}
/** The one textblock a literal names now ("=..." is the whole trimmed text). */
export function block(d: any, lit: string): string {
  const v = ok<any>(d.view({}), "view");
  const hits = v.blocks.filter((b: any) => b.content && (lit[0] === "=" ? textIn(b).trim() === lit.slice(1) : textIn(b).includes(lit)));
  check(hits.length === 1, "literal " + JSON.stringify(lit) + " names " + hits.length + " blocks");
  return hits[0].id;
}
export const textIn = (b: any) => b.content.map((c: any) => ("text" in c ? c.text : c.type === "hard_break" ? "\n" : "\uFFFC")).join("");
export const texts = (d: any, at?: number): string[] => ok<any>(d.view(at === undefined ? {} : { at }), "view").blocks.filter((b: any) => b.content).map(textIn);
export const pending = (d: any) => ok<any>(d.proposals({ status: "pending" }), "proposals").proposals as any[];
export const head = (d: any) => ok<any>(d.head(), "head");
export const tracked = async (d: any, label = "tracked export") => ok<any>(await d.exportDocx({ mode: "tracked" }), label);

export const insertArg = (f: any, at: (lit: string) => string) => ({
  [f.insert.after ? "after" : "before"]: at(f.insert.after ?? f.insert.before),
  blocks: f.insert.blocks.map(([t, like]: [string, string | null]) => (like === null ? { text: t } : { text: t, like: at(like) })),
});

// ---- checks on an exported file ------------------------------------------------------------------
export function same(got: P[], want: P[], label: string) {
  eq(got.length, want.length, label + ": paragraph count (got " + JSON.stringify(got.slice(-4).map((p) => p.text.slice(0, 30))) + ")");
  for (let i = 0; i < want.length; i++) {
    if (got[i].text !== want[i].text) fail(label + ": paragraph " + i + " reads " + JSON.stringify(got[i].text.slice(0, 120)) + ", want " + JSON.stringify(want[i].text.slice(0, 120)));
    if (got[i].pending !== want[i].pending) fail(label + ": paragraph " + i + " (others' revisions accepted) reads " + JSON.stringify(got[i].pending.slice(0, 120)) + ", want " + JSON.stringify(want[i].pending.slice(0, 120)));
    if (tidy(got[i].props) !== tidy(want[i].props)) fail(label + ": paragraph " + i + " (" + JSON.stringify(want[i].text.slice(0, 40)) + ") has properties " + JSON.stringify(got[i].props.slice(0, 200)) + ", want " + JSON.stringify(want[i].props.slice(0, 200)));
  }
}
export type Clause = { ids: string[]; author: string; time: string; ins?: Ins; strike?: Strike };
/** Our revisions only, on whole paragraphs, in Word's form; everything else byte for byte. */
export function form(src: Uint8Array, out: Uint8Array, clauses: Clause[], label: string) {
  sameEntriesExcept(src, out, ["word/document.xml"], label);
  const sx = doc(src), ox = doc(out);
  const before = new Set(revisionXml(sx).keys());
  const mine = new Set<string>();
  for (const c of clauses) for (const id of c.ids) { check(!before.has(id), label + ": revision ID " + id + " is used in the source"); check(!mine.has(id), label + ": revision ID " + id + " is used twice"); mine.add(id); }
  for (const [id, x] of revisionXml(sx)) check(revisionXml(ox).get(id) === x, label + ": another reviewer's revision " + id + " changed");
  eq(annotationIds(ox), annotationIds(sx), label + ": comment and note anchors");
  const r = relIds(out);
  for (const id of r.refs) check(r.defined.includes(id), label + ": relationship " + id + " is not defined");
  const seen = new Set<string>();
  const ps = all(parse(ox), "w:p");
  for (const c of clauses) {
    const own = (n: N) => c.ids.includes(attr(n, "w:id") ?? "");
    const kind = c.ins ? "w:ins" : "w:del";
    const n = c.ins ? c.ins.blocks.length : c.strike!.to - c.strike!.from + 1;
    const bodies = ps.filter((p) => els(p).some((k) => k.name !== "w:pPr" && (own(k) || all(k, kind).some(own))) || (markRev(p) && own(markRev(p)!) && !textOf(p, "accept") && !textOf(p, "reject")));
    const marked = ps.filter((p) => markRev(p) && own(markRev(p)!));
    eq(marked.length, n, label + ": paragraph marks tracked");
    for (const p of marked) check(markRev(p)!.name === kind, label + ": mark is " + markRev(p)!.name);
    for (const p of bodies) {
      const loose = [...els(p)].filter((k) => k.name !== "w:pPr" && k.name !== kind && (k.name === "w:r" || (k.name === "w:hyperlink" && els(k).some((x) => x.name === "w:r"))) && /<w:(t|tab|br|cr)\b/.test(text(k)));
      check(!loose.length, label + ": text outside " + kind + " in a clause paragraph: " + (loose[0] ? text(loose[0]).slice(0, 120) : ""));
      check(!/<w:t[ >]/.test(text(p)) || kind === "w:ins", label + ": struck text is not w:delText");
    }
    if (c.ins) { eq(bodies.length, n, label + ": inserted paragraphs"); bodies.forEach((p, i) => eq(textOf(p, "accept"), c.ins!.blocks[i].text, label + ": inserted paragraph " + i)); }
    for (const x of [...all(parse(ox), "w:ins"), ...all(parse(ox), "w:del")].filter(own)) {
      seen.add(attr(x, "w:id")!);
      check(attr(x, "w:author") === c.author && attr(x, "w:date") === c.time, label + ": revision " + attr(x, "w:id") + " has author " + attr(x, "w:author") + ", date " + attr(x, "w:date"));
    }
  }
  eq([...mine].filter((id) => !seen.has(id)), [], label + ": reported revision IDs missing from the file");
  eq([...revisionXml(ox).keys()].filter((id) => !before.has(id) && !mine.has(id)), [], label + ": revisions the export did not report");
  // Rejecting everything we wrote gives the source back: all XML but what `bare` drops.
  const back = resolve(ox, "reject", mine);
  eq(back.dangling, [], label + ": rejected paragraph marks with nothing to join");
  if (bare(back.xml) !== bare(sx)) { const a = bare(back.xml), b = bare(sx); let i = 0; while (a[i] === b[i]) i++; fail(label + ": rejecting our revisions does not restore the source XML at " + i + "\n    want " + b.slice(Math.max(0, i - 80), i + 160) + "\n    got  " + a.slice(Math.max(0, i - 80), i + 160)); }
}
/** Accept/reject of exactly our revisions, by the gate's resolver and by docxkeun. */
export async function decided(out: Uint8Array, ids: string[], decision: "accept" | "reject", want: P[], label: string) {
  const r = resolve(doc(out), decision, new Set(ids));
  eq(r.dangling, [], label + " " + decision + ": paragraph marks removed with nothing to join");
  same(read(r.xml), want, label + " " + decision + " (gate resolver)");
  const k = await resolveWithDocxkeun(out, decision, { ids });
  same(read(doc(k)), want, label + " " + decision + " (docxkeun)");
  return k;
}
export const srcOf = (id: string) => read(doc(corpus(id)));
export const pinned = (ps: P[], want: any, label: string) => { eq(ps.length, want.paragraphs, label + ": count pinned in expected.json"); eq(digest(ps), want.sha256, label + ": digest pinned in expected.json"); };
export { ACT, all, attr, check, child, doc, eq, fail, isN, locate, ok, outcome, parse, read, refused, resolve, resolveWithDocxkeun, text, textOf, time, type Ins, type P, type Strike };
