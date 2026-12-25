// Gate harness helpers. Independent of the candidate: ZIP and WordprocessingML are read here with
// fflate and plain string scanning, never through src/.
import { readFileSync } from "node:fs";
import { inflateSync } from "fflate";
import { sha256 } from "@noble/hashes/sha2.js";

export const here = new URL(".", import.meta.url);
export const corpus = (name: string): Uint8Array => new Uint8Array(readFileSync(new URL("corpus/" + name, here)));
export const expected = JSON.parse(readFileSync(new URL("expected.json", here), "utf8"));

export class GateFailure extends Error {}
export function fail(msg: string): never { throw new GateFailure(msg); }
export function check(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }
export function eq(actual: unknown, want: unknown, msg: string) {
  const a = canon(actual), w = canon(want);
  if (a !== w) fail(msg + "\n    want " + w.slice(0, 600) + "\n    got  " + a.slice(0, 600));
}

export function canon(v: unknown): string {
  if (v === undefined) return "undefined";
  if (v instanceof Uint8Array) return JSON.stringify({ bytes: hex(sha256(v)) });
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return "[" + v.map(canon).join(",") + "]";
  const o = v as Record<string, unknown>;
  return "{" + Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => JSON.stringify(k) + ":" + canon(o[k])).join(",") + "}";
}
export const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
export const sha = (b: Uint8Array | string) => hex(sha256(typeof b === "string" ? new TextEncoder().encode(b) : b));

// ---- outcomes -------------------------------------------------------------------------------
export function ok<T>(o: any, label: string): T {
  if (!o || typeof o !== "object" || !("ok" in o)) fail(label + ": not an Outcome: " + canon(o).slice(0, 200));
  if (!o.ok) fail(label + ": refused " + o.code + ": " + o.message + " " + canon(o.details ?? null).slice(0, 300));
  return o.value as T;
}
export function refused(o: any, code: string, label: string): any {
  if (!o || typeof o !== "object" || !("ok" in o)) fail(label + ": not an Outcome");
  if (o.ok) fail(label + ": expected " + code + " but it succeeded");
  if (o.code !== code) fail(label + ": expected " + code + " but got " + o.code + ": " + o.message);
  check(typeof o.message === "string" && o.message.length > 0, label + ": refusal without message");
  return o.details ?? {};
}

// ---- actors and the injected clock ----------------------------------------------------------
export const ACT = expected.actors as Record<string, { id: string; kind: string; name?: string }>;
export function time(sec: number): string {
  const base = 12 * 3600;
  const t = base + sec;
  const d = 15 + Math.floor(t / 86400), r = t % 86400;
  const p = (n: number) => String(n).padStart(2, "0");
  return "2026-12-" + p(d) + "T" + p(Math.floor(r / 3600)) + ":" + p(Math.floor((r % 3600) / 60)) + ":" + p(r % 60) + "Z";
}
export const ctx = (who: string, sec = 0) => ({ actor: ACT[who], time: time(sec) });

export async function openCorpus(api: any, name: string, seed = "gate-" + name): Promise<any> {
  const file = name + (name.startsWith("M") ? ".md" : ".docx");
  const bytes = corpus(file);
  const source = name.startsWith("M") ? { kind: "markdown", text: new TextDecoder().decode(bytes) } : { kind: "docx", bytes };
  return ok(await api.openDoc({ ctx: ctx("importer"), idSeed: seed, source, mode: "edit" }), "openDoc " + name);
}
export async function openMarkdown(api: any, text: string, seed = "gate-md"): Promise<any> {
  return ok(await api.openDoc({ ctx: ctx("importer"), idSeed: seed, source: { kind: "markdown", text } }), "openDoc markdown");
}
export const blockText = (doc: any, id: string, at?: number) => ok<any>(doc.read(at === undefined ? { block: id } : { block: id, at }), "read " + id).blocks[0].text as string;
export function findOne(doc: any, text: string, under?: string): any {
  const r = ok<any>(doc.find(under === undefined ? { text } : { text, under }), "find " + text);
  check(r.total === 1, "find " + JSON.stringify(text) + " expected one match, got " + r.total);
  return r.matches[0];
}
export function textblocks(view: any): { id: string; type: string; text: string }[] {
  return view.blocks.filter((b: any) => Array.isArray(b.content)).map((b: any) => ({ id: b.id, type: b.type, text: inlineText(b.content) }));
}
export function inlineText(content: any[]): string {
  return content.map((i) => ("text" in i ? i.text : i.type === "hard_break" ? "\n" : "\uFFFC")).join("");
}

