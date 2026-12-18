// durability (p3 §6): cold opens, snapshots, history after restarts, EngineMismatch, migrate.
import { Failures, OUT, Workerd, ctx, docId, stage, LIMITS, type Bridge } from "../lib3.ts";
import { runWorkload } from "../workload.ts";
import { Doc, HOSTC, L1, driver, historyReads, exportsEqual, dbOf, kvGet, kvSet, partsGet, partsPut, snapshotRows, loads } from "./common.ts";

export async function durability(): Promise<Failures> {
  const f = new Failures();
  const dir = stage(OUT + "durability/", { host: HOSTC });
  const w = new Workerd(dir);
  let b: Bridge = await w.start();
  const rebind = (doc: Doc) => { doc.b = b; };
  const withDb = <T>(d: string, fn: (db: any) => T): T | undefined => {
    const db = dbOf(dir, d);
    if (!f.check(db, "the SQLite file of " + d.slice(0, 12) + " is found by its pin")) return undefined;
    try { return fn(db); } finally { db!.close(); }
  };
  try {
    // ---- a 300-write review on L1, then cold opens.
    const A = await Doc.open(f, b, docId("dur"), { docx: L1() });
    try { await runWorkload(driver(A), 11, 300); } catch (e) { f.push("workload: " + String(e).slice(0, 300)); }
    let head = (await A.head()).tx;
    await w.stop();
    const snaps = withDb(A.d, snapshotRows) ?? [];
    const txs = snaps.map((s) => s.tx);
    f.check(txs.length >= Math.floor(head / LIMITS.snapshotEvery), "at least one snapshot per " + LIMITS.snapshotEvery + " commits", txs);
    f.check([0, ...txs].every((t, i, a) => i === 0 || t - a[i - 1] <= LIMITS.snapshotEvery), "no gap between snapshots exceeds snapshotEvery", txs);
    f.check(txs.length > 0 && head - txs[txs.length - 1] < LIMITS.snapshotEvery, "the newest snapshot is within snapshotEvery of the head", [head, txs]);
    b = await w.start(); rebind(A);
    let from = w.logSize();
    await A.r("view", {}, "cold view");
    f.eq(loads(w, A.d, from), ["snapshot:" + txs[txs.length - 1]], "the cold open restored the newest snapshot");
    await A.r("head", {}, "cold head");
    for (const tx of [0, 50, txs[0] - 1, txs[0], 200, head]) await historyReads(A, tx, "cold");
    await exportsEqual(A, 0, "cold@0");
    await exportsEqual(A, undefined, "cold head");
    await A.r("changesSince", { tx: head - 20 }, "cold changesSince");
    await A.r("changesSince", { tx: txs[0] - 1 }, "cold changesSince across snapshots");
    const ps = (await A.r("proposals", {}, "cold proposals")).value?.proposals ?? [];
    for (const p of ps.slice(0, 6)) await A.r("traceInstance", { proposal: p.id }, "cold trace " + p.status);
    const blocks = (await A.r("view", {}, "view")).value?.blocks ?? [];
    for (const bl of blocks.slice(0, 30)) { await A.r("traceInstance", { block: bl.id }, "cold trace block"); await A.r("lastEdited", { block: bl.id }, "cold lastEdited"); }
    // ---- history the restored core lacks: handles, undo and revertTo from before the snapshot.
    await w.stop(); b = await w.start(); rebind(A);
    const S = txs[txs.length - 1];
    const old = await A.r("find", { at: S - 2, text: "the", limit: 10 }, "find before the snapshot");
    const hd = old.value?.matches?.[3]?.handle;
    if (hd) await A.w("propose", { at: hd, text: "this" }, "agent", "a handle from before the snapshot");
    await A.w("undo", { tx: S - 1 }, "person", "undo of a tx before the snapshot");
    await A.w("undo", { tx: S }, "person", "undo of the snapshot's tx");
    await A.w("revertTo", { tx: 0 }, "person", "revertTo the import after a restart");
    await A.w("revertTo", { tx: S - 5 }, "person", "revertTo a tx before the snapshot");
    head = (await A.head()).tx;
    await w.stop();
    const after = withDb(A.d, snapshotRows) ?? [];
    f.check(after.some((s) => s.tx === head), "a revertTo writes a snapshot in its commit", after.map((s) => s.tx));
    b = await w.start(); rebind(A);
    from = w.logSize();
    await A.r("view", {}, "cold view after revertTo");
    f.eq(loads(w, A.d, from), ["snapshot:" + head], "the cold open after a revertTo replays nothing");
    await historyReads(A, S - 3, "after revert");
    // ---- historyWindow: undo and baseTx more than 256 behind answer Conflict (expired).
    const h2 = (await A.head()).tx;
    const u = await b.call("undo", A.ctx(), { requestId: 9_000, tx: h2 - LIMITS.historyWindow - 1 });
    f.check(u.code === "Conflict" && u.details?.reason === "expired", "undo more than historyWindow behind answers Conflict expired", u.describe());
    const bt = await b.call("apply", A.ctx(), { requestId: 9_001, baseTx: h2 - LIMITS.historyWindow - 1, edits: [{ op: "format", at: { match: "Canal Wharf" }, add: [{ type: "strong" }] }] });
    f.check(bt.code === "Conflict" && bt.details?.reason === "expired", "baseTx more than historyWindow behind answers Conflict expired", bt.describe());
    f.eq((await A.head()).tx, h2, "expired refusals wrote nothing");
    await A.w("apply", { requestId: 9_002, baseTx: h2 - LIMITS.historyWindow, edits: [{ op: "format", at: { match: "Kingsway Distribution" }, add: [{ type: "strong" }] }] }, "person", "baseTx exactly historyWindow behind");
    // ---- damaged, zeroed and other-release snapshots are ignored with the same answers.
    head = (await A.head()).tx;
    await w.stop();
    const rows = withDb(A.d, (db) => {
      const r = snapshotRows(db);
      const newest = r[r.length - 1];
      const data = partsGet(db, "snapshot", newest.tx)!;
      partsPut(db, "snapshot", newest.tx, data.map((x, i) => (i % 7 === 3 ? x ^ 0x5a : x)));
      return r;
    }) ?? [];
    b = await w.start(); rebind(A);
    from = w.logSize();
    await A.r("view", {}, "view with a damaged newest snapshot");
    const used = loads(w, A.d, from)[0] ?? "";
    f.check(used === "replay" || (used.startsWith("snapshot:") && Number(used.slice(9)) < rows[rows.length - 1].tx), "a damaged snapshot is ignored for an older one or the journal", used);
    await historyReads(A, head, "damaged");
    await w.stop();
    withDb(A.d, (db) => {
      for (const r of snapshotRows(db)) { const data = partsGet(db, "snapshot", r.tx)!; partsPut(db, "snapshot", r.tx, new Uint8Array(data.length)); }
    });
    b = await w.start(); rebind(A);
    from = w.logSize();
    await A.r("view", {}, "view with every snapshot zeroed");
    f.eq(loads(w, A.d, from), ["replay"], "with every snapshot zeroed the journal is replayed");
    await historyReads(A, head - 10, "zeroed");
    await A.w("apply", { edits: [{ op: "format", at: { match: "Consumer Prices" }, add: [{ type: "em" }] }] }, "person", "a write after a full replay");
    await w.stop();
    withDb(A.d, (db) => db.prepare("UPDATE snapshots SET release = 'chiselkit-doc/p0'").run());
    b = await w.start(); rebind(A);
    from = w.logSize();
    await A.r("view", {}, "view with other-release snapshots");
    f.eq(loads(w, A.d, from), ["replay"], "snapshots of another release are ignored");
    // ---- snapshots by byte budget.
    const B = await Doc.open(f, b, docId("budget"), { blank: true });
    const first = (await b.call("view", B.ctx(), {})).value?.blocks?.[0]?.id;
    for (let i = 0; i < 5; i++) {
      const edits = Array.from({ length: 10 }, (_, k) => ({ op: "insertBlock", after: first, block: { type: "paragraph", text: String.fromCharCode(65 + ((i * 10 + k) % 26)).repeat(90_000) } }));
      await B.w("apply", { edits }, "person", "big write " + i);
    }
    for (let i = 0; i < 12; i++) await B.w("apply", { edits: [{ op: "replace", at: { block: first, from: 0, to: 0 }, text: "n" }] }, "person", "small write " + i);
    await w.stop();
    const bs = withDb(B.d, snapshotRows) ?? [];
    f.eq(bs[0]?.tx, 5, "the journal budget (snapshotJournalBytes) snapshots at tx 5");
    if (bs[0]) f.eq(bs[1]?.tx, 5 + Math.ceil(LIMITS.snapshotReplayBytes / bs[0].bytes), "the replay budget (snapshotReplayBytes) sets the next snapshot");
    b = await w.start(); rebind(B);
    await B.r("view", {}, "budget document cold view");
    // ---- EngineMismatch (digest) and migrate.
    const C = await Doc.open(f, b, docId("mismatch"), { docx: L1() });
    try { await runWorkload(driver(C), 5, 20); } catch (e) { f.push("workload C: " + String(e).slice(0, 300)); }
    const hc = await C.head();
    await w.stop();
    const tampered = "0".repeat(64);
    withDb(C.d, (db) => kvSet(db, "identity", { ...kvGet(db, "identity"), digest: tampered }));
    b = await w.start(); rebind(C);
    const vm = await b.call("view", C.ctx(), {});
    f.check(vm.code === "EngineMismatch" && vm.details?.reason === "digest", "a journal that does not replay to its identity answers EngineMismatch (digest)", vm.describe());
    const hm = await b.call("head", C.ctx(), {});
    f.check(hm.ok && hm.value.tx === hc.tx && hm.value.digest === tampered, "head still answers from storage", hm.describe());
    await C.r("changesSince", { tx: 10 }, "changesSince in EngineMismatch");
    const am = await b.call("apply", C.ctx(), { requestId: 777, edits: [{ op: "format", at: { match: "Canal Wharf" }, add: [{ type: "strong" }] }] });
    f.check(am.code === "EngineMismatch", "a write in EngineMismatch answers EngineMismatch", am.describe());
    f.check((await b.call("migrate", C.ctx("person", "editor"), {})).code === "RoleForbidden", "an editor cannot migrate");
    const mg = await b.call("migrate", C.ctx("person", "manager"), {});
    const want = C.twin!.core.head().value;
    f.check(mg.ok && mg.value.migrated === true && mg.value.tx === hc.tx && mg.value.digest === want.digest && mg.value.previousDigest === tampered, "migrate replays with this engine and records the change", mg.describe());
    f.eq((await b.call("migrate", C.ctx("person", "manager"), {})).value?.migrated, false, "a second migrate changes nothing");
    await C.r("view", {}, "view after migrate");
    await C.w("apply", { edits: [{ op: "format", at: { match: "Canal Wharf" }, add: [{ type: "strong" }] }] }, "person", "writes continue after migrate");
    await w.stop();
    withDb(C.d, (db) => f.check((db.prepare("SELECT COUNT(*) AS n FROM migrations").get() as any).n === 1, "one migrations row"));
    b = await w.start(); rebind(C);
    from = w.logSize();
    await C.r("view", {}, "cold view after migrate");
    f.check((loads(w, C.d, from)[0] ?? "").startsWith("snapshot:"), "after migrate the cold open uses its snapshot", loads(w, C.d, from));
    await historyReads(C, 5, "migrated");
    // ---- EngineMismatch (release): a later engine's rows; migrate refuses (roll forward instead).
    const E = await Doc.open(f, b, docId("release"), { docx: L1() });
    for (const p of ["Canal Wharf", "Kingsway Distribution", "Consumer Prices"]) await E.w("apply", { edits: [{ op: "format", at: { match: p }, add: [{ type: "strong" }] }] }, "person", "E write");
    const he = await E.head();
    await w.stop();
    withDb(E.d, (db) => {
      kvSet(db, "identity", { ...kvGet(db, "identity"), release: "chiselkit-doc/p9" });
      const row = JSON.parse(new TextDecoder().decode(partsGet(db, "journal", he.tx)!));
      db.prepare("DELETE FROM parts WHERE kind = 'journal' AND key = ?").run(he.tx);
      db.prepare("INSERT INTO parts(kind, key, part, data) VALUES ('journal', ?, 0, ?)").run(he.tx, new TextEncoder().encode(JSON.stringify({ ...row, release: "chiselkit-doc/p9" })));
    });
    b = await w.start(); rebind(E);
    const ve = await b.call("view", E.ctx(), {});
    f.check(ve.code === "EngineMismatch" && ve.details?.reason === "release", "a later release's journal answers EngineMismatch (release)", ve.describe());
    const me = await b.call("migrate", E.ctx("system", "system"), {});
    f.check(me.code === "MigrationFailed", "migrate refuses a later release (MigrationFailed)", me.describe());
    f.check((await b.call("head", E.ctx(), {})).value?.tx === he.tx, "head answers and nothing was written");
  } finally {
    await w.stop();
  }
  return f;
}
