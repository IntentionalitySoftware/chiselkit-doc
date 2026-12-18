// P2 Word exchange cases (docs/contracts/p2.md §2–§3), one set per corpus file.
import { readFileSync } from "node:fs";
import { ACT, canon, check, ctx, eq, fail, ok, refused, resolveWithDocxkeun, sameEntriesExcept, sha, skeleton, type Case } from "../../gate/lib.ts";
import { annotationIds, census, escapeAttrGt, chars, paragraphs, part, rejectChars, relIds, revisionXml, zipEntries, REVISION_ELEMENTS } from "../lib2.ts";

const dir = new URL("../", import.meta.url);
export const expected = JSON.parse(readFileSync(new URL("expected.json", dir), "utf8")).files as Record<string, any>;
export const fixtures = JSON.parse(readFileSync(new URL("fixtures.json", dir), "utf8")).files as Record<string, any>;
const input = (id: string) => new Uint8Array(readFileSync(new URL("corpus/" + expected[id].file, dir)));

/** Outputs for the validator case and the Word batch: name → { bytes, source bytes }. */
export const outputs = new Map<string, { bytes: Uint8Array; source: string }>();
const keep = (name: string, bytes: Uint8Array, source: string) => outputs.set(name, { bytes, source });

const AGENT = ACT.agent.name!, AGENT2 = ACT.agent2.name!;
type Views = { accept: string[]; reject: string[] };
const views = (bytes: Uint8Array): Views => { const ps = paragraphs(escapeAttrGt(part(bytes, "word/document.xml"))); return { accept: ps.map((p) => p.accept), reject: ps.map((p) => p.reject) }; };
function sameViews(got: Views, want: Views, label: string) {
  eq(got.accept.length, want.accept.length, label + ": paragraph count");
  for (let i = 0; i < want.accept.length; i++) {
    if (got.accept[i] !== want.accept[i]) fail(label + ": accept-all text of paragraph " + i + " is " + JSON.stringify(got.accept[i].slice(0, 160)) + ", want " + JSON.stringify(want.accept[i].slice(0, 160)));
    if (got.reject[i] !== want.reject[i]) fail(label + ": reject-all text of paragraph " + i + " is " + JSON.stringify(got.reject[i].slice(0, 160)) + ", want " + JSON.stringify(want.reject[i].slice(0, 160)));
  }
}
async function open(api: any, bytes: Uint8Array, seed: string) {
  return ok<any>(await api.openDoc({ ctx: ctx("importer"), idSeed: seed, source: { kind: "docx", bytes } }), "openDoc " + seed);
}
function target(doc: any, text: string, nth: number | undefined, label: string) {
  const r = ok<any>(doc.find({ text, limit: 50 }), label + " find");
  if (nth === undefined) check(r.total === 1, label + ": find " + JSON.stringify(text) + " expected one match, got " + r.total);
  else check(r.total > nth, label + ": find " + JSON.stringify(text) + " has " + r.total + " matches, need occurrence " + nth);
  return r.matches[nth ?? 0];
}

