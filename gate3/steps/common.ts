// Shared helpers for the P3 candidate steps: documents driven over RPC beside a Node twin, the
// stored SQLite files (p3 §6.1) and the workerd log.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { unzipSync } from "fflate";
import { Bridge, Failures, Result, Twin, Workerd, CLOCK, ctx, corpus, canon, short, KEYED, type Ctx } from "../lib3.ts";

export const L1 = () => corpus("L1-licence-agreement.docx");
export const L2 = () => corpus("L2-illustrated-report.docx");
export const HOSTC = { clock: CLOCK };
export const utf8 = (s: string) => new TextEncoder().encode(s);

/** The comparable part of an outcome: everything (a refusal's message and details included). */
export const comparable = (o: any) => o;

/** A Worker document beside a Node core fed the same calls (the differential reference). */
export class Doc {
  b: Bridge; d: string; twin: Twin | null; f: Failures; nextKey = 1; tenant: Partial<Ctx>;
  constructor(f: Failures, b: Bridge, d: string, twin: Twin | null, tenant: Partial<Ctx> = {}) { this.f = f; this.b = b; this.d = d; this.twin = twin; this.tenant = tenant; }
  ctx(who = "person", role = "editor", over: Partial<Ctx> = {}) { return ctx(this.d, who, role, { ...this.tenant, ...over }); }
  static async open(f: Failures, b: Bridge, d: string, src: { docx: Uint8Array } | { markdown: string } | { blank: true }, who = "person"): Promise<Doc> {
    const source = "docx" in src ? { kind: "docx", bytes: src.docx } : "markdown" in src ? { kind: "markdown", text: src.markdown } : { kind: "blank" };
    const twin = await Twin.open(source, who, d);
    const r = "blank" in src ? await b.call("create", ctx(d, who), {}) : await b.call("open", ctx(d, who), "docx" in src ? { format: "docx", bytes: src.docx } : { format: "markdown", bytes: utf8(src.markdown) });
    const h = twin.core.head().value;
    f.check(r.ok && r.value.tx === 0 && r.value.digest === h.digest, "open " + d.slice(0, 12) + " matches the core", r.describe());
    return new Doc(f, b, d, twin);
  }
  key() { return this.nextKey++; }
  /** A write over RPC, and the same write on the twin; the outcomes must be equal. */
  async w(method: string, input: Record<string, unknown>, who = "person", label = method, role = "editor"): Promise<Result> {
    const inp = KEYED.includes(method) && !("requestId" in input) ? { requestId: this.key(), ...input } : input;
    const r = await this.b.call(method, this.ctx(who, role), inp);
    if (this.twin) {
      const want = this.twin.write(method, inp, who);
      if (!r.ok && r.code === "EngineUnavailable") this.f.push(label + ": EngineUnavailable " + r.describe());
      else this.f.eq(r.outcome, want, label + " equals the core");
    }
    return r;
  }
  /** A read over RPC compared with the twin. */
  async r(method: string, input: Record<string, unknown>, label = method, who = "person", role = "editor"): Promise<Result> {
    const r = await this.b.call(method, this.ctx(who, role), input);
    if (this.twin) this.f.eq(r.outcome, await this.twin.read(method, input), label + " equals the core");
    return r;
  }
  async head() { return (await this.b.call("head", this.ctx(), {})).value; }
}

/** The driver of gate3/workload.ts over a Doc (every write and read compared with the twin). */
export function driver(doc: Doc, times?: number[]) {
  return {
    view: async () => (await doc.r("view", {}, "workload view")).outcome,
    read: async (input: Record<string, unknown>) => (await doc.r("read", input, "workload read")).outcome,
    write: async (m: string, input: Record<string, unknown>, who: string) => {
      const r = await doc.w(m, input, who, "workload " + m);
      times?.push(r.ms);
      return r.outcome;
    },
  };
}

/** The core's reads at `tx` on both sides, for history checks. */
export async function historyReads(doc: Doc, tx: number, label: string) {
  const at = { at: tx };
  const v = await doc.r("view", at, label + " view@" + tx);
  await doc.r("describe", { ...at, budget: 6000 }, label + " describe@" + tx);
  await doc.r("proposals", at, label + " proposals@" + tx);
  await doc.r("capabilities", at, label + " capabilities@" + tx);
  await doc.r("verifyIntegrity", at, label + " verifyIntegrity@" + tx);
  await doc.r("find", { ...at, text: "the", limit: 5 }, label + " find@" + tx);
  const blocks: any[] = v.value?.blocks ?? [];
  const tb = blocks.filter((b) => Array.isArray(b.content)).map((b) => b.id);
  for (const id of [tb[3], tb[Math.floor(tb.length / 2)], tb[tb.length - 1]].filter(Boolean)) {
    await doc.r("read", { ...at, block: id }, label + " read@" + tx);
    await doc.r("lastEdited", { ...at, block: id }, label + " lastEdited@" + tx);
  }
  if (tb.length) await doc.r("read", { ...at, from: tb[0], count: 30 }, label + " read range@" + tx);
  await doc.r("export", { ...at, format: "markdown", allowLossy: true }, label + " markdown@" + tx);
}
export async function exportsEqual(doc: Doc, tx: number | undefined, label: string) {
  const at = tx === undefined ? {} : { at: tx };
  await doc.r("export", { ...at, format: "docx", mode: "tracked" }, label + " tracked export");
  await doc.r("export", { ...at, format: "docx", mode: "clean" }, label + " clean export");
}

// ---------------------------------------------------------------- stored files (p3 §6.1)

