// DocumentObject (docs/contracts/p3.md §4–§9): one SQLite Durable Object per document around the core.
import { DurableObject } from "cloudflare:workers";
import { openDoc, replayDoc, restoreDoc, RELEASE, type DocCore } from "../../src/index.ts";
import { REVIEW_MESSAGES } from "../../src/engine.ts";
import { RELEASE_BEFORE_MODES } from "../../src/limits.ts";
import { parseHandle } from "../../src/reads.ts";
import { LIMITS } from "./contract.ts";
import { ok, fail, unavailable, fault, hang, loaded, coreCtx, isGuest, sameTenant, canonical, jsonBytes, timeOf, type Ctx, type Out } from "./host.ts";
import { createTables, hasTables, kvGet, kvPut, putBytes, putJson, getBytes, getJson, getRange, bytesOf, hasData, type Sql } from "./store.ts";

const KNOWN_RELEASES = new Set([RELEASE_BEFORE_MODES, RELEASE]);
const READS = new Set(["describe", "find", "read", "view", "proposals", "capabilities", "lastEdited", "traceInstance", "verifyIntegrity", "export"]);
const KEYED = new Set(["apply", "propose", "accept", "reject", "undo", "revertTo"]);
const enc = new TextEncoder();
const dec = new TextDecoder();

const deleted = () => fail("Deleted", "the document was destroyed");
const notFound = () => fail("DocumentNotFound", "no such document");
const tenantMismatch = () => fail("TenantMismatch", "the document belongs to another organization or canvas");
const exists = () => fail("DocumentExists", "the document already exists");
const reviewRequired = (reason: keyof typeof REVIEW_MESSAGES, op: string, c: Ctx) => fail("ReviewRequired", REVIEW_MESSAGES[reason], { mode: "review", reason, op, actor: c.actor.kind });
const defaultMode = (format: string) => (format === "docx" ? "review" : "edit");
const tooLarge = (code: string, limit: keyof typeof LIMITS) => fail(code, limit + " is " + LIMITS[limit], { limit, max: LIMITS[limit] });

type Pin = { organization: string; canvas: string; document: string };
type Identity = { release: string; tx: number; digest: string; contentDigest: string; reviewDigest: string; blocks: number };
type SourceRow = { kind: "blank" | "markdown" | "docx"; sha256: string; length: number; fork?: true };
type Snap = { tx: number; release: string; digest: string; bytes: number };

/** The core's source for a stored upload (Markdown: UTF-8 after one leading BOM). */
export function sourceOf(kind: string, bytes: Uint8Array | null): any {
  if (kind === "blank") return { kind: "blank" };
  if (kind === "docx") return { kind: "docx", bytes: bytes ?? new Uint8Array() };
  const b = bytes ?? new Uint8Array();
  const body = b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf ? b.subarray(3) : b;
  return { kind: "markdown", text: new TextDecoder("utf-8", { fatal: true }).decode(body) };
}
async function sha256(bytes: Uint8Array): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>))].map((b) => b.toString(16).padStart(2, "0")).join("");
}
const coreFailed = (r: Out) => !r.ok && (r.code === "EngineError" || r.code === "ReplayMismatch");

export class DocumentObject extends DurableObject {
  #core: DocCore | null = null;
  #base = 0;
  #temp: { tx: number; core: DocCore } | null = null;
  #mismatch: string | null = null;
  #snap: Snap = { tx: 0, release: RELEASE, digest: "", bytes: 0 };
  #journalSince = 0;
  #chain: Promise<unknown> = Promise.resolve();