// ---- ZIP (independent reader) ---------------------------------------------------------------
export type ZipEntry = { name: string; local: Uint8Array; central: Uint8Array; data: Uint8Array };
const u16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
export function zipEntries(bytes: Uint8Array): ZipEntry[] {
  let e = bytes.length - 22;
  while (e >= 0 && u32(bytes, e) !== 0x06054b50) e--;
  check(e >= 0, "zip: no end of central directory");
  const count = u16(bytes, e + 10);
  let p = u32(bytes, e + 16);
  const out: ZipEntry[] = [];
  for (let i = 0; i < count; i++) {
    check(u32(bytes, p) === 0x02014b50, "zip: bad central header");
    const method = u16(bytes, p + 10), csize = u32(bytes, p + 20), nl = u16(bytes, p + 28), xl = u16(bytes, p + 30), cl = u16(bytes, p + 32);
    const off = u32(bytes, p + 42), flags = u16(bytes, p + 8);
    const name = new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nl));
    const central = bytes.slice(p, p + 46 + nl + xl + cl);
    central.fill(0, 42, 46);
    const lnl = u16(bytes, off + 26), lxl = u16(bytes, off + 28);
    const start = off + 30 + lnl + lxl;
    let end = start + csize;
    if (flags & 8) end += u32(bytes, end) === 0x08074b50 ? 16 : 12;
    const comp = bytes.subarray(start, start + csize);
    out.push({ name, central, local: bytes.slice(off, end), data: method === 0 ? comp.slice() : inflateSync(comp) });
    p += 46 + nl + xl + cl;
  }
  return out;
}
export const part = (bytes: Uint8Array, name: string) => {
  const e = zipEntries(bytes).find((x) => x.name === name);
  check(e, "zip: no part " + name);
  return new TextDecoder().decode(e.data);
};