// ---- package and XML checks (§3.1–3.4, 3.6) ------------------------------------------------
/** §3.1–3.3, 3.6 for an output against its source; `targets` are source paragraph indices that may change. */
function packageChecks(src: Uint8Array, out: Uint8Array, targets: number[], label: string, inserted?: number) {
  sameEntriesExcept(src, out, ["word/document.xml"], label);
  const sx = part(src, "word/document.xml"), ox = part(out, "word/document.xml");
  if (inserted !== undefined) {
    const op = paragraphs(ox);
    check(op.length === paragraphs(sx).length + 1, label + ": one paragraph added");
    const p = op[inserted];
    check(ox.slice(0, p.start) + ox.slice(p.end) === sx, label + ": removing the inserted paragraph gives the source XML byte for byte");
  } else {
    const a = skeleton(sx), b = skeleton(ox);
    check(a.frame === b.frame, label + ": XML outside paragraphs changed" + firstDiff(a.frame, b.frame));
    eq(b.paras.length, a.paras.length, label + ": paragraph count");
    for (let i = 0; i < a.paras.length; i++) if (!targets.includes(i) && a.paras[i] !== b.paras[i]) fail(label + ": paragraph " + i + " is not a target but its XML changed" + firstDiff(a.paras[i], b.paras[i]));
  }
  const r = relIds(out);
  for (const id of r.refs) check(r.defined.includes(id), label + ": relationship " + id + " is referenced but not defined");
  eq(annotationIds(ox), annotationIds(sx), label + ": comment, footnote and endnote anchors");
}
function firstDiff(a: string, b: string) {
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return " (at " + i + ": " + JSON.stringify(a.slice(Math.max(0, i - 40), i + 60)) + " → " + JSON.stringify(b.slice(Math.max(0, i - 40), i + 60)) + ")";
}
/** Every revision element of the source whose ID is not in `except` keeps its XML byte for byte. */
function revisionsKept(src: Uint8Array, out: Uint8Array, except: string[], label: string) {
  const a = revisionXml(part(src, "word/document.xml")), b = revisionXml(part(out, "word/document.xml"));
  for (const [id, x] of a) if (!except.includes(id)) check(b.get(id) === x, label + ": imported revision " + id + " changed or vanished");
  const ca = census(part(src, "word/document.xml")), cb = census(part(out, "word/document.xml"));
  for (const k of REVISION_ELEMENTS) if (k !== "w:ins" && k !== "w:del") eq(cb[k] ?? 0, ca[k] ?? 0, label + ": count of " + k);
}
/** §3.5: the core proposal's revisions: author, date, fresh IDs, inserted run properties. */
function proposalXml(src: Uint8Array, out: Uint8Array, ids: string[], author: string, time: string, rPr: string, label: string) {
  const srcIds = new Set(revisionXml(part(src, "word/document.xml")).keys());
  const all = revisionXml(part(out, "word/document.xml"));
  check(ids.length > 0, label + ": export reports no Word revision IDs for the proposal");
  let ins = 0, del = 0;
  for (const id of ids) {
    check(!srcIds.has(id), label + ": revision ID " + id + " reuses a source ID");
    const x = all.get(id);
    check(x, label + ": no w:ins/w:del with ID " + id);
    check(x.includes(' w:author="' + author + '"'), label + ": revision " + id + " author is not " + author);
    check(x.includes(' w:date="' + time + '"'), label + ": revision " + id + " date is not " + time);
    if (x.startsWith("<w:ins")) {
      ins++;
      for (const c of chars(x)) check(c.rPr === rPr, label + ": inserted text run properties " + JSON.stringify(c.rPr) + " differ from the replaced text's " + JSON.stringify(rPr));
    } else del++;
  }
  check(ins <= 1 && ins + del >= 1, label + ": a replacement is deletions of the old runs and at most one insertion");
}
/** Unchanged characters of each target paragraph keep their run properties. */
function formatKept(src: Uint8Array, out: Uint8Array, srcIdx: number, outIdx: number, label: string) {
  const a = rejectChars(paragraphs(part(src, "word/document.xml"))[srcIdx].xml), b = rejectChars(paragraphs(part(out, "word/document.xml"))[outIdx].xml);
  let s = 0;
  while (s < a.length && s < b.length && a[s].c === b[s].c) s++;
  let e = 0;
  while (e < a.length - s && e < b.length - s && a[a.length - 1 - e].c === b[b.length - 1 - e].c) e++;
  for (let i = 0; i < s; i++) check(a[i].rPr === b[i].rPr, label + ": run properties of unchanged character " + i + " (" + JSON.stringify(a[i].c) + ") changed");
  for (let i = 1; i <= e; i++) check(a[a.length - i].rPr === b[b.length - i].rPr, label + ": run properties of unchanged trailing character changed");
  if (s < a.length - e && b.length - e > s) for (let i = s; i < b.length - e; i++) if (!b[i].del) check(b[i].rPr === a[s].rPr, label + ": new text run properties differ from the replaced text's first character");
}

