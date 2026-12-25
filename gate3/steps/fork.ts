// fork (p3 §8): copies at the head and a past tx, untouched bytes, no history, exactly once.
import { Failures, Twin, ACTORS, CLOCK, ctx, docId, sha, withWorkerd, reference, canon } from "../lib3.ts";
import { runWorkload } from "../workload.ts";
import { Doc, HOSTC, L1, L2, driver } from "./common.ts";

const at0 = new Date(CLOCK.start).toISOString().replace(/\.\d{3}Z$/, "Z");

export async function fork(): Promise<Failures> {
  const f = new Failures();
  await withWorkerd("fork", { host: HOSTC }, async (b) => {
    const api: any = await reference();
    const S = await Doc.open(f, b, docId("source"), { docx: L1() });
    try { await runWorkload(driver(S), 3, 30); } catch (e) { f.push("workload: " + String(e).slice(0, 300)); }
    const sh = await S.head();
    const reads = ["view", "proposals", "capabilities", "verifyIntegrity"];
    const strip = (v: any) => (v && typeof v === "object" && "tx" in v ? { ...v, tx: "T" } : v);
    const checkCopy = async (target: string, tenant: Record<string, string>, sourceTx: number, label: string) => {
      const tc = ctx(target, "agent", "editor", tenant);
      const th = await b.call("head", tc, {});
      const want = S.twin!.core.view({ at: sourceTx });
      const sv = await b.call("view", S.ctx(), { at: sourceTx });
      f.check(sv.ok && want.ok, label + ": source view");
      const srcHead = await S.twin!.read("describe", { at: sourceTx, budget: 4000 });
      f.check(th.ok && th.value.tx === 0 && th.value.digest === srcHead.value?.digest, label + ": the target's digest is the source's at " + sourceTx, th.describe());
      for (const m of reads) {
        const t = await b.call(m, tc, {});
        const s = await S.twin!.read(m, { at: sourceTx });
        f.eq(strip(t.outcome?.value), strip(s.value), label + ": " + m + " equals the source at tx " + sourceTx);
      }
      for (const mode of ["tracked", "clean"]) {
        const t = await b.call("export", tc, { format: "docx", mode });
        const s = await S.twin!.read("export", { at: sourceTx, format: "docx", mode });
        f.eq(t.ok ? { ...strip(t.value), bytes: sha(t.value.bytes) } : t.code, s.ok ? { ...strip(s.value), bytes: sha(s.value.bytes) } : s.code, label + ": " + mode + " export equals the source's at " + sourceTx);
      }
      const cs = await b.call("changesSince", tc, { tx: 0 });
      f.eq(cs.value, { tx: 0, changes: [] }, label + ": no history (changesSince 0 is empty)");
      const blocks = (await b.call("view", tc, {})).value?.blocks ?? [];
      const le = await b.call("lastEdited", tc, { block: blocks[5]?.id });
      f.eq(le.value && { editTx: le.value.editTx, actor: le.value.actor, time: le.value.time }, { editTx: 0, actor: { id: ACTORS.agent.id, kind: "agent", name: ACTORS.agent.label }, time: at0 }, label + ": lastEdited gives tx 0 and the target's actor");
      f.check((await b.call("undo", tc, { requestId: 1, tx: 1 })).code === "TxOutOfRange", label + ": nothing to undo");
      return tc;
    };
    // At the head, into the same tenant.
    const T1 = docId("t1");
    const k1 = { requestId: 1, target: ctx(T1, "agent") };
    const f1 = await b.call("fork", S.ctx(), k1);
    f.check(f1.ok && f1.value.tx === 0 && f1.value.sourceTx === sh.tx && f1.value.digest === sh.digest && f1.value.engine === api.RELEASE && Object.keys(f1.value).sort().join() === "digest,engine,sourceTx,tx", "fork at the head answers the target's value", f1.describe());
    await checkCopy(T1, {}, sh.tx, "fork at head");
    f.eq(await S.head(), sh, "the source is unchanged");
    await S.w("apply", { requestId: 7001, edits: [{ op: "format", at: { match: "Canal Wharf" }, add: [{ type: "strong" }] }] }, "person", "the fork's requestId is unused on the source");
    // The target writes like a restored copy of the source state.
    const snap = S.twin!.core.snapshot({ at: sh?.tx }).value;
    const tw = await api.restoreDoc({ source: { kind: "docx", bytes: L1() }, snapshot: { ...snap, tx: 0 } });
    const T1doc = new Doc(f, b, T1, tw.ok ? new Twin(tw.value) : null);
    f.check(tw.ok, "the reference restores the source state", tw.code);
    await T1doc.w("propose", { at: { match: "Kingsway Distribution" }, text: "Kingsway Freight" }, "agent", "a write on the target");
    await T1doc.w("apply", { edits: [{ op: "format", at: { match: "Consumer Prices" }, add: [{ type: "em" }] }] }, "person", "another write on the target");
    // At a past tx, into another organization.
    const T2 = docId("t2");
    const other = { organization: "org_other", canvas: "cnv_other" };
    const f2 = await b.call("fork", S.ctx(), { requestId: 2, at: 5, target: ctx(T2, "agent", "editor", other) });
    f.check(f2.ok && f2.value.sourceTx === 5, "fork at tx 5 into another organization", f2.describe());
    await checkCopy(T2, other, 5, "fork at tx 5");
    f.check((await b.call("view", ctx(T2), {})).code === "TenantMismatch", "the target is pinned to its own tenant");
    // An untouched fork exports the original bytes.
    const U = await Doc.open(f, b, docId("fresh"), { docx: L2() });
    const T3 = docId("t3");
    await b.call("fork", U.ctx(), { requestId: 1, target: ctx(T3, "agent") });
    const ex = await b.call("export", ctx(T3, "agent"), { format: "docx", mode: "tracked" });
    f.check(ex.ok && ex.value.untouched === true && sha(ex.value.bytes) === sha(L2()), "an untouched fork exports the source upload byte for byte", ex.describe());
    // Exactly once: repeats return the original bytes, after the source moved on or was destroyed.
    f.eq((await b.call("fork", S.ctx(), k1)).json, f1.json, "a repeated fork returns the original value");
    await S.w("apply", { requestId: 7050, edits: [{ op: "format", at: { match: "United Kingdom" }, add: [{ type: "strong" }] }] }, "person", "the source moves on");
    f.eq((await b.call("fork", S.ctx(), k1)).json, f1.json, "a repeated fork after the source moved on is identical");
    for (const [label, input] of [["another requestId", { ...k1, requestId: 9 }], ["another at", { ...k1, at: 3 }]] as [string, any][]) {
      const r = await b.call("fork", S.ctx(), input);
      f.check(r.code === "DocumentExists", "a fork with " + label + " onto an existing target answers DocumentExists", r.describe());
    }
    const C = await Doc.open(f, b, docId("doomed"), { docx: L1() });
    const T4 = docId("t4");
    const k4 = { requestId: 1, target: ctx(T4) };
    const f4 = await b.call("fork", C.ctx(), k4);
    await b.call("destroy", C.ctx(), {});
    f.eq((await b.call("fork", C.ctx(), k4)).json, f4.json, "a repeated fork after the source was destroyed is identical");
    f.check((await b.call("fork", C.ctx(), { requestId: 2, target: ctx(docId("t5")) })).code === "Deleted", "a fork of a destroyed source answers Deleted");
    // Concurrent copies of one fork; crossing forks settle.
    const T6 = docId("t6");
    const k6 = { requestId: 3, target: ctx(T6) };
    const cc = await b.batch(Array.from({ length: 4 }, () => ["fork", [S.ctx(), k6]] as [string, unknown[]]));
    f.check(cc.every((r) => r.ok) && new Set(cc.map((r) => r.json)).size === 1, "concurrent copies of a fork answer one value", cc.map((r) => r.describe()));
    const X = await Doc.open(f, b, docId("x"), { docx: L1() });
    const Y = await Doc.open(f, b, docId("y"), { docx: L1() });
    const NX = docId("nx"), NY = docId("ny");
    const t0 = Date.now();
    const cross = await b.batch([
      ["fork", [X.ctx(), { requestId: 1, target: ctx(NX) }]], ["fork", [Y.ctx(), { requestId: 1, target: ctx(NY) }]],
      ["fork", [ctx(NX), { requestId: 1, target: ctx(NY) }]], ["fork", [ctx(NY), { requestId: 1, target: ctx(NX) }]],
      ["fork", [X.ctx(), { requestId: 2, target: ctx(Y.d) }]], ["fork", [Y.ctx(), { requestId: 2, target: ctx(X.d) }]],
    ]);
    f.check(cross.every((r) => r.resolved && r.outcome && typeof r.outcome.ok === "boolean") && Date.now() - t0 < 60_000, "crossing forks all settle", cross.map((r) => r.describe()));
    f.check(cross[4].code === "DocumentExists" && cross[5].code === "DocumentExists", "forks onto existing documents answer DocumentExists");
    for (const t of [NX, NY]) { const h = await b.call("head", ctx(t), {}); f.check(h.ok && h.value.tx === 0, "a crossing target is complete", h.describe()); }
    // Refusals.
    const cases: [string, unknown, unknown, string, ((r: any) => boolean)?][] = [
      ["target equal to the source", S.ctx(), { requestId: 7, target: S.ctx() }, "InvalidRequest"],
      ["a malformed target", S.ctx(), { requestId: 7, target: { ...ctx(docId("m")), version: 2 } }, "InvalidContext", (r) => r.details?.field === "target"],
      ["a target without actor", S.ctx(), { requestId: 7, target: { ...ctx(docId("m")), actor: undefined } }, "InvalidContext", (r) => r.details?.field === "target"],
      ["a viewer target", S.ctx(), { requestId: 7, target: ctx(docId("m"), "person", "viewer") }, "RoleForbidden"],
      ["a viewer source", S.ctx("person", "viewer"), { requestId: 7, target: ctx(docId("m")) }, "RoleForbidden"],
      ["a target in another tenant's pin", S.ctx(), { requestId: 7, target: ctx(T2) }, "TenantMismatch"],
      ["a source from another tenant", { ...S.ctx(), organization: "org_other" }, { requestId: 7, target: ctx(docId("m"), "person", "editor", { organization: "org_other" }) }, "TenantMismatch"],
      ["a never-created source", ctx(docId("none")), { requestId: 7, target: ctx(docId("m")) }, "DocumentNotFound"],
      ["at past the head", S.ctx(), { requestId: 7, at: 9999, target: ctx(docId("m")) }, "TxOutOfRange"],
      ["at not an integer", S.ctx(), { requestId: 7, at: "5", target: ctx(docId("m")) }, "InvalidRequest"],
      ["no requestId", S.ctx(), { target: ctx(docId("m")) }, "InvalidRequest"],
      ["no target", S.ctx(), { requestId: 7 }, "InvalidRequest"],
    ];
    for (const [label, c, input, code, extra] of cases) {
      const r = await b.call("fork", c, input);
      f.check(r.code === code && (!extra || extra(r)), "fork with " + label + " answers " + code, r.describe());
    }
    f.check(canon((await S.head())) === canon(await S.head()), "source stable");
  });
  return f;
}