// ---- WordprocessingML projection (independent) ----------------------------------------------
export type Rev = { kind: "insert" | "delete"; id: string; author: string; date: string; text: string };
export type Para = { xml: string; start: number; end: number; accept: string; reject: string; revisions: Rev[] };
const unesc = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
const attrOf = (tag: string, name: string) => { const m = new RegExp("\\s" + name + '="([^"]*)"').exec(tag); return m ? unesc(m[1]) : ""; };
/** Outermost w:p elements (body and table cells) in order. */
export function paragraphs(xml: string): Para[] {
  const re = /<w:p(?=[\s>\/])[^>]*?(\/?)>|<\/w:p>/g;
  const out: Para[] = [];
  let depth = 0, start = -1, m: RegExpExecArray | null;
  while ((m = re.exec(xml))) {
    if (m[0] === "</w:p>") { depth--; if (depth === 0) out.push(project(xml, start, re.lastIndex)); continue; }
    if (m[1] === "/") { if (depth === 0) out.push(project(xml, m.index, re.lastIndex)); continue; }
    if (depth === 0) start = m.index;
    depth++;
  }
  return out;
}
function project(xml: string, start: number, end: number): Para {
  const s = xml.slice(start, end);
  const re = /<(\/?)(w:ins|w:del|w:t|w:delText|w:tab|w:br|w:cr|w:txbxContent)(?=[\s>\/])([^>]*?)(\/?)>/g;
  let accept = "", reject = "", ins = 0, del = 0, box = 0, m: RegExpExecArray | null;
  const revs: Rev[] = [];
  let cur: Rev | null = null;
  while ((m = re.exec(s))) {
    const [tag, close, name, , selfClose] = m;
    if (name === "w:txbxContent") { box += close ? -1 : selfClose ? 0 : 1; continue; }
    if (box) continue;
    if (name === "w:ins" || name === "w:del") {
      if (close) { if (name === "w:ins") ins--; else del--; cur = null; continue; }
      if (selfClose) continue;
      if (name === "w:ins") ins++; else del++;
      cur = { kind: name === "w:ins" ? "insert" : "delete", id: attrOf(tag, "w:id"), author: attrOf(tag, "w:author"), date: attrOf(tag, "w:date"), text: "" };
      revs.push(cur);
      continue;
    }
    if (close || selfClose) {
      if (selfClose) {
        const ch = name === "w:tab" ? "\t" : name === "w:br" || name === "w:cr" ? "\n" : "";
        if (!ch) continue;
        if (!del) accept += ch;
        if (!ins) reject += ch;
        if (cur) cur.text += ch;
      }
      continue;
    }
    const endTag = "</" + name + ">";
    const stop = s.indexOf(endTag, re.lastIndex);
    const text = unesc(s.slice(re.lastIndex, stop));
    re.lastIndex = stop + endTag.length;
    if (name === "w:t" && !del) accept += text;
    if (name === "w:delText" || (name === "w:t" && !ins)) reject += text;
    if (name === "w:t" && !del && !ins) { /* plain */ }
    if (cur) cur.text += text;
  }
  return { xml: s, start, end, accept, reject, revisions: revs };
}
export const docXml = (bytes: Uint8Array) => part(bytes, "word/document.xml");
export const paraTexts = (bytes: Uint8Array, view: "accept" | "reject" = "accept") => paragraphs(docXml(bytes)).map((p) => p[view]);
export const allRevisions = (bytes: Uint8Array) => paragraphs(docXml(bytes)).flatMap((p) => p.revisions);
/** The document XML with every outermost paragraph replaced by a numbered placeholder. */
export function skeleton(xml: string): { frame: string; paras: string[] } {
  const ps = paragraphs(xml);
  let frame = "", last = 0;
  ps.forEach((p, i) => { frame += xml.slice(last, p.start) + "\u0000" + i + "\u0000"; last = p.end; });
  return { frame: frame + xml.slice(last), paras: ps.map((p) => p.xml) };
}
/** Every ZIP entry except the named ones is byte-identical (local record and directory record). */
export function sameEntriesExcept(a: Uint8Array, b: Uint8Array, changed: string[], label: string) {
  const ea = zipEntries(a), eb = zipEntries(b);
  eq(eb.map((e) => e.name), ea.map((e) => e.name), label + ": entry names and order");
  for (let i = 0; i < ea.length; i++) {
    if (changed.includes(ea[i].name)) continue;
    check(sha(ea[i].local) === sha(eb[i].local), label + ": local record changed for " + ea[i].name);
    check(sha(ea[i].central) === sha(eb[i].central), label + ": directory record changed for " + ea[i].name);
  }
}

// ---- docxkeun as a resolver (the Phase 0 reviewer path) -------------------------------------
export async function resolveWithDocxkeun(bytes: Uint8Array, decision: "accept" | "reject", filter?: { ids?: string[]; author?: string }): Promise<Uint8Array> {
  const { openDocx } = await import("docxkeun");
  const { DocxEditor } = await import("docxkeun/editor");
  const doc = await openDocx(bytes.slice());
  const ed = new DocxEditor(doc);
  if (decision === "accept") ed.acceptRevisions(filter); else ed.rejectRevisions(filter);
  return doc.save({ modified: new Date(Date.UTC(2026, 11, 15, 12)) });
}

// ---- seeded randomness for blocking checks --------------------------------------------------
export function rng(seed: number) {
  let s = seed >>> 0 || 1;
  const next = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
  return { next, int: (n: number) => Math.floor(next() * n), pick: <T>(xs: T[]) => xs[Math.floor(next() * xs.length)] };
}

export type Case = { id: string; section: string; title: string; run: (api: any) => Promise<void> };