  get #sql(): Sql { return this.ctx.storage.sql as unknown as Sql; }
  #lock<T>(f: () => Promise<T>): Promise<T> {
    const run = this.#chain.then(f, f);
    this.#chain = run.catch(() => undefined);
    return run;
  }
  #drop() { this.#core = null; this.#temp = null; this.#mismatch = null; }
  #registry(document: string) { const ns = (this.env as any).DOCUMENTS; return ns.get(ns.idFromName("tombstone:" + document)); }

  // ---------------------------------------------------------------- RPC (internal)
  async call(method: string, c: Ctx, input: any): Promise<Out> {
    const env = this.env;
    if (fault(env, c.document, method, "overload")) throw Object.assign(new Error("P3 overloaded"), { overloaded: true, retryable: true });
    if (fault(env, c.document, method, "abort")) { this.ctx.abort("P3 abort"); throw new Error("P3 abort"); }
    if (method === "fork") {
      const ns = (env as any).DOCUMENTS;
      return ns.get(ns.idFromName(input.target.document)).forkTarget(c, input);
    }
    return this.#lock(() => this.#serve(method, c, input));
  }

  async #serve(method: string, c: Ctx, input: any): Promise<Out> {
    const sql = this.#sql;
    const tomb = kvGet(sql, "tombstone") as Pin | undefined;
    if (tomb) {
      if (!sameTenant(tomb, c)) return tenantMismatch();
      if (method === "destroy") { if (hasData(sql)) await this.#destroy(c, tomb); return ok({ destroyed: true }); }
      return deleted();
    }
    const pin = kvGet(sql, "pin") as Pin | undefined;
    if (!pin) {
      const reg: Pin | null = await this.#registry(c.document).tombstonePin();
      if (reg) {
        if (!sameTenant(reg, c)) return tenantMismatch();
        if (method === "destroy") { await this.#destroy(c, reg); return ok({ destroyed: true }); }
        return deleted();
      }
      if (method === "create" || method === "open") return this.#load(method, c, input);
      if (method === "destroy") { await this.#destroy(c, { organization: c.organization, canvas: c.canvas, document: c.document }); return ok({ destroyed: true }); }
      return notFound();
    }
    if (!sameTenant(pin, c)) return tenantMismatch();
    if (method === "create" || method === "open") return this.#reload(method, input);
    if (method === "destroy") { await this.#destroy(c, pin); return ok({ destroyed: true }); }
    if (method === "head") { const i = this.#identity(); return ok({ tx: i.tx, digest: i.digest, contentDigest: i.contentDigest, reviewDigest: i.reviewDigest, release: i.release }); }
    if (method === "changesSince") return this.#changesSince(input);
    if (method === "migrate") return this.#migrate(c);
    if (KEYED.has(method)) return this.#write(method, c, input);
    if (READS.has(method)) return this.#read(method, c, input);
    return fail("InvalidRequest", "unknown method");
  }

  #identity(): Identity { return kvGet(this.#sql, "identity"); }

  // ---------------------------------------------------------------- create / open
  async #load(method: string, c: Ctx, input: any): Promise<Out> {
    const env = this.env;
    let source: any, upload: Uint8Array | null = null, format = "blank";
    if (method === "open") {
      format = input.format;
      upload = input.bytes as Uint8Array;
      if (format === "markdown") {
        try { source = sourceOf("markdown", upload); } catch { return fail("ImportFailed", "the Markdown upload is not valid UTF-8"); }
      } else source = { kind: "docx", bytes: upload };
    } else source = { kind: "blank" };
    const mode = input.mode ?? defaultMode(format);
    if (format === "docx" && mode === "edit" && isGuest(c)) return reviewRequired("mode", "open", c);
    const r = (await openDoc({ ctx: coreCtx(env, c, 0), idSeed: c.document, source, mode })) as Out;
    if (!r.ok) { if (coreFailed(r)) throw new Error("core"); return r; }
    const core = r.value as DocCore;
    const blocks = (core.view() as any).value.blocks.length;
    if (blocks > LIMITS.maxBlocks) return tooLarge("ImportTooLarge", "maxBlocks");
    const h = (core.head() as any).value;
    const value = { tx: 0, digest: h.digest, engine: RELEASE };
    const sha = upload ? await sha256(upload) : "";
    const entry = (core.log({ from: 0 }) as any).value.entries[0];
    const detail = (core.log({ from: 0, detail: true }) as any).value.entries[0];
    const sql = this.#sql;
    this.ctx.storage.transactionSync(() => {
      createTables(sql);
      kvPut(sql, "pin", { organization: c.organization, canvas: c.canvas, document: c.document });
      kvPut(sql, "load", { method, format, mode, sha256: sha, value: JSON.stringify(value) });
      kvPut(sql, "source", { kind: source.kind, sha256: sha, length: upload?.length ?? 0 });
      if (upload) putBytes(sql, "upload", 0, upload);
      putJson(sql, "journal", 0, entry);
      putJson(sql, "detail", 0, detail);
      kvPut(sql, "identity", { release: RELEASE, tx: 0, digest: h.digest, contentDigest: h.contentDigest, reviewDigest: h.reviewDigest, blocks });
    });
    await this.ctx.storage.sync();
    this.#core = core; this.#base = 0; this.#temp = null; this.#mismatch = null;
    this.#snap = { tx: 0, release: RELEASE, digest: h.digest, bytes: 0 }; this.#journalSince = 0;
    loaded(env, c.document, method);
    return ok(JSON.parse(JSON.stringify(value)));
  }
  async #reload(method: string, input: any): Promise<Out> {
    const load = kvGet(this.#sql, "load");
    if (load?.method !== method) return exists();
    if (method === "open" && (load.format !== input.format || load.sha256 !== (await sha256(input.bytes)))) return exists();
    // A document loaded before modes existed is an edit document; its callers named none.
    if (method === "open" && (load.mode === undefined ? (input.mode ?? "edit") !== "edit" : (input.mode ?? defaultMode(input.format)) !== load.mode)) return exists();
    return ok(JSON.parse(load.value));
  }

  // ---------------------------------------------------------------- cold open
  #migrationTx(): number {
    const r = this.#sql.exec("SELECT COALESCE(MAX(tx), -1) AS m FROM migrations").one();
    return Number(r.m);
  }
  #source() { const s = kvGet(this.#sql, "source") as SourceRow; return { row: s, source: sourceOf(s.kind, getBytes(this.#sql, "upload", 0)) }; }
  #details(to: number): any[] { return getRange(this.#sql, "detail", 0, to).map((r) => JSON.parse(r.text)); }
  #journal(from: number, to: number): any[] { return getRange(this.#sql, "journal", from, to).map((r) => JSON.parse(r.text)); }
  #snapshots(): Snap[] {
    return this.#sql.exec("SELECT tx, release, digest, bytes FROM snapshots ORDER BY tx DESC").toArray().map((r: any) => ({ tx: Number(r.tx), release: String(r.release), digest: String(r.digest), bytes: Number(r.bytes) }));
  }
  /** A core holding tx `to`, restored from the newest usable snapshot at or before `limit`. */
  async #build(to: number, limit: number, expect: string | null): Promise<{ core: DocCore; base: number; how: string } | { mismatch: string }> {
    const { row, source } = this.#source();
    const M = this.#migrationTx();
    const details = this.#details(to);
    for (const s of this.#snapshots()) {
      // Another release's snapshots are ignored, except a fork's first one: it is the fork's source.
      if (s.tx > limit || s.tx > to || (s.release !== RELEASE && !(row.fork && s.tx === 0 && KNOWN_RELEASES.has(s.release)))) continue;
      let snap: any;
      try { snap = JSON.parse(dec.decode(getBytes(this.#sql, "snapshot", s.tx) ?? new Uint8Array())); } catch { continue; }
      const log = this.#journal(s.tx, to);
      if (log.some((e) => !KNOWN_RELEASES.has(e.release))) return { mismatch: "release" };
      const r = (await restoreDoc({ source, snapshot: snap, history: details.slice(0, s.tx + 1), log, verify: M < s.tx })) as Out;
      if (!r.ok) continue;
      const h = (r.value.head() as any).value;
      if (h.tx !== to || (expect !== null && h.digest !== expect)) continue;
      return { core: r.value, base: s.tx, how: "snapshot:" + s.tx };
    }
    if (!row.fork) {
      const log = this.#journal(0, to);
      if (log.some((e) => !KNOWN_RELEASES.has(e.release))) return { mismatch: "release" };
      const r = (await replayDoc({ source, log, verify: M < 0 })) as Out;
      if (r.ok) {
        const h = (r.value.head() as any).value;
        if (h.tx === to && (expect === null || h.digest === expect)) return { core: r.value, base: 0, how: "replay" };
      }
    }
    return { mismatch: "digest" };
  }
  /** Loads the in-memory core; afterwards #core is set or #mismatch holds the reason. */
  async #ensure(document: string) {
    if (this.#core || this.#mismatch) return;
    const id = this.#identity();
    if (!KNOWN_RELEASES.has(id.release)) { this.#mismatch = "release"; return; }
    const b = await this.#build(id.tx, id.tx, id.digest);
    if ("mismatch" in b) { this.#mismatch = b.mismatch; return; }
    this.#core = b.core; this.#base = b.base;
    const snaps = this.#snapshots().filter((s) => s.release === RELEASE);
    this.#snap = snaps[0] ?? { tx: 0, release: RELEASE, digest: "", bytes: 0 };
    this.#journalSince = bytesOf(this.#sql, "journal", this.#snap.tx);
    loaded(this.env, document, b.how);
  }
  /** A temporary core whose head is tx `tx`, for history the in-memory core lacks. */
  async #at(tx: number): Promise<DocCore> {
    if (this.#temp?.tx === tx) return this.#temp.core;
    const b = await this.#build(tx, tx, null);
    if ("mismatch" in b) throw new Error("history unavailable");
    this.#temp = { tx, core: b.core };
    return b.core;
  }

  // ---------------------------------------------------------------- reads
  async #read(method: string, c: Ctx, input: any): Promise<Out> {
    await this.#ensure(c.document);
    if (this.#mismatch) return fail("EngineMismatch", "this engine cannot replay the document's journal; migrate or roll forward", { reason: this.#mismatch });
    let core = this.#core!;
    const at = input.at;
    if (Number.isInteger(at) && at >= 0 && at < this.#base) core = await this.#at(at);
    let r: Out;
    switch (method) {
      case "traceInstance": r = core.trace(input) as Out; break;
      case "export": r = (input.format === "markdown" ? core.exportMarkdown({ at: input.at, allowLossy: input.allowLossy }) : await core.exportDocx({ at: input.at, mode: input.mode })) as Out; break;
      default: r = (core as any)[method](input) as Out;
    }
    if (coreFailed(r)) { this.#drop(); return unavailable(); }
    if (fault(this.env, c.document, method, "core")) { this.#drop(); return unavailable(); }
    if (r.ok && jsonBytes(r.value) > LIMITS.maxResultBytes) return tooLarge("ResultTooLarge", "maxResultBytes");
    return r;
  }

  #changesSince(input: any): Out {
    const id = this.#identity();
    const headTx = id.tx;
    if (!Number.isInteger(input.tx)) return fail("InvalidRequest", "tx must be an integer");
    if (input.tx > headTx || input.tx < 0) return fail("TxOutOfRange", "tx " + input.tx + " is past the head", { headTx });
    const maxBytes = input.maxBytes === undefined ? LIMITS.maxChangesBytes : input.maxBytes;
    if (!Number.isInteger(maxBytes) || maxBytes < 1 || maxBytes > 16 * LIMITS.maxChangesBytes) return fail("InvalidRequest", "maxBytes out of range");
    const unavailableFor = (reason: string) => fail("ChangesUnavailable", "reload instead (" + reason + ")", { headTx, reason });
    if (headTx - input.tx > LIMITS.maxChangesSinceTx) return unavailableFor("gap");
    if (input.tx === headTx) return ok({ tx: headTx, changes: [] });
    const details = getRange(this.#sql, "detail", input.tx + 1, headTx);
    if (details.some((d) => JSON.parse(d.text).release !== RELEASE)) return unavailableFor("release");
    const rows = getRange(this.#sql, "changes", input.tx + 1, headTx);
    if (rows.length !== headTx - input.tx) return unavailableFor("size");
    let bytes = 2;
    const changes: any[] = [];
    for (const r of rows) {
      const cs = JSON.parse(r.text);
      if (!cs || cs.truncated) return unavailableFor("size");
      bytes += enc.encode(r.text).length + 1;
      if (bytes > maxBytes) return unavailableFor("size");
      changes.push(cs);
    }
    return ok({ tx: headTx, changes });
  }

  // ---------------------------------------------------------------- writes
  async #write(method: string, c: Ctx, input: any): Promise<Out> {
    const env = this.env, sql = this.#sql;
    const { requestId, ...rest } = input;
    const key = canonical(rest);
    const receipt = getJson(sql, "receipt", requestId);
    if (receipt) {
      if (receipt.method !== method || receipt.input !== key) return fail("RequestMismatch", "requestId " + requestId + " was used for a different request");
      return ok(JSON.parse(receipt.value));
    }
    await this.#ensure(c.document);
    if (this.#mismatch) return fail("EngineMismatch", "this engine cannot replay the document's journal; migrate or roll forward", { reason: this.#mismatch });
    const id = this.#identity();
    const head = id.tx;
    const held = this.#core!.reviewRefusal(method, coreCtx(env, c, head + 1).actor, rest.tx, isGuest(c));
    if (held) return reviewRequired(held, method, c);
    const expired = () => fail("Conflict", "the history this needs is older than historyWindow (" + LIMITS.historyWindow + " transactions); read again", { headTx: head, reason: "expired", blocks: [] });
    if (method === "undo" && Number.isInteger(rest.tx) && head - rest.tx > LIMITS.historyWindow) return expired();
    if (Number.isInteger(rest.baseTx) && head - rest.baseTx > LIMITS.historyWindow) return expired();
    // The oldest tx this write's history reaches (p3 §6.3).
    let floor = head;
    const handle = (at: unknown) => { if (typeof at === "string") { const h = parseHandle(at); if (h && h.tx >= 0 && h.tx <= head && head - h.tx <= LIMITS.handleMaxAge) floor = Math.min(floor, h.tx); } };
    if (method === "apply" && Array.isArray(rest.edits)) for (const e of rest.edits) if (e && typeof e === "object") handle(e.at);
    if (method === "propose") handle(rest.at);
    if ((method === "apply" || method === "propose") && Number.isInteger(rest.baseTx) && rest.baseTx >= 0 && rest.baseTx <= head) floor = Math.min(floor, rest.baseTx);
    if (method === "undo" && Number.isInteger(rest.tx) && rest.tx >= 1 && rest.tx <= head) floor = Math.min(floor, rest.tx - 1);
    if (floor < this.#base) {
      const b = await this.#build(head, floor, id.digest);
      if ("mismatch" in b) return fail("EngineMismatch", "this engine cannot replay the document's journal; migrate or roll forward", { reason: b.mismatch });
      this.#core = b.core; this.#base = b.base;
    }
    const core = this.#core!;
    const args: any = { ...rest, ctx: coreCtx(env, c, head + 1) };
    if (method === "revertTo" && Number.isInteger(rest.tx) && rest.tx >= 0 && rest.tx < this.#base) args.state = ((await this.#at(rest.tx)).snapshot() as any).value;
    let r: Out;
    try { r = (core as any)[method](args) as Out; } catch { this.#drop(); return unavailable(); }
    if (!r.ok) { if (coreFailed(r)) { this.#drop(); return unavailable(); } return r; }
    try {
      const v = r.value;
      const committed = v.tx === head + 1;
      if (committed) {
        const counts = v.changes.counts;
        const blocks = id.blocks + counts.inserted - counts.removed;
        if (blocks > LIMITS.maxBlocks) { this.#drop(); return tooLarge("DocumentTooLarge", "maxBlocks"); }
        id.blocks = blocks;
      }
      if (fault(env, c.document, method, "core")) { this.#drop(); return unavailable(); }
      const valueJson = JSON.stringify(v);
      if (jsonBytes(v) > LIMITS.maxResultBytes) { this.#drop(); return tooLarge("ResultTooLarge", "maxResultBytes"); }
      await hang(env, c.document, method, "beforeCommit");
      let snapshot: { text: string; h: any } | null = null;
      let rowBytes = 0;
      if (committed) {
        const tx = v.tx;
        const entry = JSON.stringify((core.log({ from: tx }) as any).value.entries[0]);
        rowBytes = enc.encode(entry).length;
        const since = tx - this.#snap.tx;
        const due = method === "revertTo" || floor < this.#snap.tx || since >= LIMITS.snapshotEvery || this.#journalSince + rowBytes >= LIMITS.snapshotJournalBytes
          || (this.#snap.bytes > 0 && since * this.#snap.bytes >= LIMITS.snapshotReplayBytes);
        const h = (core.head() as any).value;
        if (due) snapshot = { text: JSON.stringify((core.snapshot() as any).value), h };
        const detail = (core.log({ from: tx, detail: true }) as any).value.entries[0];
        const snapBytes = snapshot ? enc.encode(snapshot.text) : null;
        this.ctx.storage.transactionSync(() => {
          putJson(sql, "journal", tx, entry);
          putJson(sql, "detail", tx, detail);
          putJson(sql, "changes", tx, v.changes);
          putJson(sql, "receipt", requestId, { method, input: key, value: valueJson });
          kvPut(sql, "identity", { ...id, tx, digest: h.digest, contentDigest: h.contentDigest, reviewDigest: h.reviewDigest });
          if (snapBytes) {
            putBytes(sql, "snapshot", tx, snapBytes);
            sql.exec("INSERT OR REPLACE INTO snapshots(tx, release, digest, bytes) VALUES (?, ?, ?, ?)", tx, RELEASE, h.digest, snapBytes.length);
          }
        });
        if (snapBytes) { this.#snap = { tx, release: RELEASE, digest: h.digest, bytes: snapBytes.length }; this.#journalSince = 0; }
        else this.#journalSince += rowBytes;
      } else {
        this.ctx.storage.transactionSync(() => putJson(sql, "receipt", requestId, { method, input: key, value: valueJson }));
      }
      await this.ctx.storage.sync();
      await hang(env, c.document, method, "afterCommit");
      return ok(JSON.parse(valueJson));
    } catch (e) {
      this.#drop();
      throw e;
    }
  }

  // ---------------------------------------------------------------- migrate
  async #migrate(c: Ctx): Promise<Out> {
    await this.#ensure(c.document);
    const id = this.#identity();
    if (!this.#mismatch) return ok({ tx: id.tx, migrated: false, digest: id.digest, previousDigest: id.digest });
    if (this.#mismatch === "release") return fail("MigrationFailed", "the journal holds a later release; roll forward instead (forward-only)", { reason: "release" });
    const { row, source } = this.#source();
    let r: Out;
    if (row.fork) {
      const snap = getJson(this.#sql, "snapshot", 0);
      r = (await restoreDoc({ source, snapshot: snap, history: this.#details(0), log: this.#journal(0, id.tx), verify: false })) as Out;
    } else r = (await replayDoc({ source, log: this.#journal(0, id.tx), verify: false })) as Out;
    if (!r.ok || (r.value.head() as any).value.tx !== id.tx) return fail("MigrationFailed", "this engine refuses a journal row", { reason: "replay" });
    const core = r.value as DocCore;
    const h = (core.head() as any).value;
    const text = JSON.stringify((core.snapshot() as any).value);
    const bytes = enc.encode(text);
    const sql = this.#sql;
    this.ctx.storage.transactionSync(() => {
      sql.exec("INSERT OR REPLACE INTO migrations(tx, release, before, after) VALUES (?, ?, ?, ?)", id.tx, RELEASE, id.digest, h.digest);
      kvPut(sql, "identity", { ...id, release: RELEASE, digest: h.digest, contentDigest: h.contentDigest, reviewDigest: h.reviewDigest });
      const keep = row.fork ? 0 : -1;
      sql.exec("DELETE FROM parts WHERE kind = 'snapshot' AND key <> ?", keep);
      sql.exec("DELETE FROM snapshots WHERE tx <> ?", keep);
      putBytes(sql, "snapshot", id.tx, bytes);
      sql.exec("INSERT OR REPLACE INTO snapshots(tx, release, digest, bytes) VALUES (?, ?, ?, ?)", id.tx, RELEASE, h.digest, bytes.length);
    });
    await this.ctx.storage.sync();
    this.#core = core; this.#base = 0; this.#mismatch = null; this.#temp = null;
    this.#snap = { tx: id.tx, release: RELEASE, digest: h.digest, bytes: bytes.length }; this.#journalSince = 0;
    loaded(this.env, c.document, "migrate");
    return ok({ tx: id.tx, migrated: true, digest: h.digest, previousDigest: id.digest });
  }

  // ---------------------------------------------------------------- destroy (p3 §7)
  async #destroy(c: Ctx, pin: Pin) {
    const sql = this.#sql, env = this.env;
    const tomb = { organization: pin.organization, canvas: pin.canvas, document: c.document };
    this.ctx.storage.transactionSync(() => { createTables(sql); kvPut(sql, "tombstone", tomb); });
    await this.ctx.storage.sync();
    this.#drop();
    await hang(env, c.document, "destroy", "beforeCommit");
    await this.#registry(c.document).markTombstone(tomb);
    await this.ctx.storage.deleteAll();
    this.ctx.storage.transactionSync(() => { createTables(sql); kvPut(sql, "tombstone", tomb); });
    await this.ctx.storage.sync();
    await hang(env, c.document, "destroy", "afterCommit");
  }
  /** Registry role (the object named "tombstone:" + document): a durable tombstone. */
  async markTombstone(tomb: Pin): Promise<boolean> {
    return this.#lock(async () => {
      const sql = this.#sql;
      const have = kvGet(sql, "tombstone");
      if (have) return sameTenant(have, tomb);
      this.ctx.storage.transactionSync(() => { createTables(sql); kvPut(sql, "tombstone", tomb); });
      await this.ctx.storage.sync();
      return true;
    });
  }
  async tombstonePin(): Promise<Pin | null> { return kvGet(this.#sql, "tombstone") ?? null; }

  // ---------------------------------------------------------------- fork (p3 §8)
  /** On the target: settle alone, ask the source for an image outside the lock, settle again and load. */
  async forkTarget(c: Ctx, input: any): Promise<Out> {
    const t: Ctx = input.target;
    const key = canonical({ source: c.document, organization: c.organization, canvas: c.canvas, requestId: input.requestId, at: input.at ?? null, target: { document: t.document, organization: t.organization, canvas: t.canvas } });
    const settle = async (): Promise<Out | null> => {
      const sql = this.#sql;
      const tomb = kvGet(sql, "tombstone");
      if (tomb) return sameTenant(tomb, t) ? deleted() : tenantMismatch();
      const pin = kvGet(sql, "pin");
      if (pin) {
        if (!sameTenant(pin, t)) return tenantMismatch();
        const load = kvGet(sql, "load");
        return load?.method === "fork" && load.key === key ? ok(JSON.parse(load.value)) : exists();
      }
      const reg = await this.#registry(t.document).tombstonePin();
      if (reg) return sameTenant(reg, t) ? deleted() : tenantMismatch();
      return null;
    };
    const first = await this.#lock(settle);
    if (first) return first;
    const ns = (this.env as any).DOCUMENTS;
    const image: Out = await ns.get(ns.idFromName(c.document)).forkImage(c, input.at);
    if (!image.ok) return image;
    return this.#lock(async () => {
      const again = await settle();
      if (again) return again;
      const im = image.value;
      const source = sourceOf(im.kind, im.upload);
      const tctx = coreCtx(this.env, t, 0);
      const detail = { tx: 0, release: RELEASE, op: "fork", kind: "fork", ctx: tctx, edited: [], review: [] };
      const snap = { ...JSON.parse(im.snapshot), tx: 0 };
      const r = (await restoreDoc({ source, snapshot: snap, history: [detail] })) as Out;
      if (!r.ok) { if (coreFailed(r)) throw new Error("core"); return r; }
      const core = r.value as DocCore;
      const h = (core.head() as any).value;
      const blocks = (core.view() as any).value.blocks.length;
      const value = { tx: 0, digest: h.digest, engine: RELEASE, sourceTx: im.sourceTx };
      const snapBytes = enc.encode(JSON.stringify(snap));
      const sql = this.#sql;
      this.ctx.storage.transactionSync(() => {
        createTables(sql);
        kvPut(sql, "pin", { organization: t.organization, canvas: t.canvas, document: t.document });
        kvPut(sql, "load", { method: "fork", key, value: JSON.stringify(value) });
        kvPut(sql, "source", { kind: im.kind, sha256: im.sha256, length: im.upload?.length ?? 0, fork: true });
        if (im.upload) putBytes(sql, "upload", 0, im.upload);
        putJson(sql, "journal", 0, { tx: 0, release: RELEASE, op: "fork", ctx: tctx, input: {}, digest: h.digest });
        putJson(sql, "detail", 0, detail);
        putBytes(sql, "snapshot", 0, snapBytes);
        sql.exec("INSERT OR REPLACE INTO snapshots(tx, release, digest, bytes) VALUES (0, ?, ?, ?)", RELEASE, h.digest, snapBytes.length);
        kvPut(sql, "identity", { release: RELEASE, tx: 0, digest: h.digest, contentDigest: h.contentDigest, reviewDigest: h.reviewDigest, blocks });
      });
      await this.ctx.storage.sync();
      this.#core = core; this.#base = 0; this.#temp = null; this.#mismatch = null;
      this.#snap = { tx: 0, release: RELEASE, digest: h.digest, bytes: snapBytes.length }; this.#journalSince = 0;
      loaded(this.env, t.document, "fork");
      return ok(JSON.parse(JSON.stringify(value)));
    });
  }
  /** On the source: an immutable image of the document at `at`. */
  async forkImage(c: Ctx, at: unknown): Promise<Out> {
    return this.#lock(async () => {
      const sql = this.#sql;
      const tomb = kvGet(sql, "tombstone");
      if (tomb) return sameTenant(tomb, c) ? deleted() : tenantMismatch();
      const pin = kvGet(sql, "pin");
      if (!pin) {
        const reg = await this.#registry(c.document).tombstonePin();
        if (reg) return sameTenant(reg, c) ? deleted() : tenantMismatch();
        return notFound();
      }
      if (!sameTenant(pin, c)) return tenantMismatch();
      await this.#ensure(c.document);
      if (this.#mismatch) return fail("EngineMismatch", "this engine cannot replay the document's journal; migrate or roll forward", { reason: this.#mismatch });
      const head = this.#identity().tx;
      let core = this.#core!;
      if (Number.isInteger(at) && (at as number) >= 0 && (at as number) < this.#base) core = await this.#at(at as number);
      const s = core.snapshot(at === undefined ? {} : { at }) as Out;
      if (!s.ok) return s;
      const src = kvGet(sql, "source") as SourceRow;
      return ok({ snapshot: JSON.stringify(s.value), kind: src.kind, sha256: src.sha256, upload: getBytes(sql, "upload", 0), sourceTx: at === undefined ? head : at });
    });
  }
}
