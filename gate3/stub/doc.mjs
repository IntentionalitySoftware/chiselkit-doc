// P3 harness control (gate3/steps/controls.ts): NOT a candidate. A deliberately tiny stand-in for
// the Worker that proves the gate's wiring (Service Binding RPC, bytes, concurrency, dropped and
// detached calls, the default fetch, the probe, HOST, a kill at a fault point, restart with
// persistent SQLite storage) and that the gate's detectors bite on its bad modes.
// HOST.stub picks a behaviour: "good", "reject" (head rejects), "untyped" (head answers a non-Outcome),
// "leak" (logs the actor label), "hang" (apply logs a fault marker and never answers).
import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";

const mode = (env) => { try { return JSON.parse(env.HOST ?? "{}").stub ?? "good"; } catch { return "good"; } };

export class DocumentObject extends DurableObject {
  async call(m, op, ctx, input) {
    const sql = this.ctx.storage.sql;
    const rows = () => (sql.exec("SELECT 1 FROM sqlite_master WHERE name = 'journal'").toArray().length ? sql.exec("SELECT COUNT(*) AS n FROM journal").one().n : 0);
    if (op === "apply") {
      if (m === "hang") { console.log("P3 FAULT beforeCommit"); await new Promise(() => {}); }
      const tx = this.ctx.storage.transactionSync(() => {
        sql.exec("CREATE TABLE IF NOT EXISTS journal(tx INTEGER PRIMARY KEY, body TEXT NOT NULL)");
        const n = rows();
        sql.exec("INSERT INTO journal(tx, body) VALUES (?, ?)", n, JSON.stringify(input));
        return n;
      });
      await this.ctx.storage.sync();
      return { ok: true, value: { tx } };
    }
    if (op === "head") {
      if (m === "leak") console.log("stub saw " + ctx.actor.label);
      return { ok: true, value: { tx: rows() - 1 } };
    }
    if (op === "open") {
      const digest = [...new Uint8Array(await crypto.subtle.digest("SHA-256", input.bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
      return { ok: true, value: { length: input.bytes.length, sha256: digest, bytes: input.bytes } };
    }
    if (op === "hog") { const keep = []; for (let i = 0; i < input.mb; i++) keep.push(new Uint8Array(1048576).fill(i & 255)); return { ok: true, value: { held: keep.length } }; }
    if (op === "wait") { await new Promise((r) => setTimeout(r, input.ms)); return { ok: true, value: { waited: input.ms } }; }
    return { ok: false, code: "InvalidRequest", message: "stub: unknown op" };
  }
}

export class Docs extends WorkerEntrypoint {
  async #relay(op, ctx, input) {
    const m = mode(this.env);
    const ns = this.env.DOCUMENTS;
    try {
      return await ns.get(ns.idFromName(ctx.document)).call(m, op, ctx, input);
    } catch (error) {
      return { ok: false, code: "EngineUnavailable", message: "stub: object unavailable", details: { retryable: true } };
    }
  }
  head(ctx, input) {
    const m = mode(this.env);
    if (m === "reject") throw new Error("stub rejects");
    if (m === "untyped") return { error: "stub untyped" };
    return this.#relay("head", ctx, input);
  }
  apply(ctx, input) { return this.#relay("apply", ctx, input); }
  open(ctx, input) { return this.#relay("open", ctx, input); }
  view(ctx, input) { return this.#relay("wait", ctx, input); }
  describe(ctx, input) { return this.#relay("hog", ctx, input); }
}

export default { async fetch() { return new Response("not found", { status: 404 }); } };