// ---- A: direct edit + proposal → tracked export ---------------------------------------------
type ARun = { out: Uint8Array; proposalIds: string[]; ok: boolean };
const aRuns = new Map<string, ARun>();
async function runA(api: any, id: string): Promise<ARun> {
  const e = expected[id].A, f = fixtures[id], src = input(id);
  const d = await open(api, src, "g2-" + id);
  const md = target(d, f.direct[0], f.nth?.direct, id + " direct");
  ok(d.apply({ ctx: ctx("person", 10), edits: [{ op: "replace", at: md.handle, text: f.direct[1] }] }), id + " direct apply");
  const mp = target(d, f.propose[0], f.nth?.propose, id + " propose");
  const pr = ok<any>(d.propose({ ctx: ctx("agent", 20), at: mp.handle, text: f.propose[1], reason: f.propose[2] }), id + " propose");
  const ex = ok<any>(await d.exportDocx({ mode: "tracked" }), id + " tracked export");
  check(!ex.untouched, id + ": an edited export reported untouched");
  const ids = ex.revisions[pr.proposal] ?? [];
  const r: ARun = { out: ex.bytes, proposalIds: ids, ok: false };
  aRuns.set(id, r);
  keep("A-" + id, ex.bytes, "corpus:" + id);
  return r;
}
async function caseA(api: any, id: string) {
  const e = expected[id].A, f = fixtures[id], src = input(id);
  const r = await runA(api, id);
  const out = r.out;
  packageChecks(src, out, e.targets, id + " A");
  sameViews(views(out), e.views, id + " A");
  proposalXml(src, out, r.proposalIds, AGENT, ctx("agent", 20).time, e.propose.rPr, id + " A proposal");
  revisionsKept(src, out, [], id + " A");
  formatKept(src, out, e.direct.paragraph, e.direct.paragraph, id + " A direct");
  formatKept(src, out, e.propose.paragraph, e.propose.paragraph, id + " A proposal paragraph");
  // core path: re-import, accept / reject the proposal, export
  for (const decision of ["accept", "reject"] as const) {
    const d = await open(api, out, "g2-" + id + "-" + decision);
    const ps = ok<any>(d.proposals({ status: "pending" }), "proposals").proposals;
    const mine = ps.filter((p: any) => canon([...p.revisions].sort()) === canon([...r.proposalIds].sort()));
    check(mine.length === 1, id + " A " + decision + ": the re-imported export has " + mine.length + " proposals with the exported revision IDs");
    eq([mine[0].author, mine[0].oldText, mine[0].newText], [AGENT, f.propose[0], f.propose[1]], id + " A re-imported proposal");
    ok(d[decision]({ ctx: ctx("reviewer", 30), proposal: mine[0].id }), id + " A core " + decision);
    const x = ok<any>(await d.exportDocx({ mode: "tracked" }), id + " A core " + decision + " export").bytes;
    const want = decision === "accept" ? { accept: e.views.accept, reject: e.acceptedOnlyOurs } : { accept: e.rejectedOursAccept, reject: e.rejectedOurs };
    sameViews(views(x), want, id + " A core " + decision);
    packageChecks(out, x, [e.propose.paragraph], id + " A core " + decision);
    revisionsKept(out, x, r.proposalIds, id + " A core " + decision);
    for (const rid of r.proposalIds) check(!revisionXml(part(x, "word/document.xml")).has(rid), id + " A core " + decision + ": revision " + rid + " still present");
    keep("A-" + id + "-core-" + decision, x, "A-" + id);
    // independent resolver
    const y = await resolveWithDocxkeun(out, decision, { author: AGENT });
    sameViews(views(y), want, id + " A docxkeun " + decision);
  }
  r.ok = true;
}

// ---- B: decisions on imported revisions ------------------------------------------------------
async function caseB(api: any, id: string) {
  const e = expected[id].B, f = fixtures[id], src = input(id);
  const d = await open(api, src, "g2b-" + id);
  const ps = ok<any>(d.proposals({ status: "pending" }), "proposals").proposals;
  let t = 40;
  for (const dc of f.decide) {
    const mine = ps.filter((p: any) => p.revisions.some((x: string) => dc.ids.includes(x)));
    eq(mine.flatMap((p: any) => p.revisions).sort(), [...dc.ids].sort(), id + " B: imported proposals holding revisions " + dc.ids.join(","));
    for (const p of mine) ok(d[dc.decision]({ ctx: ctx("reviewer", t++), proposal: p.id }), id + " B " + dc.decision + " " + p.id);
  }
  const out = ok<any>(await d.exportDocx({ mode: "tracked" }), id + " B export").bytes;
  keep("B-" + id, out, "corpus:" + id);
  const sx = part(src, "word/document.xml");
  const targets = paragraphs(sx).map((p, i) => (e.decided.some((rid: string) => new RegExp('<w:(?:ins|del)\\b[^>]*\\sw:id="' + rid + '"').test(p.xml)) ? i : -1)).filter((i) => i >= 0);
  packageChecks(src, out, targets, id + " B");
  sameViews(views(out), e.views, id + " B");
  revisionsKept(src, out, e.decided, id + " B");
  const left = revisionXml(part(out, "word/document.xml"));
  for (const rid of e.decided) check(!left.has(rid), id + " B: decided revision " + rid + " still present");
}

