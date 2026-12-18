// P2b cases (docs/contracts/p2.md §8): editing paragraphs whose paragraph mark carries a tracked change.
import { readFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { ACT, canon, check, ctx, eq, fail, ok, refused, resolveWithDocxkeun, sameEntriesExcept, skeleton, type Case } from "../../gate/lib.ts";
import { annotationIds, census, chars, escapeAttrGt, paragraphs, part, rejectChars, relIds, revisionXml } from "../../gate2/lib2.ts";
import { lockFeatures, markOf } from "../lib2b.ts";

const dir = new URL("../", import.meta.url);
const X = JSON.parse(readFileSync(new URL("expected.json", dir), "utf8"));
const F = JSON.parse(readFileSync(new URL("fixtures.json", dir), "utf8")).files as Record<string, any>;
const manifest = JSON.parse(readFileSync(new URL("../gate2/corpus/manifest.json", dir), "utf8")).files as any[];
const corpus = (id: string) => new Uint8Array(readFileSync(new URL("../gate2/corpus/" + manifest.find((m) => m.id === id).file, dir)));
const AGENT = ACT.agent.name!, AGENT2 = ACT.agent2.name!;
const KNOWN_LOCKS = new Set(["moveRevision", "formatRevision", "revisionObject", "nestedRevision", "openField"]);

/** Outputs for V2: name → bytes and the bytes of the file they were made from. */
const outputs = new Map<string, { bytes: Uint8Array; source: Uint8Array }>();
type Views = { accept: string[]; reject: string[] };
const xmlOf = (b: Uint8Array) => escapeAttrGt(part(b, "word/document.xml"));
const views = (b: Uint8Array): Views => { const ps = paragraphs(xmlOf(b)); return { accept: ps.map((p) => p.accept), reject: ps.map((p) => p.reject) }; };
function sameViews(got: Views, want: Views, label: string) {
  eq(got.accept.length, want.accept.length, label + ": paragraph count");
  for (let i = 0; i < want.accept.length; i++) {
    if (got.accept[i] !== want.accept[i]) fail(label + ": accept-all text of paragraph " + i + " is " + JSON.stringify(got.accept[i].slice(0, 160)) + ", want " + JSON.stringify(want.accept[i].slice(0, 160)));
    if (got.reject[i] !== want.reject[i]) fail(label + ": reject-all text of paragraph " + i + " is " + JSON.stringify(got.reject[i].slice(0, 160)) + ", want " + JSON.stringify(want.reject[i].slice(0, 160)));
  }
}
const open = async (api: any, bytes: Uint8Array, seed: string) => ok<any>(await api.openDoc({ ctx: ctx("importer"), idSeed: seed, source: { kind: "docx", bytes } }), "openDoc " + seed);
function target(doc: any, text: string, nth: number | undefined, label: string) {
  const r = ok<any>(doc.find({ text, limit: 50 }), label + " find");
  if (nth === undefined) check(r.total === 1, label + ": find " + JSON.stringify(text) + " expected one match, got " + r.total);
  else check(r.total > nth, label + ": find " + JSON.stringify(text) + " has " + r.total + " matches");
  return r.matches[nth ?? 0];
}
function firstDiff(a: string, b: string) {
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return " (at " + i + ": " + JSON.stringify(a.slice(Math.max(0, i - 40), i + 60)) + " → " + JSON.stringify(b.slice(Math.max(0, i - 40), i + 60)) + ")";
}
function packageChecks(src: Uint8Array, out: Uint8Array, targets: number[], label: string, inserted?: number) {
  sameEntriesExcept(src, out, ["word/document.xml"], label);
  const sx = part(src, "word/document.xml"), ox = part(out, "word/document.xml");
  if (inserted !== undefined) {
    const p = paragraphs(ox)[inserted];
    check(paragraphs(ox).length === paragraphs(sx).length + 1, label + ": one paragraph added");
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
function revisionsKept(src: Uint8Array, out: Uint8Array, except: string[], label: string) {
  const a = revisionXml(part(src, "word/document.xml")), b = revisionXml(part(out, "word/document.xml"));
  for (const [id, x] of a) if (!except.includes(id)) check(b.get(id) === x, label + ": revision " + id + " changed or vanished");
}
function markKept(out: Uint8Array, e: any, label: string) {
  const ps = paragraphs(part(out, "word/document.xml"));
  const p = ps.find((x) => markOf(x.xml)?.id === e.mark.id);
  check(p, label + ": the paragraph-mark revision " + e.mark.id + " is gone");
  eq(markOf(p.xml)!.xml, e.mark.xml, label + ": paragraph-mark revision XML");
  eq(ps.filter((x) => markOf(x.xml)?.id === e.mark.id).length, 1, label + ": paragraph-mark revision " + e.mark.id + " appears once");
}
function proposalXml(src: Uint8Array, out: Uint8Array, ids: string[], author: string, time: string, rPr: string, label: string) {
  const srcIds = new Set(revisionXml(part(src, "word/document.xml")).keys());
  const all = revisionXml(part(out, "word/document.xml"));
  check(ids.length > 0, label + ": export reports no Word revision IDs for the proposal");
  let ins = 0;
  for (const id of ids) {
    check(!srcIds.has(id), label + ": revision ID " + id + " reuses a source ID");
    const x = all.get(id);
    check(x, label + ": no w:ins/w:del with ID " + id);
    check(x.includes(' w:author="' + author + '"') && x.includes(' w:date="' + time + '"'), label + ": revision " + id + " author or date");
    if (x.startsWith("<w:ins")) { ins++; for (const c of chars(x)) check(c.rPr === rPr, label + ": inserted text run properties differ from the replaced text's"); }
  }
  check(ins <= 1, label + ": more than one insertion");
}
function formatKept(src: Uint8Array, out: Uint8Array, i: number, label: string) {
  const a = rejectChars(paragraphs(part(src, "word/document.xml"))[i].xml), b = rejectChars(paragraphs(part(out, "word/document.xml"))[i].xml);
  let s = 0;
  while (s < a.length && s < b.length && a[s].c === b[s].c) s++;
  let e = 0;
  while (e < a.length - s && e < b.length - s && a[a.length - 1 - e].c === b[b.length - 1 - e].c) e++;
  for (let k = 0; k < s; k++) check(a[k].rPr === b[k].rPr, label + ": unchanged character " + k + " changed formatting");
  for (let k = 1; k <= e; k++) check(a[a.length - k].rPr === b[b.length - k].rPr, label + ": unchanged trailing character changed formatting");
}
const mine = (ps: any[], ids: string[]) => ps.filter((p: any) => canon([...p.revisions].sort()) === canon([...ids].sort()));

// ---- T: direct edit + proposal in a tracked-mark paragraph --------------------------------------
const tRuns = new Map<string, { out: Uint8Array; ids: string[] }>();
async function runT(api: any, id: string) {
  const f = F[id], src = corpus(id);
  const d = await open(api, src, "g2b-" + id);
  const md = target(d, f.direct[0], f.nth?.direct, id + " direct");
  ok(d.apply({ ctx: ctx("person", 10), edits: [{ op: "replace", at: md.handle, text: f.direct[1] }] }), id + " direct apply");
  const mp = target(d, f.propose[0], f.nth?.propose, id + " propose");
  const pr = ok<any>(d.propose({ ctx: ctx("agent", 20), at: mp.handle, text: f.propose[1], reason: f.propose[2] }), id + " propose");
  const ex = ok<any>(await d.exportDocx({ mode: "tracked" }), id + " tracked export");
  const r = { out: ex.bytes as Uint8Array, ids: (ex.revisions[pr.proposal] ?? []) as string[] };
  tRuns.set(id, r);
  outputs.set("T-" + id, { bytes: r.out, source: src });
  return r;
}
async function caseT(api: any, id: string) {
  const e = X.files[id], f = F[id], src = corpus(id);
  const { out, ids } = await runT(api, id);
  packageChecks(src, out, e.A.targets, id + " T");
  sameViews(views(out), e.A.views, id + " T");
  proposalXml(src, out, ids, AGENT, ctx("agent", 20).time, e.A.rPr, id + " T proposal");
  revisionsKept(src, out, [], id + " T");
  markKept(out, e, id + " T");
  for (const i of e.A.targets) formatKept(src, out, i, id + " T paragraph " + i);
  for (const decision of ["accept", "reject"] as const) {
    const want = decision === "accept" ? e.A.acceptOurs : e.A.rejectOurs;
    const d = await open(api, out, "g2b-" + id + "-" + decision);
    const m = mine(ok<any>(d.proposals({ status: "pending" }), "proposals").proposals, ids);
    check(m.length === 1, id + " T " + decision + ": re-imported export has " + m.length + " proposals with the exported IDs");
    ok(d[decision]({ ctx: ctx("reviewer", 30), proposal: m[0].id }), id + " T core " + decision);
    const x = ok<any>(await d.exportDocx({ mode: "tracked" }), id + " T core " + decision + " export").bytes;
    outputs.set("T-" + id + "-core-" + decision, { bytes: x, source: out });
    sameViews(views(x), want, id + " T core " + decision);
    packageChecks(out, x, [e.A.propose], id + " T core " + decision);
    revisionsKept(out, x, ids, id + " T core " + decision);
    markKept(x, e, id + " T core " + decision);
    sameViews(views(await resolveWithDocxkeun(out, decision, { author: AGENT })), want, id + " T docxkeun " + decision);
  }
  // The old mark revision stays independently decidable: resolve it alone, then decide Doc's proposal in the core.
  for (const decision of ["accept", "reject"] as const) {
    const md = e.markDecided[decision];
    const y = await resolveWithDocxkeun(out, decision, { ids: [e.mark.id] });
    sameViews(views(y), md.views, id + " T mark " + e.mark.id + " " + decision + " (docxkeun)");
    check(!paragraphs(xmlOf(y)).some((p) => markOf(p.xml)?.id === e.mark.id), id + " T: mark revision still present after the resolver decided it");
    const d = await open(api, y, "g2b-" + id + "-m" + decision);
    const m = ok<any>(d.proposals({ status: "pending" }), "proposals").proposals.filter((p: any) => p.author === AGENT && p.oldText === f.propose[0] && p.newText === f.propose[1]);
    // Amendment 2b-A1: when the resolver's join pulls an out-of-scope feature into the paragraph, the core
    // locks it (§8.5) and the proposal is decided by the other reader instead.
    const joined = paragraphs(xmlOf(y)).find((p) => p.reject.includes(f.direct[1]))!;
    if (lockFeatures(joined.xml).size) {
      check(m.length === 0, id + " T mark " + decision + ": the joined paragraph has a locked feature but Doc still offers its proposal");
      const blk = ok<any>(d.find({ text: f.direct[1] }), "find").matches[0];
      check(blk && ok<any>(d.view({}), "view").blocks.some((b: any) => b.id === blk.block && b.attrs.locked), id + " T mark " + decision + ": joined paragraph is not reported locked");
      sameViews(views(await resolveWithDocxkeun(y, "accept", { author: AGENT })), md.oursAccepted, id + " T mark " + decision + " then docxkeun accept");
      continue;
    }
    check(m.length === 1, id + " T mark " + decision + ": Doc's proposal is not an open proposal after the mark was decided");
    ok(d.accept({ ctx: ctx("reviewer", 40), proposal: m[0].id }), id + " T mark " + decision + " then core accept");
    const z = ok<any>(await d.exportDocx({ mode: "tracked" }), id + " T mark " + decision + " export").bytes;
    sameViews(views(z), md.oursAccepted, id + " T mark " + decision + " then core accept");
  }
}

// ---- S: second save ---------------------------------------------------------------------------
async function caseS(api: any, id: string) {
  const e = X.files[id], f = F[id];
  const first = (tRuns.get(id) ?? (await runT(api, id))).out;
  const d = await open(api, first, "g2b-s-" + id);
  const ps = ok<any>(d.proposals({ status: "pending" }), "proposals").proposals;
  check(ps.some((p: any) => p.author === AGENT && p.oldText === f.propose[0] && p.newText === f.propose[1]), id + " S: the first save's proposal is not an open imported proposal");
  eq(ps.length, ok<any>((await open(api, corpus(id), "g2b-s0-" + id)).proposals({ status: "pending" }), "p").proposals.length + 1, id + " S: open proposals after re-import");
  const md = target(d, f.second.direct[0], f.nth?.["second.direct"], id + " S direct");
  ok(d.apply({ ctx: ctx("person", 50), edits: [{ op: "replace", at: md.handle, text: f.second.direct[1] }] }), id + " S direct apply");
  const mp = target(d, f.second.propose[0], f.nth?.["second.propose"], id + " S propose");
  const pid = ok<any>(d.propose({ ctx: ctx("agent2", 60), at: mp.handle, text: f.second.propose[1], reason: f.second.propose[2] }), id + " S propose").proposal;
  const ex = ok<any>(await d.exportDocx({ mode: "tracked" }), id + " S export");
  const out = ex.bytes as Uint8Array;
  outputs.set("S-" + id, { bytes: out, source: first });
  packageChecks(first, out, e.C.targets, id + " S");
  sameViews(views(out), e.C.views, id + " S");
  revisionsKept(first, out, [], id + " S");
  markKept(out, e, id + " S");
  const fp = paragraphs(part(first, "word/document.xml"))[e.C.propose];
  const cs = rejectChars(fp.xml), k = cs.map((c) => c.c).join("").indexOf(f.second.propose[0]);
  proposalXml(first, out, ex.revisions[pid] ?? [], AGENT2, ctx("agent2", 60).time, cs[k].rPr, id + " S proposal");
  for (const i of e.C.targets) formatKept(first, out, i, id + " S paragraph " + i);
  eq(views(await resolveWithDocxkeun(out, "accept", { author: AGENT2 })).accept, e.C.views.accept, id + " S docxkeun accept: accept-all text");
  const j = await resolveWithDocxkeun(out, e.mark.joins, { ids: [e.mark.id] });
  eq(paragraphs(xmlOf(j)).length, e.C.views.accept.length - 1, id + " S: deciding the mark revision on the second save joins two paragraphs");
}

// ---- M: lock report ----------------------------------------------------------------------------
async function caseM(api: any, id: string) {
  const d = await open(api, corpus(id), "g2b-m-" + id);
  const c = ok<any>(d.capabilities({}), id + " capabilities");
  const b = X.locks[id];
  let locked = 0;
  for (const r of c.regions.filter((r: any) => r.kind.startsWith("locked:"))) {
    const why = r.kind.slice(7);
    check(why !== "paragraphMarkRevision", id + " M: " + r.count + " paragraphs still locked for a tracked paragraph mark");
    check(KNOWN_LOCKS.has(why), id + " M: unexpected lock reason " + why);
    check(r.count <= (b.byReason[why] ?? 0), id + " M: " + r.count + " paragraphs locked as " + why + ", but only " + (b.byReason[why] ?? 0) + " show it");
    locked += r.count;
  }
  check(locked <= b.any, id + " M: " + locked + " locked paragraphs, at most " + b.any + " have an out-of-scope feature");
  eq(c.blocks.locked, locked, id + " M: locked count");
}

// ---- J: refusals and neighbours ----------------------------------------------------------------
const one = (d: any, t: string, i = 0) => { const r = ok<any>(d.find({ text: t }), "find " + t); check(r.total > i, "find " + JSON.stringify(t)); return r.matches[i]; };
async function expectLocked(api: any, id: string, edit: (d: any) => any, label: string) {
  const d = await open(api, corpus(id), "g2b-j-" + id);
  const det = refused(edit(d), "UnsupportedRange", label);
  check(det.block, label + ": refusal names the block");
  return det;
}
const jcases: Case[] = [
  { id: "J1", section: "refusals", title: "K4 joining a tracked-mark paragraph with the next is UnsupportedRange (paragraphMarkRevision)", run: async (api) => {
    const det = await expectLocked(api, "K4", (d) => d.apply({ ctx: ctx("person", 1), edits: [{ op: "joinBlocks", block: one(d, "The fee is a fixed").block }] }), "join");
    eq(det.reason, "paragraphMarkRevision", "refusal reason");
  } },
  { id: "J2", section: "refusals", title: "K4 joining the paragraph before a tracked-mark paragraph is UnsupportedRange", run: async (api) => {
    await expectLocked(api, "K4", (d) => d.apply({ ctx: ctx("person", 1), edits: [{ op: "joinBlocks", block: one(d, "Fees").block }] }), "join previous");
  } },
  { id: "J3", section: "refusals", title: "K4 splitting a tracked-mark paragraph is UnsupportedRange", run: async (api) => {
    await expectLocked(api, "K4", (d) => { const m = one(d, "payable in"); return d.apply({ ctx: ctx("person", 1), edits: [{ op: "splitBlock", block: m.block, offset: m.from }] }); }, "split");
  } },
  { id: "J4", section: "refusals", title: "K4 removing a tracked-mark paragraph is UnsupportedRange", run: async (api) => {
    await expectLocked(api, "K4", (d) => d.apply({ ctx: ctx("person", 1), edits: [{ op: "removeBlock", block: one(d, "The fee is a fixed").block }] }), "remove");
  } },
  { id: "J5", section: "exchange", title: "K4 a paragraph inserted after a tracked-mark paragraph copies no revision", run: async (api) => {
    const src = corpus("K4");
    const d = await open(api, src, "g2b-j5");
    ok(d.apply({ ctx: ctx("person", 1), edits: [{ op: "insertBlock", after: one(d, "The fee is a fixed").block, block: { type: "paragraph", text: "Invoices are sent by email." } }] }), "insert");
    const out = ok<any>(await d.exportDocx({ mode: "tracked" }), "export").bytes;
    outputs.set("J5-K4", { bytes: out, source: src });
    const i = X.files.K4.mark.paragraph + 1;
    packageChecks(src, out, [], "J5", i);
    const p = paragraphs(part(out, "word/document.xml"))[i];
    eq(p.accept, "Invoices are sent by email.", "inserted text");
    check(!markOf(p.xml) && !p.revisions.length, "the inserted paragraph carries a revision");
    eq(census(p.xml), {}, "revision elements in the inserted paragraph");
  } },
  { id: "J6", section: "refusals", title: "K6 a paragraph with a tracked move stays locked (UnsupportedRange)", run: async (api) => {
    await expectLocked(api, "K6", (d) => d.apply({ ctx: ctx("person", 1), edits: [{ op: "replace", at: one(d, "Clause 4 is replaced").handle, text: "Clause 4 is deleted" }] }), "move");
  } },
  { id: "J7", section: "refusals", title: "K6 a paragraph with a tracked format change stays locked (UnsupportedRange)", run: async (api) => {
    await expectLocked(api, "K6", (d) => d.propose({ ctx: ctx("agent", 1), at: one(d, "All other terms").handle, text: "Every other term" }), "format");
  } },
];

// ---- V2: validator -----------------------------------------------------------------------------
const validator = new URL("../gate2/tools/ooxml-validate-osx-arm64/ooxml-validate", dir);
const validatorCase: Case = {
  id: "V2", section: "validation", title: "no new Open XML SDK errors on any P2b output (by error ID and part) versus its source",
  run: async () => {
    check(existsSync(validator), "validator missing: run scripts/fetch-validator.sh");
    check(outputs.size > 0, "no outputs to validate");
    const tmp = new URL("out/files/", dir);
    rmSync(tmp, { recursive: true, force: true });
    mkdirSync(tmp, { recursive: true });
    const names: string[] = [];
    for (const [name, o] of outputs) {
      writeFileSync(new URL(name + ".docx", tmp), o.bytes);
      writeFileSync(new URL(name + ".source.docx", tmp), o.source);
      names.push(name, name + ".source");
    }
    const path = (n: string) => new URL(n + ".docx", tmp).pathname;
    const r = spawnSync(validator.pathname, ["--format", "Microsoft365", "--json", ...names.map(path)], { encoding: "utf8", maxBuffer: 256 << 20 });
    check(r.stdout, "validator produced no output: " + (r.stderr ?? "").slice(0, 300));
    const by = new Map<string, Record<string, number>>();
    for (const f of JSON.parse(r.stdout).files) {
      check(f.opened, "validator could not open " + f.file);
      const e: Record<string, number> = {};
      for (const x of f.errors ?? []) { const k = x.id + " @ " + (x.partUri ?? x.part ?? "?"); e[k] = (e[k] ?? 0) + 1; }
      by.set(f.file, e);
    }
    const problems: string[] = [];
    for (const name of outputs.keys()) {
      const got = by.get(path(name))!, base = by.get(path(name + ".source"))!;
      for (const [k, n] of Object.entries(got)) if (n > (base[k] ?? 0)) problems.push(name + ": " + k + " ×" + n + " (source ×" + (base[k] ?? 0) + ")");
    }
    if (problems.length) fail("new validator errors:\n  " + problems.join("\n  "));
    console.log("      validated " + outputs.size + " outputs against their sources");
  },
};

export { outputs };
export const cases: Case[] = [
  ...manifest.map((m) => ({ id: "M-" + m.id, section: "locks", title: m.id + " no paragraph locked for a tracked mark; remaining locks have an out-of-scope cause", run: (api: any) => caseM(api, m.id) })),
  ...Object.keys(F).flatMap((id) => [
    { id: "T-" + id, section: "tracked mark", title: id + " direct edit + proposal in a tracked-mark paragraph; ours and the mark decided independently", run: (api: any) => caseT(api, id) },
    { id: "S-" + id, section: "second save", title: id + " export → re-import → edit in tracked-mark paragraphs → export", run: (api: any) => caseS(api, id) },
  ]),
  ...jcases,
  validatorCase,
];
