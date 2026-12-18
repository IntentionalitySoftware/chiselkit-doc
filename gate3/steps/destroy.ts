// destroy (p3 §7): tombstone, erase, idempotence, no recreation, nothing left on disk, kills.
import { writeFileSync } from "node:fs";
import { Failures, METHODS, OUT, Workerd, ctx, docId, stage, type Bridge } from "../lib3.ts";
import { Doc, HOSTC, L1, utf8, dbOf, kvGet, kvSet, storedFiles, filesContaining } from "./common.ts";
import { sampleInput } from "./tenancy.ts";

const MARK = "ZQXERASE";

export async function destroy(): Promise<Failures> {
  const f = new Failures();
  const dir = stage(OUT + "destroy/", { host: HOSTC });
  const w = new Workerd(dir);
  let b: Bridge = await w.start();
  const setHost = (host: unknown) => writeFileSync(dir + "host.json", JSON.stringify(host));
  const upload = L1();
  const uploadSample = upload.subarray(9000, 9064);
  try {
    // A document with content, proposals, actors and receipts carrying markers.
    const doc = await Doc.open(f, b, docId("destroy"), { docx: upload });
    const d = doc.d;
    await doc.w("apply", { requestId: 1, edits: [{ op: "replace", at: { match: "Canal Wharf" }, text: MARK + "TEXT Wharf" }] }, "person", "marker text");
    await doc.w("propose", { requestId: 2, at: { match: "Kingsway Distribution" }, text: MARK + "PROPOSAL", reason: MARK + "REASON" }, "agent", "marker proposal");
    const label = { kind: "person", id: MARK + "ACTORID", label: MARK + "LABEL" };
    await b.call("apply", ctx(d, "person", "editor", { actor: label }), { requestId: 3, edits: [{ op: "format", at: { match: "Consumer Prices" }, add: [{ type: "strong" }] }] });
    // Tenancy and roles still hold on destroy.
    f.check((await b.call("destroy", ctx(d, "person", "editor", { organization: "org_other" }), {})).code === "TenantMismatch", "destroy from another tenant answers TenantMismatch");
    f.check((await b.call("destroy", ctx(d, "person", "viewer"), {})).code === "RoleForbidden", "a viewer's destroy answers RoleForbidden");
    const d1 = await b.call("destroy", ctx(d), {});
    f.check(d1.ok && d1.json === '{"ok":true,"value":{"destroyed":true}}', "destroy answers { destroyed: true }", d1.describe());
    f.eq((await b.call("destroy", ctx(d, "agent", "participant"), {})).json, d1.json, "a repeated destroy is a byte-identical no-op");
    for (const m of METHODS) {
      if (m === "destroy") continue;
      const input = m === "apply" ? { requestId: 1, edits: [{ op: "replace", at: { match: "Canal Wharf" }, text: MARK + "TEXT Wharf" }] } : m === "propose" ? { requestId: 2, at: { match: "Kingsway Distribution" }, text: MARK + "PROPOSAL", reason: MARK + "REASON" } : sampleInput(m);
      const r = await b.call(m, ctx(d, "person", m === "migrate" ? "manager" : "editor"), input);
      f.check(r.code === "Deleted", m + " on a destroyed document answers Deleted (keyed retries included)", r.describe());
    }
    f.check((await b.call("open", ctx(d), { format: "docx", bytes: upload })).code === "Deleted", "the original open does not recreate it");
    f.check((await b.call("head", ctx(d, "person", "editor", { canvas: "cnv_other" }), {})).code === "TenantMismatch", "another tenant still gets TenantMismatch");
    const src = await Doc.open(f, b, docId("fork-src"), { docx: L1() });
    const fk = await b.call("fork", src.ctx(), { requestId: 1, target: ctx(d) });
    f.check(fk.code === "Deleted", "a fork onto a destroyed document answers Deleted", fk.describe());
    // Concurrent destroys; destroy of a never-created document; a write racing a destroy.
    const c = await Doc.open(f, b, docId("concurrent"), { docx: L1() });
    const cc = await b.batch(Array.from({ length: 4 }, () => ["destroy", [ctx(c.d), {}]] as [string, unknown[]]));
    f.check(cc.every((r) => r.ok) && new Set(cc.map((r) => r.json)).size === 1, "concurrent destroys succeed with identical values", cc.map((r) => r.describe()));
    const ghost = docId("ghost");
    const g = await b.call("destroy", ctx(ghost), {});
    f.check(g.ok, "destroy of a never-created document succeeds", g.describe());
    f.check((await b.call("create", ctx(ghost), {})).code === "Deleted", "and nothing creates it afterwards");
    f.check((await b.call("destroy", ctx(ghost, "person", "editor", { organization: "org_other" }), {})).code === "TenantMismatch", "its tombstone is pinned to the destroying tenant");
    const race = await Doc.open(f, b, docId("race"), { docx: L1() });
    const rr = await b.batch([["apply", [ctx(race.d), { requestId: 1, edits: [{ op: "replace", at: { match: "Canal Wharf" }, text: MARK + "RACE" }] }]], ["destroy", [ctx(race.d), {}]], ["apply", [ctx(race.d), { requestId: 2, edits: [{ op: "format", at: { match: "Consumer Prices" }, add: [{ type: "strong" }] }] }]]]);
    f.check(rr[1].ok && [rr[0], rr[2]].every((r) => r.ok || r.code === "Deleted"), "writes racing a destroy commit first or answer Deleted", rr.map((r) => r.describe()));
    f.check((await b.call("view", ctx(race.d), {})).code === "Deleted", "after the race the document is deleted");
    // Destroy of a document in EngineMismatch.
    const mm = await Doc.open(f, b, docId("mismatch"), { docx: L1() });
    await mm.w("apply", { edits: [{ op: "format", at: { match: "Canal Wharf" }, add: [{ type: "strong" }] }] }, "person", "mismatch write");
    await w.stop();
    { const db = dbOf(dir, mm.d); if (f.check(db, "found the mismatch document")) { kvSet(db!, "identity", { ...kvGet(db!, "identity"), digest: "f".repeat(64) }); db!.close(); } }
    b = await w.start();
    f.check((await b.call("view", ctx(mm.d), {})).code === "EngineMismatch", "the tampered document is in EngineMismatch");
    f.check((await b.call("destroy", ctx(mm.d), {})).ok, "destroy works on a document in EngineMismatch");
    // Kills during a destroy leave the document intact (unacknowledged) or tombstoned; a retry completes.
    for (const at of ["beforeCommit", "afterCommit"]) {
      const k = await Doc.open(f, b, docId("kill-" + at), { docx: L1() });
      await k.w("apply", { edits: [{ op: "replace", at: { match: "Hannah Brierley" }, text: MARK + "KILL" }] }, "person", "kill doc write");
      await w.stop();
      setHost({ ...HOSTC, faults: [{ document: k.d, method: "destroy", at }] });
      b = await w.start();
      const from = w.logSize();
      void b.call("destroy", ctx(k.d), {}).catch(() => {});
      f.check(await w.waitLog("P3 FAULT " + at, from), "the destroy " + at + " marker is logged");
      await w.kill();
      setHost(HOSTC);
      b = await w.start();
      const v = await b.call("view", ctx(k.d), {});
      f.check(v.code === "Deleted" || v.ok, "after a kill at destroy " + at + " the document is intact or tombstoned", v.describe());
      const again = await b.call("destroy", ctx(k.d), {});
      f.check(again.ok, "a retried destroy completes", again.describe());
      f.check((await b.call("view", ctx(k.d), {})).code === "Deleted", "then it is deleted");
    }
    // Cold opens: still deleted after a restart; no byte of any destroyed document remains.
    await w.stop();
    b = await w.start();
    for (const x of [d, c.d, ghost, race.d, mm.d]) f.check((await b.call("view", ctx(x), {})).code === "Deleted", "still Deleted after a restart");
    f.check((await b.call("view", ctx(src.d), {})).ok, "the undestroyed source still answers");
    f.check((await b.call("destroy", ctx(src.d), {})).ok, "destroy the last document too");
    await w.stop();
    const files = storedFiles(dir);
    for (const needle of [MARK, "Fenwick Cloud Systems", "Marlowe", "Dana Ortiz", "usr_dana", "Review Agent"]) f.eq(filesContaining(files, utf8(needle)).map((p) => p.slice(dir.length)), [], "no stored file contains " + JSON.stringify(needle));
    f.eq(filesContaining(files, uploadSample).map((p) => p.slice(dir.length)), [], "no stored file contains upload bytes");
    b = await w.start();
    f.check((await b.call("head", ctx(d), {})).code === "Deleted", "the tombstone survives");
  } finally {
    await w.stop();
  }
  return f;
}
