// Controls (p3 §15): the gate's own tools, with no candidate.
import { Failures, ORG, CANVAS, ctx, docId, withWorkerd, STUB, Workerd, stage, OUT, sleep, sha } from "../lib3.ts";
import { selfTest as schemaSelfTest } from "../schema.ts";
import { envelopeProblems, selfTest as envelopeSelfTest } from "../envelope.ts";
import { selfTest as releaseSelfTest, surfaceProblems } from "../../scripts/check-doc-deploy.ts";

export async function controls(): Promise<Failures> {
  const f = new Failures();
  f.push(...schemaSelfTest(), ...envelopeSelfTest(), ...releaseSelfTest());
  // The harness against the stub.
  await withWorkerd("controls-good", { dist: STUB, host: { stub: "good" } }, async (b, w) => {
    const d = docId("stub");
    const h0 = await b.call("head", ctx(d), {});
    f.check(h0.ok && h0.value.tx === -1, "stub head over RPC", h0.describe());
    const bytes = new Uint8Array(70_000).map((_, i) => (i * 7) & 255);
    const o = await b.call("open", ctx(d), { bytes });
    f.check(o.ok && o.value.length === 70_000 && o.value.sha256 === sha(bytes) && o.value.bytes instanceof Uint8Array && sha(o.value.bytes) === sha(bytes), "bytes round trip", o.describe());
    const batch = await b.batch(Array.from({ length: 8 }, (_, i) => ["apply", [ctx(d), { requestId: i + 1 }]] as [string, unknown[]]));
    f.eq(batch.map((r) => r.value?.tx).sort((x, y) => x - y), [0, 1, 2, 3, 4, 5, 6, 7], "eight concurrent writes serialize");
    const t0 = Date.now();
    const both = await b.batch([["view", [ctx(d), { ms: 400 }]], ["view", [ctx(docId("other")), { ms: 400 }]]]);
    f.check(both.every((r) => r.ok) && Date.now() - t0 < 790, "two documents run concurrently", Date.now() - t0);
    await b.drop("apply", [ctx(d), { requestId: 100 }]);
    await b.detach("apply", [ctx(d), { requestId: 101 }]);
    await sleep(300);
    const h1 = await b.call("head", ctx(d), {});
    f.check(h1.ok && h1.value.tx >= 8, "a detached call completes", h1.describe());
    const fe = await b.fetchDefault("GET", "/anything");
    f.check(fe.status === 404, "default fetch answers 404", fe);
    const pr = await b.probe();
    f.check(Array.isArray(pr.docsMethods) && pr.docsMethods.includes("head") && pr.objectMethods.includes("call") && pr.docsIsEntrypoint && pr.objectIsDurableObject, "probe reports the surface", pr);
    f.eq(surfaceProblems(pr), [], "the surface check accepts the stub's allow-listed surface");
    f.check(surfaceProblems({ ...pr, docsMethods: [...pr.docsMethods, "dispatch"] }).length > 0 && surfaceProblems({ ...pr, objectMethods: [...pr.objectMethods, "load"] }).length > 0, "the surface check refuses the probed surface with one more method");
    const before = (await b.call("head", ctx(d), {})).value.tx;
    const b2 = await w.restart();
    const after = await b2.call("head", ctx(d), {});
    f.check(after.ok && after.value.tx === before, "committed rows survive a restart", after.describe());
    const stale = await b2.call("head", { ...ctx(d), issuedAt: { $now: -60_000 } }, {});
    f.check(stale.ok, "the stub ignores context (the candidate steps check it)");
    void ORG; void CANVAS;
  });
  // A kill at a fault marker, then restart: the write before it survives, the hung one does not.
  {
    const dir = stage(OUT + "controls-hang/", { dist: STUB, host: { stub: "good" } });
    const w = new Workerd(dir);
    let b = await w.start();
    const d = docId("hang");
    await b.call("apply", ctx(d), { requestId: 1 });
    await w.stop();
    const { writeFileSync } = await import("node:fs");
    writeFileSync(dir + "host.json", JSON.stringify({ stub: "hang" }));
    b = await w.start();
    const at = w.logSize();
    void b.call("apply", ctx(d), { requestId: 2 }).catch(() => {});
    f.check(await w.waitLog("P3 FAULT beforeCommit", at), "the fault marker reaches the log");
    await w.kill();
    writeFileSync(dir + "host.json", JSON.stringify({ stub: "good" }));
    b = await w.start();
    const h = await b.call("head", ctx(d), {});
    f.check(h.ok && h.value.tx === 0, "after SIGKILL at the marker only the earlier write is there", h.describe());
    await w.stop();
  }
  // The isolate memory limit bites: the stub holds 40 MiB within a 64 MiB isolate, not 200 MiB.
  await withWorkerd("controls-memory", { dist: STUB, host: { stub: "good" }, docMemoryMb: 64 }, async (b) => {
    const small = await b.call("describe", ctx(docId("mem")), { mb: 40 });
    f.check(small.ok && small.value.held === 40, "40 MiB fits a 64 MiB isolate", small.describe());
    const big = await b.call("describe", ctx(docId("mem")), { mb: 200 });
    f.check(!big.ok, "200 MiB does not fit a 64 MiB isolate (the call fails)", big.describe());
  });
  // Detectors bite on the stub's bad modes.
  for (const bad of ["reject", "untyped"]) {
    await withWorkerd("controls-" + bad, { dist: STUB, host: { stub: bad } }, async (b) => {
      const r = await b.call("head", ctx(docId(bad)), {});
      f.check(envelopeProblems("head", r.raw, null).length > 0, "the envelope detector bites on a stub that " + bad + "s");
    });
  }
  await withWorkerd("controls-leak", { dist: STUB, host: { stub: "leak" } }, async (b, w) => {
    const marker = "LEAK" + sha(String(Date.now())).slice(0, 12);
    await b.call("head", ctx(docId("leak"), "person", "editor", { actor: { kind: "person", id: "u", label: marker } }), {});
    await sleep(200);
    f.check(w.logText().includes(marker), "the log detector sees a marker the stub logs");
  });
  return f;
}