// ---- C: second save (A's export → re-import → edit → export) --------------------------------
async function caseC(api: any, id: string) {
  const e = expected[id], f = fixtures[id];
  const a = aRuns.get(id) ?? (await runA(api, id));
  const first = a.out;
  const d = await open(api, first, "g2c-" + id);
  // §3.7: same accepted text and open proposals (ours imported back)
  const ps = ok<any>(d.proposals({ status: "pending" }), "proposals").proposals;
  check(ps.some((p: any) => p.author === AGENT && p.oldText === f.propose[0] && p.newText === f.propose[1]), id + " C: the first save's proposal is not an open imported proposal");
  const orig = await open(api, input(id), "g2c0-" + id);
  eq(ps.length, ok<any>(orig.proposals({ status: "pending" }), "proposals").proposals.length + 1, id + " C: open proposals after re-import");
  let t = 50;
  if (f.second.direct) {
    const m = target(d, f.second.direct[0], f.nth?.["second.direct"], id + " C direct");
    ok(d.apply({ ctx: ctx("person", t++), edits: [{ op: "replace", at: m.handle, text: f.second.direct[1] }] }), id + " C direct apply");
  }
  let pid: string | null = null;
  if (f.second.propose) {
    const m = target(d, f.second.propose[0], f.nth?.["second.propose"], id + " C propose");
    pid = ok<any>(d.propose({ ctx: ctx("agent2", 60), at: m.handle, text: f.second.propose[1], reason: f.second.propose[2] }), id + " C propose").proposal;
  }
  const ex = ok<any>(await d.exportDocx({ mode: "tracked" }), id + " C export");
  const out = ex.bytes;
  keep("C-" + id, out, "A-" + id);
  packageChecks(first, out, e.C.targets, id + " C");
  sameViews(views(out), e.C.views, id + " C");
  revisionsKept(first, out, [], id + " C");
  if (pid) {
    const rp = paragraphs(part(first, "word/document.xml"))[e.C.propose.paragraph];
    const cs = rejectChars(rp.xml), k = cs.map((c) => c.c).join("").indexOf(f.second.propose[0]);
    proposalXml(first, out, ex.revisions[pid] ?? [], AGENT2, ctx("agent2", 60).time, cs[k].rPr, id + " C proposal");
    const y = await resolveWithDocxkeun(out, "accept", { author: AGENT2 });
    const want = e.C.views.accept;
    eq(views(y).accept, want, id + " C docxkeun accept: accept-all text");
  }
  for (const i of e.C.targets) formatKept(first, out, i, i, id + " C paragraph " + i);
}

// ---- D: insert a paragraph -------------------------------------------------------------------
async function caseD(api: any, id: string) {
  const e = expected[id].D, src = input(id);
  const d = await open(api, src, "g2d-" + id);
  const m = target(d, fixtures[id].structure.after, undefined, id + " D anchor");
  ok(d.apply({ ctx: ctx("person", 70), edits: [{ op: "insertBlock", after: m.block, block: { type: "paragraph", text: e.text } }] }), id + " D insert");
  const out = ok<any>(await d.exportDocx({ mode: "tracked" }), id + " D export").bytes;
  keep("D-" + id, out, "corpus:" + id);
  packageChecks(src, out, [], id + " D", e.after + 1);
  const v = views(out), v0 = expected[id].views;
  eq(v.accept[e.after + 1], e.text, id + " D: inserted paragraph text");
  eq(v.reject[e.after + 1], e.text, id + " D: inserted paragraph is direct, not tracked");
}

// ---- E: clean export (§3.8) ------------------------------------------------------------------
async function caseE(api: any, id: string) {
  const e = expected[id], src = input(id);
  const d = await open(api, src, "g2e-" + id);
  check(typeof d.capabilities === "function", "capabilities() is missing");
  const preserved = Object.values(ok<any>(d.capabilities({}), id + " capabilities").revisions.preserved).some((n) => (n as number) > 0);
  if (e.nonTextRevisions) check(preserved, id + " E: moves, property changes or paragraph-mark revisions are not reported as preserved");
  const r = await d.exportDocx({ mode: "clean" });
  if (preserved) {
    const det = refused(r, "ExportUnsupported", id + " E clean export with preserved revisions");
    eq(det.reason, "preservedRevisions", id + " E: refusal reason");
    check(Array.isArray(det.blocks) && det.blocks.length > 0, id + " E: refusal names the blocks");
    return;
  }
  const out = ok<any>(r, id + " E clean export").bytes;
  keep("E-" + id, out, "corpus:" + id);
  eq(census(part(out, "word/document.xml")), {}, id + " E: revision elements in a clean export");
  sameViews(views(out), { accept: e.views.reject, reject: e.views.reject }, id + " E");
  const targets = paragraphs(part(src, "word/document.xml")).map((p, i) => (p.revisions.length ? i : -1)).filter((i) => i >= 0);
  packageChecks(src, out, targets, id + " E");
}

