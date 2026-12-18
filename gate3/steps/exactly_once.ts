// exactly_once (p3 §5): receipts, duplicates, mismatches, unknown outcomes and kills.
import { writeFileSync } from "node:fs";
import { Failures, OUT, Workerd, ctx, docId, stage, sleep, type Bridge } from "../lib3.ts";
import { Doc, HOSTC, L1, dbOf, partsCount, maxPartBytes, waitFor } from "./common.ts";

const fmt = (match: string, mark = "strong") => ({ edits: [{ op: "format", at: { match }, add: [{ type: mark }] }] });

export async function exactlyOnce(): Promise<Failures> {
  const f = new Failures();
  const dir = stage(OUT + "exactly_once/", { host: HOSTC });
  const w = new Workerd(dir);
  let b: Bridge = await w.start();
  const setHost = (host: unknown) => writeFileSync(dir + "host.json", JSON.stringify(host));
  try {
    const doc = await Doc.open(f, b, docId("once"), { docx: L1() });
    const d = doc.d;
    const head = async () => (await b.call("head", ctx(d), {})).value?.tx;
    // Concurrent copies of one request commit once; every copy answers the same bytes.
    const t0 = await head();
    const one = { requestId: 1, ...fmt("Payment is due in") };
    const copies = await b.batch(Array.from({ length: 6 }, () => ["apply", [ctx(d), one]] as [string, unknown[]]));
    doc.twin!.write("apply", one, "person");
    f.check(copies.every((r) => r.ok) && new Set(copies.map((r) => r.json)).size === 1, "six concurrent copies answer identical values", copies.map((r) => r.describe()).slice(0, 2));
    f.eq(await head(), t0 + 1, "six concurrent copies committed once");
    // Distinct keys concurrently: all commit.
    const phrases = ["Canal Wharf", "Kingsway Distribution", "Consumer Prices", "United Kingdom", "Hannah Brierley"];
    const distinct = await b.batch(phrases.map((p, i) => ["apply", [ctx(d), { requestId: 10 + i, edits: [{ op: "format", at: { match: p }, add: [{ type: "em" }] }] }]] as [string, unknown[]]));
    const okd = distinct.filter((r) => r.ok);
    f.eq(await head(), t0 + 1 + okd.length, "distinct concurrent keys each commit once");
    f.eq(new Set(okd.map((r) => r.value.tx)).size, okd.length, "distinct keys get distinct txs");
    f.check(okd.length >= 3, "most distinct concurrent writes succeed", distinct.map((r) => r.describe()));
    // Re-sync the twin from the Worker's order (concurrent order is the object's).
    for (const r of okd.sort((x, y) => x.value.tx - y.value.tx)) {
      const i = distinct.indexOf(r);
      doc.twin!.write("apply", { edits: [{ op: "format", at: { match: phrases[i] }, add: [{ type: "em" }] }] }, "person");
    }
    doc.nextKey = 100;
    // A repeat after later writes, by another actor, answers byte-identically.
    const orig = copies[0].json;
    await doc.w("apply", fmt("Tom Ashworth", "underline"), "person", "a later write");
    const again = await b.call("apply", ctx(d, "agent", "participant"), one);
    f.eq(again.json, orig, "a repeat after later writes, by another actor, is byte-identical");
    // RequestMismatch: same key, other input or other method; nothing written.
    const h = await head();
    for (const [m, input] of [["apply", { requestId: 1, ...fmt("Payment is due in", "em") }], ["apply", { requestId: 1, ...fmt("Payment is due in"), baseTx: 0 }], ["propose", { requestId: 1, at: { match: "Payment is due in" }, text: "x" }], ["undo", { requestId: 1, tx: 1 }]] as [string, any][]) {
      const r = await b.call(m, ctx(d), input);
      f.check(r.code === "RequestMismatch", "key 1 reused by " + m + " with other input answers RequestMismatch", r.describe());
    }
    f.eq(await head(), h, "RequestMismatch wrote nothing");
    // Receipts come before baseTx, handles and proposal state.
    const base = await doc.w("apply", { requestId: 200, baseTx: h, edits: [{ op: "format", at: { match: "Payment is due in" }, add: [{ type: "em" }] }] }, "person", "a write with baseTx");
    await doc.w("apply", { requestId: 201, edits: [{ op: "replace", at: { match: "Payment is due in" }, text: "Payment falls due in" }] }, "person", "a write that makes baseTx stale");
    f.eq((await b.call("apply", ctx(d), { requestId: 200, baseTx: h, edits: [{ op: "format", at: { match: "Payment is due in" }, add: [{ type: "em" }] }] })).json, base.json, "a retry with a stale baseTx and vanished text returns the receipt");
    const pr = await doc.w("propose", { requestId: 202, at: { match: "Payment falls due in" }, text: "Payment is due within" }, "agent", "a proposal");
    const acc = await doc.w("accept", { requestId: 203, proposal: pr.value?.proposal }, "person", "its acceptance");
    f.eq((await b.call("accept", ctx(d), { requestId: 203, proposal: pr.value?.proposal })).json, acc.json, "a retried accept of a now-closed proposal returns the receipt");
    // A duplicate proposal commits nothing but stores its receipt.
    const p2 = await doc.w("propose", { requestId: 204, at: { match: "Chief Operating" }, text: "Chief Officer", reason: "House style" }, "agent", "a second proposal");
    const dup = await doc.w("propose", { requestId: 205, at: { match: "Chief Operating" }, text: "Chief Officer", reason: "House style" }, "agent", "the same proposal again (duplicate)");
    f.check(dup.ok && dup.value.duplicate === true && dup.value.proposal === p2.value?.proposal, "the core's duplicate answer", dup.describe());
    f.eq((await b.call("propose", ctx(d, "agent"), { requestId: 205, at: { match: "Chief Operating" }, text: "Chief Officer", reason: "House style" })).json, dup.json, "a duplicate's receipt");
    f.check((await b.call("propose", ctx(d, "agent"), { requestId: 205, at: { match: "Chief Operating" }, text: "Chief Executive" })).code === "RequestMismatch", "a duplicate's key is used");
    // A refused write stores nothing; its key stays unused.
    const bad = await b.call("apply", ctx(d), { requestId: 300, edits: [{ op: "replace", at: { match: "no such words" }, text: "x" }] });
    f.check(bad.code === "NoMatch", "a refused write", bad.describe());
    await doc.w("apply", { requestId: 300, ...fmt("Services Agreement", "strong") }, "person", "the refused key used again");
    // requestId range.
    for (const id of [0, -1, 1.5, "7", 9007199254740992, null]) {
      const r = await b.call("apply", ctx(d), { requestId: id, ...fmt("Services Agreement", "em") });
      f.check(r.code === "InvalidRequest", "requestId " + JSON.stringify(id) + " answers InvalidRequest", r.describe());
    }
    const nokey = await b.call("apply", ctx(d), fmt("Services Agreement", "em"));
    f.check(nokey.code === "InvalidRequest", "a keyed write without requestId answers InvalidRequest", nokey.describe());
    await doc.w("apply", { requestId: 9007199254740991, ...fmt("Services Agreement", "em") }, "person", "requestId maxRequestId");
    // Dropped and detached calls: the retry finds the committed result or applies once.
    for (const [op, key] of [["drop", 400], ["detach", 401]] as [string, number][]) {
      const input = { requestId: key, edits: [{ op: "format", at: { match: "Additional Users" }, add: [{ type: op === "drop" ? "strong" : "underline" }] }] };
      const before = await head();
      if (op === "drop") await b.drop("apply", [ctx(d), input]); else await b.detach("apply", [ctx(d), input]);
      await sleep(150);
      const r = await b.call("apply", ctx(d), input);
      const want = doc.twin!.write("apply", input, "person");
      f.eq(r.outcome, want, op + "ped call then retry equals one application");
      f.eq(await head(), before + 1, op + "ped call and its retry committed once");
    }
    // Kills: before the commit (lost), after the commit (kept), right after the reply (kept).
    for (const at of ["beforeCommit", "afterCommit"]) {
      const key = at === "beforeCommit" ? 500 : 501;
      const input = { requestId: key, edits: [{ op: "format", at: { match: "Software Licence" }, add: [{ type: at === "beforeCommit" ? "strong" : "underline" }] }] };
      const before = await head();
      await w.stop();
      setHost({ ...HOSTC, faults: [{ document: d, method: "apply", at }] });
      b = await w.start();
      const from = w.logSize();
      void b.call("apply", ctx(d), input).catch(() => {});
      f.check(await w.waitLog("P3 FAULT " + at, from), "the " + at + " marker is logged");
      await w.kill();
      setHost(HOSTC);
      b = await w.start();
      f.eq(await head(), at === "beforeCommit" ? before : before + 1, "after SIGKILL at " + at + " the write is " + (at === "beforeCommit" ? "lost" : "kept"));
      const r1 = await b.call("apply", ctx(d), input);
      const want = doc.twin!.write("apply", input, "person");
      f.eq(r1.outcome, want, "the retry after a kill at " + at + " equals one application");
      const r2 = await b.call("apply", ctx(d), input);
      f.eq(r2.json, r1.json, "a second retry is byte-identical");
      f.eq(await head(), before + 1, "kill at " + at + " and retries committed once");
    }
    {
      const input = { requestId: 502, ...fmt("Services Agreement", "underline") };
      const r = await b.call("apply", ctx(d), input);
      doc.twin!.write("apply", input, "person");
      await w.kill();
      b = await w.start();
      f.eq((await b.call("apply", ctx(d), input)).json, r.json, "a write acknowledged right before SIGKILL is kept and its retry identical");
    }
    // create/open retries.
    const fresh = docId("open-retry");
    const opens = await b.batch(Array.from({ length: 4 }, () => ["open", [ctx(fresh), { format: "docx", bytes: L1() }]] as [string, unknown[]]));
    f.check(opens.every((r) => r.ok) && new Set(opens.map((r) => r.json)).size === 1, "four concurrent identical opens answer one value", opens.map((r) => r.describe()));
    f.eq((await b.call("open", ctx(fresh, "agent"), { format: "docx", bytes: L1() })).json, opens[0].json, "a later identical open returns the original value");
    for (const [m, input] of [["open", { format: "markdown", bytes: new TextEncoder().encode("x") }], ["create", {}], ["open", { format: "docx", bytes: L1().slice(0, -1) }]] as [string, any][]) {
      const r = await b.call(m, ctx(fresh), input);
      f.check(r.code === "DocumentExists", "a different " + m + " onto a created document answers DocumentExists", r.describe());
    }
    const race = docId("race");
    const rr = await b.batch([["open", [ctx(race), { format: "docx", bytes: L1() }]], ["create", [ctx(race), {}]], ["open", [ctx(race), { format: "markdown", bytes: new TextEncoder().encode("# x") }]]]);
    f.check(rr.filter((r) => r.ok).length === 1 && rr.filter((r) => r.code === "DocumentExists").length === 2, "racing different loads create one document", rr.map((r) => r.describe()));
    const cr = docId("create-retry");
    const c1 = await b.call("create", ctx(cr), {});
    f.eq((await b.call("create", ctx(cr), {})).json, c1.json, "a repeated create returns the original value");
    // A receipt and journal row over partBytes.
    const big = await Doc.open(f, b, docId("big"), { blank: true });
    const first = (await b.call("view", ctx(big.d), {})).value?.blocks?.[0]?.id;
    const edits = Array.from({ length: 11 }, (_, i) => ({ op: "insertBlock", after: first, block: { type: "paragraph", text: String.fromCharCode(65 + i).repeat(92_000) } }));
    const bw = await big.w("apply", { requestId: 1, edits, diffLimit: 1048576 }, "person", "a write whose value exceeds partBytes");
    f.check(bw.ok && (bw.json ?? "").length > 1_000_000, "the value is over 1,000,000 bytes", (bw.json ?? "").length);
    f.eq((await b.call("apply", ctx(big.d), { requestId: 1, edits, diffLimit: 1048576 })).json, bw.json, "its receipt is byte-identical");
    await w.stop();
    const db = dbOf(dir, big.d, true);
    if (f.check(db, "the big document's SQLite file is found by its pin")) {
      f.check(partsCount(db!, "receipt", 1) >= 2 && partsCount(db!, "journal", 1) >= 2, "the receipt and journal row are stored in several parts");
      f.check(maxPartBytes(db!) <= 1_000_000, "no stored part exceeds partBytes", maxPartBytes(db!));
      db!.close();
    }
    b = await w.start();
    f.eq((await b.call("apply", ctx(big.d), { requestId: 1, edits, diffLimit: 1048576 })).json, bw.json, "after a restart the big receipt is byte-identical");
    f.check(await waitFor(async () => (await b.call("head", ctx(d), {})).ok), "the documents answer after the restarts");
  } finally {
    await w.stop();
  }
  return f;
}