export function sqliteFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (p: string) => {
    for (const n of readdirSync(p)) {
      const q = p + "/" + n;
      if (statSync(q).isDirectory()) walk(q);
      else if (n.endsWith(".sqlite")) out.push(q);
    }
  };
  try { walk(dir + "state"); } catch { /* none */ }
  return out.sort();
}
/** Every stored file (SQLite and its journals) under the state directory. */
export function storedFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (p: string) => { for (const n of readdirSync(p)) { const q = p + "/" + n; if (statSync(q).isDirectory()) walk(q); else out.push(q); } };
  try { walk(dir + "state"); } catch { /* none */ }
  return out.sort();
}
const tables = (db: DatabaseSync) => (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as any[]).map((r) => String(r.name));
/** Files holding any table besides the runtime's own (_cf_*, sqlite_*). */
export function filesWithTables(dir: string): string[] {
  return sqliteFiles(dir).filter((file) => {
    const db = new DatabaseSync(file, { readOnly: true });
    try { return tables(db).some((t) => !t.startsWith("_cf_") && !t.startsWith("sqlite_")); } catch { return true; } finally { db.close(); }
  });
}
/** Opens the SQLite file of `document` (found by its kv pin or tombstone row); workerd must be stopped. */
export function dbOf(dir: string, document: string, readOnly = false): DatabaseSync | null {
  for (const file of sqliteFiles(dir)) {
    const db = new DatabaseSync(file, { readOnly });
    try {
      if (tables(db).includes("kv")) {
        for (const key of ["pin", "tombstone"]) {
          const row = db.prepare("SELECT value FROM kv WHERE key = ?").get(key) as any;
          if (row && JSON.parse(row.value).document === document) return db;
        }
      }
    } catch { /* not ours */ }
    db.close();
  }
  return null;
}
export function kvGet(db: DatabaseSync, key: string): any {
  const row = db.prepare("SELECT value FROM kv WHERE key = ?").get(key) as any;
  return row ? JSON.parse(row.value) : undefined;
}
export function kvSet(db: DatabaseSync, key: string, value: unknown) { db.prepare("UPDATE kv SET value = ? WHERE key = ?").run(JSON.stringify(value), key); }
export function partsGet(db: DatabaseSync, kind: string, key: number): Uint8Array | null {
  const rows = db.prepare("SELECT data FROM parts WHERE kind = ? AND key = ? ORDER BY part").all(kind, key) as any[];
  if (!rows.length) return null;
  const bufs = rows.map((r) => new Uint8Array(r.data));
  const out = new Uint8Array(bufs.reduce((n, x) => n + x.length, 0));
  let o = 0;
  for (const x of bufs) { out.set(x, o); o += x.length; }
  return out;
}
export function partsCount(db: DatabaseSync, kind: string, key: number): number {
  return Number((db.prepare("SELECT COUNT(*) AS n FROM parts WHERE kind = ? AND key = ?").get(kind, key) as any).n);
}
/** Replaces a stored value's parts with `data`, keeping its part count and sizes. */
export function partsPut(db: DatabaseSync, kind: string, key: number, data: Uint8Array) {
  const rows = db.prepare("SELECT part, length(data) AS n FROM parts WHERE kind = ? AND key = ? ORDER BY part").all(kind, key) as any[];
  let o = 0;
  rows.forEach((r, i) => {
    const n = i === rows.length - 1 ? data.length - o : Math.min(Number(r.n), data.length - o);
    db.prepare("UPDATE parts SET data = ? WHERE kind = ? AND key = ? AND part = ?").run(data.subarray(o, o + Math.max(n, 0)), kind, key, r.part);
    o += Math.max(n, 0);
  });
}
export function snapshotRows(db: DatabaseSync): { tx: number; release: string; digest: string; bytes: number }[] {
  return (db.prepare("SELECT tx, release, digest, bytes FROM snapshots ORDER BY tx").all() as any[]).map((r) => ({ tx: Number(r.tx), release: String(r.release), digest: String(r.digest), bytes: Number(r.bytes) }));
}
export function maxPartBytes(db: DatabaseSync): number {
  return Number((db.prepare("SELECT COALESCE(MAX(length(data)), 0) AS n FROM parts").get() as any).n);
}
/** Byte search across files (for erased content and markers). */
export function filesContaining(files: string[], needle: Uint8Array): string[] {
  const hits: string[] = [];
  for (const f of files) {
    const buf = readFileSync(f);
    if (buf.indexOf(Buffer.from(needle)) >= 0) hits.push(f);
  }
  return hits;
}

// ---------------------------------------------------------------- the log

/** `P3 LOAD <document> <how>` lines after byte `from` (p3 §9). */
export function loads(w: Workerd, d: string, from = 0): string[] {
  return w.logText().slice(from).split("\n").filter((l) => l.includes("P3 LOAD " + d + " ")).map((l) => l.slice(l.indexOf("P3 LOAD " + d + " ") + ("P3 LOAD " + d + " ").length).trim());
}

// ---------------------------------------------------------------- DOCX text (an independent reader)

/** Paragraph texts of word/document.xml: w:t runs joined, w:delText ignored. */
export function docxParagraphs(bytes: Uint8Array): string[] {
  const xml = new TextDecoder().decode(unzipSync(bytes)["word/document.xml"]);
  return xml.split(/<\/w:p>/).map((p) => [...p.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].map((m) => m[1]).join("").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'"));
}

export const strip = (v: unknown) => short(canon(v), 200);
export async function waitFor(cond: () => Promise<boolean> | boolean, timeoutMs = 20_000): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) { if (await cond()) return true; await new Promise((r) => setTimeout(r, 50)); }
  return false;
}
