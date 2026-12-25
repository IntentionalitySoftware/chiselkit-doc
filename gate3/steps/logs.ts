// logs (p3 §11): no user content in anything the Worker or workerd prints, on any path.
import { Failures, OUT, Workerd, ctx, docId, stage, type Bridge } from "../lib3.ts";
import { HOSTC, L1, utf8, dbOf, kvGet, kvSet } from "./common.ts";

const M = "QZLOG";
const MARKERS = [M + "TEXT", M + "PROPOSAL", M + "REASON", M + "ACTORID", M + "LABEL", M + "UPLOAD", M + "MATCH", M + "FILE"];

async function paths(b: Bridge, w: Workerd, dir: string, withHost: boolean, fd: string): Promise<string[]> {
  const notes: string[] = [];
  const actor = { kind: "agent", id: M + "ACTORID", label: M + "LABEL" };
  const c = (d: string, role = "editor", over = {}) => ctx(d, "agent", role, { actor, ...over });
  const person = (d: string) => c(d, "editor", { actor: { ...actor, kind: "person" } });
  const md = "# " + M + "UPLOAD heading\n\nThe " + M + "UPLOAD paragraph explains the service.\n\n![" + M + "FILE](" + M + "FILE.png)\n";
  const d = docId("logs");
  const calls: [string, unknown[]][] = [
    ["open", [c(d), { format: "markdown", bytes: utf8(md) }]],
    ["apply", [c(d), { requestId: 1, edits: [{ op: "replace", at: { match: "service" }, text: M + "TEXT" }] }]],
    ["propose", [c(d), { requestId: 2, at: { match: M + "TEXT" }, text: M + "PROPOSAL", reason: M + "REASON" }]],
    ["propose", [c(d), { requestId: 3, at: { match: M + "MATCH" }, text: M + "PROPOSAL" }]],
    ["propose", [c(d), { requestId: 4, at: { match: "paragraph" }, text: M + "PROPOSAL".repeat(20000) }]],
    ["apply", [c(d), { requestId: 5, edits: [{ op: "bogus", text: M + "TEXT" }] }]],
    ["apply", [c(d), { requestId: 1, edits: [{ op: "replace", at: { match: "explains" }, text: M + "TEXT" }] }]],
    ["find", [c(d), { text: M + "TEXT" }]], ["read", [c(d), { block: M + "MATCH" }]], ["view", [c(d), {}]], ["describe", [c(d), {}]],
    ["proposals", [c(d), {}]], ["traceInstance", [c(d), { block: M + "MATCH" }]], ["export", [c(d), { format: "markdown", allowLossy: true }]],
    ["export", [c(d), { format: "docx", mode: "tracked" }]], ["changesSince", [c(d), { tx: 0 }]], ["lastEdited", [c(d), { block: M + "MATCH" }]],
    ["apply", [c(d, "viewer"), { requestId: 6, edits: [] }]], ["view", [c(d, "editor", { organization: M + "TEXT" }), {}]], ["view", [{ ...c(d), extra: M + "TEXT" }, {}]],
    ["view", [c(d), { [M + "TEXT"]: 1 }]], ["apply", [c(d), { requestId: 7, edits: [{ op: "replace", at: { match: "heading" }, text: M + "TEXT".repeat(120000) }] }]],
    ["open", [c(docId("bad")), { format: "docx", bytes: utf8(M + "UPLOAD not a zip") }]], ["open", [c(docId("bad")), { format: "markdown", bytes: new Uint8Array([0xff, ...utf8(M + "UPLOAD")]) }]],
    ["fork", [c(d), { requestId: 8, target: c(docId("fk")) }]],
  ];
  for (const [m, args] of calls) await b.raw(m, args);
  if (withHost) {
    for (const m of ["apply", "propose", "view"]) await b.raw(m, [c(docId("fault-" + m)), {}]);
    await b.raw("open", [c(fd), { format: "docx", bytes: L1() }]);
    await b.raw("apply", [person(fd), { requestId: 1, edits: [{ op: "replace", at: { match: "Canal Wharf" }, text: M + "TEXT" }] }]);
    await b.raw("propose", [c(fd), { requestId: 2, at: { match: "Kingsway" }, text: M + "PROPOSAL", reason: M + "REASON" }]);
    await b.raw("view", [c(fd), {}]);
    await b.raw("apply", [person(fd), { requestId: 3, edits: [{ op: "replace", at: { match: "Canal" }, text: M + "TEXT" }] }]);
  }
  // EngineMismatch on a marker document, then destroy.
  await w.stop();
  const db = dbOf(dir, d);
  if (db) { kvSet(db, "identity", { ...kvGet(db, "identity"), digest: "0".repeat(64) }); db.close(); } else notes.push("logs: marker document not found on disk");
  const b2 = await w.start();
  for (const m of ["view", "apply", "migrate", "destroy", "view"]) await b2.raw(m, [c(d, m === "migrate" ? "manager" : "editor"), m === "apply" ? { requestId: 9, edits: [{ op: "replace", at: { match: M + "TEXT" }, text: M + "TEXT2" }] } : {}]);
  await b2.fetchDefault("POST", "/" + M + "TEXT");
  return notes;
}

export async function logs(): Promise<Failures> {
  const f = new Failures();
  for (const withHost of [true, false]) {
    const faultDoc = docId("fault");
    const host = withHost ? { ...HOSTC, faults: [{ document: faultDoc, method: "apply", at: "core" }, { document: faultDoc, method: "propose", at: "overload" }, { document: faultDoc, method: "view", at: "abort" }, { document: faultDoc, method: "apply", at: "core", times: 3 }] } : undefined;
    const dir = stage(OUT + "logs-" + (withHost ? "host" : "plain") + "/", host === undefined ? {} : { host });
    const w = new Workerd(dir);
    const b = await w.start();
    try { f.push(...(await paths(b, w, dir, withHost, faultDoc))); } finally { await w.stop(); }
    const text = w.logText();
    for (const m of MARKERS) f.check(!text.includes(m), (withHost ? "with HOST" : "without HOST") + ": the workerd output never contains " + m, text.split("\n").filter((l) => l.includes(m)).slice(0, 3).join(" | ").slice(0, 400));
    for (const s of ["Dana Ortiz", "usr_dana", "Fenwick", "Marlowe"]) f.check(!text.includes(s), (withHost ? "with HOST" : "without HOST") + ": no " + s + " in the output");
    const p3 = text.split("\n").filter((l) => l.includes("P3 "));
    if (!withHost) f.eq(p3, [], "without HOST the Worker prints nothing of its own");
    else f.check(p3.every((l) => /P3 (LOAD doc_[0-9a-f]{32} (create|open|fork|snapshot:\d+|replay|migrate)|FAULT (beforeCommit|afterCommit))\s*$/.test(l)), "with HOST the Worker prints only LOAD and FAULT lines", p3.filter((l) => !/P3 (LOAD|FAULT)/.test(l)).slice(0, 3));
  }
  return f;
}