// ---- X: capability report (§2) ---------------------------------------------------------------
async function caseX(api: any, id: string) {
  const e = expected[id], src = input(id);
  const d = await open(api, src, "g2x-" + id);
  check(typeof d.capabilities === "function", "capabilities() is missing");
  const c = ok<any>(d.capabilities({}), id + " capabilities");
  eq(c.source, "docx", id + " X source");
  const b = c.blocks;
  check(b.textblocks === b.editable + b.locked, id + " X: textblocks = editable + locked");
  for (const r of c.regions) {
    check(["editable", "preserved"].includes(r.status), id + " X: region status " + r.status);
    check((r.status === "editable") === ["paragraph", "heading", "tableCell"].includes(r.kind), id + " X: region " + r.kind + " status " + r.status);
    check(/^(paragraph|heading|tableCell|locked:.+|opaque:.+|inline:.+|part:.+)$/.test(r.kind), id + " X: region kind " + r.kind);
    check(Number.isInteger(r.count) && r.count > 0, id + " X: region count");
    if (r.blocks) check(r.blocks.length <= Math.min(20, r.count), id + " X: region block list");
  }
  const sum = (re: RegExp) => c.regions.filter((r: any) => re.test(r.kind)).reduce((n: number, r: any) => n + r.count, 0);
  eq(sum(/^(paragraph|heading|tableCell)$/), b.editable, id + " X: editable regions add up");
  eq(sum(/^locked:/), b.locked, id + " X: locked regions add up");
  eq(sum(/^opaque:/), b.opaque, id + " X: opaque regions add up");
  const kinds = new Set(c.regions.map((r: any) => r.kind));
  for (const [rel, kind] of [["header", "part:header"], ["footer", "part:footer"], ["footnotes", "part:footnotes"], ["endnotes", "part:endnotes"], ["comments", "part:comments"]]) if (e.relTypes.includes(rel)) check(kinds.has(kind), id + " X: no " + kind + " region");
  // every body revision element counted once (§2)
  const xml = part(src, "word/document.xml");
  const pending = ok<any>(d.proposals({ status: "pending" }), "proposals").proposals;
  eq(c.revisions.proposals, pending.length, id + " X: proposals");
  eq([...c.revisions.revisionIds].sort(), pending.flatMap((p: any) => p.revisions).sort(), id + " X: proposal revision IDs");
  const taken = new Set<string>(c.revisions.revisionIds);
  const inProposals: Record<string, number> = {};
  for (const n of REVISION_ELEMENTS) for (const m of xml.matchAll(new RegExp("<" + n + '(?=[\\s>/])[^>]*?\\sw:id="([^"]*)"', "g"))) if (taken.has(m[1])) inProposals[n] = (inProposals[n] ?? 0) + 1;
  for (const n of REVISION_ELEMENTS) eq((c.revisions.preserved[n] ?? 0) + (inProposals[n] ?? 0), e.census[n] ?? 0, id + " X: " + n + " counted once");
  eq(c.notes, e.notes, id + " X: notes");
  eq(c.comments, e.comments, id + " X: comments");
  ok(d.verifyIntegrity({}), id + " X integrity");
}

export const cases: Case[] = Object.keys(expected).flatMap((id) => {
  const f = fixtures[id];
  const list: Case[] = [
    { id: "X-" + id, section: "capabilities", title: id + " capability report", run: (api) => caseX(api, id) },
    { id: "A-" + id, section: "exchange", title: id + " direct edit + proposal, accept/reject (core + docxkeun)", run: (api) => caseA(api, id) },
  ];
  if (f.decide) list.push({ id: "B-" + id, section: "exchange", title: id + " decide imported revisions " + f.decide.map((x: any) => x.decision + " " + x.ids.join(",")).join("; "), run: (api) => caseB(api, id) });
  if (f.second) list.push({ id: "C-" + id, section: "second save", title: id + " export → re-import → edit → export", run: (api) => caseC(api, id) });
  if (f.structure) list.push({ id: "D-" + id, section: "exchange", title: id + " insert a paragraph", run: (api) => caseD(api, id) });
  list.push({ id: "E-" + id, section: "clean", title: id + " clean export (refused as preservedRevisions when revisions are preserved" + (expected[id].nonTextRevisions ? ", required here" : "") + ")", run: (api) => caseE(api, id) });
  return list;
});
