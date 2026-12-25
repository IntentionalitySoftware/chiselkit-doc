// P3b clause cases (docs/contracts/p3b.md §3-§5) on the frozen corpus.
import { bare, align } from "../lib3b.ts";
import type { Case } from "../../gate/lib.ts";
import { AGENT, AGENT2, F, X, all, block, check, corpus, ctx, decided, doc, eq, fail, form, insertArg, manifest, ok, open, openBytes, outcome, outputs, parse, pending, pinned, read, resolve, same, srcOf, text, texts, tracked, type P } from "./common.ts";

const proposeInsert = (d: any, id: string, who = "agent", sec = 10) => ok<any>(d.propose({ ctx: ctx(who, sec), insert: insertArg(F[id], (l) => block(d, l)), reason: "P3b" }), id + " propose insert");
const proposeStrike = (d: any, lits: string[], who = "agent", sec = 20) => ok<any>(d.propose({ ctx: ctx(who, sec), strike: { blocks: lits.map((l) => block(d, l)) }, reason: "P3b" }), "propose strike " + lits[0]);

/** Re-import an export and decide our one clause in the core. */
async function coreDecides(api: any, src: Uint8Array, out: Uint8Array, revs: string[], decision: "accept" | "reject", want: P[], label: string) {
  const d = await openBytes(api, out, "p3b-core");
  const mine = pending(d).filter((p) => p.clause && p.revisions.every((r: string) => revs.includes(r)));
  check(mine.length === 1, label + ": re-import offers " + mine.length + " clause proposals with the exported IDs");
  eq([...mine[0].revisions].sort(), [...revs].sort(), label + ": the imported clause holds every exported revision");
  eq([mine[0].source, mine[0].authenticated, mine[0].actor], ["import", false, null], label + ": imported provenance");
  const again = await tracked(d, label + " untouched re-export");
  check(Buffer.compare(Buffer.from(again.bytes), Buffer.from(out)) === 0, label + ": an undecided re-import exports the same bytes");
  ok(d[decision]({ ctx: ctx("reviewer", 30), proposal: mine[0].id }), label + " core " + decision);
  const x = (await tracked(d, label + " core " + decision + " export")).bytes;
  outputs.set(label.replace(/\W+/g, "-") + "-core-" + decision, { bytes: x, source: src });
  same(read(doc(x)), want, label + " " + decision + " (core after re-import)");
  if (decision === "reject") check(bare(doc(x)) === bare(doc(src)), label + ": rejecting in the core after re-import restores the source XML");
}

async function caseI(api: any, id: string) {
  const e = X[id], src = corpus(id), S = srcOf(id);
  pinned(S, e.source, id + " source"); const want = outcome(S, e.insert, null); pinned(want, e.inserted, id + " inserted");
  const d = await open(api, id);
  const before = texts(d);
  const p = proposeInsert(d, id);
  eq(texts(d), before, id + ": a pending insertion is not accepted content");
  const ex = await tracked(d);
  const revs = ex.revisions[p.proposal];
  outputs.set("I-" + id, { bytes: ex.bytes, source: src });
  form(src, ex.bytes, [{ ids: revs, author: AGENT, time: ctx("agent", 10).time, ins: e.insert }], id + " insert");
  for (const [k, w] of [["accept", want], ["reject", S]] as const) { await decided(ex.bytes, revs, k, w, id + " insert"); await coreDecides(api, src, ex.bytes, revs, k, w, id + " insert"); }
  ok(d.accept({ ctx: ctx("reviewer", 40), proposal: p.proposal }), id + " accept before export");
  const y = (await tracked(d, id + " export after accept")).bytes;
  outputs.set("I-" + id + "-accepted", { bytes: y, source: src });
  same(read(doc(y)), want, id + " insert accepted before export");
}
async function caseD(api: any, id: string) {
  const e = X[id], src = corpus(id), S = srcOf(id), want = outcome(S, null, e.strike);
  pinned(want, e.struck, id + " struck");
  const d = await open(api, id);
  const before = texts(d);
  const p = proposeStrike(d, F[id].strike);
  eq(texts(d), before, id + ": a pending strike leaves accepted content alone");
  const ex = await tracked(d);
  const revs = ex.revisions[p.proposal];
  outputs.set("D-" + id, { bytes: ex.bytes, source: src });
  form(src, ex.bytes, [{ ids: revs, author: AGENT, time: ctx("agent", 20).time, strike: e.strike }], id + " strike");
  for (const [k, w] of [["accept", want], ["reject", S]] as const) { await decided(ex.bytes, revs, k, w, id + " strike"); await coreDecides(api, src, ex.bytes, revs, k, w, id + " strike"); }
  ok(d.accept({ ctx: ctx("reviewer", 40), proposal: p.proposal }), id + " accept before export");
  const y = (await tracked(d, id + " export after accept")).bytes;
  outputs.set("D-" + id + "-accepted", { bytes: y, source: src });
  same(read(doc(y)), want, id + " strike accepted before export");
}
/** Insert and strike together, saved, re-opened, decided one each way, struck again by another agent. */
async function caseS(api: any, id: string) {
  const e = X[id], src = corpus(id), S = srcOf(id);
  const d = await open(api, id);
  const a = proposeInsert(d, id), b = proposeStrike(d, F[id].strike, "agent2", 21);
  const ex = await tracked(d);
  outputs.set("S-" + id + "-1", { bytes: ex.bytes, source: src });
  form(src, ex.bytes, [{ ids: ex.revisions[a.proposal], author: AGENT, time: ctx("agent", 10).time, ins: e.insert }, { ids: ex.revisions[b.proposal], author: AGENT2, time: ctx("agent2", 21).time, strike: e.strike }], id + " both");
  const both = outcome(S, e.insert, e.strike);
  pinned(both, e.both, id + " both");
  await decided(ex.bytes, [...ex.revisions[a.proposal], ...ex.revisions[b.proposal]], "accept", both, id + " both");
  await decided(ex.bytes, ex.revisions[a.proposal], "accept", struckOpen(outcome(S, e.insert, null), e), id + " insertion alone");
  const d2 = await openBytes(api, ex.bytes, "p3b-s-" + id);
  const base = pending(await open(api, id)).length;
  const ps = pending(d2);
  eq(ps.length, base + 2, id + " S: open proposals after re-import");
  const ia = ps.find((p) => p.clause?.op === "insert"), ib = ps.find((p) => p.clause?.op === "strike");
  check(ia && ib, id + " S: both clauses are offered");
  eq([ia.author, ib.author, ia.createdAt, ib.createdAt], [AGENT, AGENT2, ctx("agent", 10).time, ctx("agent2", 21).time], id + " S: authors and times");
  ok(d2.accept({ ctx: ctx("reviewer", 50), proposal: ia.id }), id + " S accept insertion");
  ok(d2.reject({ ctx: ctx("reviewer", 51), proposal: ib.id }), id + " S reject strike");
  const c = proposeStrike(d2, F[id].second, "agent2", 60);
  const ey = await tracked(d2, id + " S second export");
  outputs.set("S-" + id + "-2", { bytes: ey.bytes, source: ex.bytes });
  const want = outcome(outcome(S, e.insert, null), null, e.second);
  pinned(want, e.afterSecond, id + " after second");
  await decided(ey.bytes, ey.revisions[c.proposal], "accept", want, id + " S second");
  await decided(ey.bytes, ey.revisions[c.proposal], "reject", outcome(S, e.insert, null), id + " S second");
}
/** The insertion accepted while the strike stays open: struck text is still pending deletion. */
function struckOpen(ps: P[], e: any): P[] {
  const at = (i: number) => (i >= e.insert.at ? i + e.insert.blocks.length : i);
  const struck = new Set<number>();
  for (let i = e.strike.from; i <= e.strike.to; i++) struck.add(at(i));
  return ps.map((p, i) => (struck.has(i) ? { ...p, pending: "" } : p));
}

// ---- G: every paragraph of every file ------------------------------------------------------------
const REASONS = new Set(["clauseBoundary", "notParagraph", "annotation", "sectionBreak", "bookmark", "paragraphMarkRevision", "template", "moveRevision", "formatRevision", "revisionObject", "nestedRevision", "openField"]);
const SPECIAL = /<w:(ins|del|moveFrom|moveTo|rPrChange|pPrChange|fldChar|fldSimple|instrText|footnoteReference|endnoteReference|comment\w+|bookmark\w+|perm\w+|drawing|pict|object|sdt|sym|sectPr)\b|<mc:|<m:oMath|w:type="(page|column)"/;
export const sweepCount = { inserted: 0, struck: 0, refused: 0 };
async function caseG(api: any, id: string) {
  const src = corpus(id), sx = doc(src), S = read(sx);
  // Paragraphs with nothing special in them, followed by another paragraph in the same container.
  const plain = new Set<number>();
  { let i = 0; const walk = (n: any) => { const ks = n.kids.filter((k: any) => typeof k !== "string"); ks.forEach((k: any, j: number) => { if (k.name === "w:p") { if (!SPECIAL.test(text(k)) && ks[j + 1]?.name === "w:p") plain.add(i); i++; } else walk(k); }); }; walk(parse(sx)); }
  for (let shift = 0; shift < 4; shift++) {
    const d = await open(api, id, undefined, "importer", "p3b-g" + shift);
    const at = align(ok<any>(d.view({}), "view"), sx);
    const inserts = new Map<number, string>(), strikes = new Set<number>(), revs: string[] = [], pids: string[] = [];
    [...at].forEach(([b, i], n) => {
      const k = (n + shift) % 4;
      if (k !== 0 && k !== 2) return;
      const o = k === 0 ? d.propose({ ctx: ctx("agent", n), insert: { after: b, blocks: [{ text: "Added clause " + n + "." }] } }) : d.propose({ ctx: ctx("agent2", n), strike: { blocks: [b] } });
      if (o.ok) { pids.push(o.value.proposal); if (k === 0) { inserts.set(i, "Added clause " + n + "."); sweepCount.inserted++; } else { strikes.add(i); sweepCount.struck++; } return; }
      sweepCount.refused++;
      const typed = (o.code === "UnsupportedRange" && (o.details.reason === undefined || REASONS.has(o.details.reason))) || o.code === "ProposalOverlap" || (o.code === "InvalidEdit" && o.details.reason === "lastChild");
      if (!typed) fail(id + " G: paragraph " + i + " refused " + o.code + " " + JSON.stringify(o.details) + ": " + o.message);
      if (plain.has(i)) fail(id + " G: plain paragraph " + i + " " + JSON.stringify(S[i].text.slice(0, 50)) + " refused: " + o.code + " " + JSON.stringify(o.details));
    });
    if (!pids.length) continue;
    const ex = await tracked(d, id + " G" + shift);
    for (const p of pids) revs.push(...ex.revisions[p]);
    outputs.set("G-" + id + "-" + shift, { bytes: ex.bytes, source: src });
    const want: P[] = [];
    S.forEach((p, i) => { if (!strikes.has(i)) want.push(p); if (inserts.has(i)) want.push({ text: inserts.get(i)!, pending: inserts.get(i)!, props: p.props }); });
    await decided(ex.bytes, revs, "accept", want, id + " G" + shift);
    const back = resolve(doc(ex.bytes), "reject", new Set(revs));
    eq(back.dangling, [], id + " G" + shift + ": reject dangling");
    check(bare(back.xml) === bare(sx), id + " G" + shift + ": rejecting everything restores the source XML");
    const d2 = await openBytes(api, ex.bytes, "p3b-g-back");
    eq(pending(d2).filter((p) => p.clause).length, pids.length, id + " G" + shift + ": clauses offered after re-import");
    for (const p of pending(d2).filter((p) => p.clause)) ok(d2.accept({ ctx: ctx("person", 90), proposal: p.id }), id + " G" + shift + " core accept");
    same(read(doc((await tracked(d2, id + " G" + shift + " core export")).bytes)), want, id + " G" + shift + " (core after re-import)");
  }
}
void all;

export const cases: Case[] = [
  ...Object.keys(F).flatMap((id) => [
    { id: "I-" + id, section: "insert", title: id + " whole clause inserted; accept and reject by three readers (" + F[id].why + ")", run: (api: any) => caseI(api, id) },
    { id: "D-" + id, section: "strike", title: id + " whole clause struck; accept and reject by three readers", run: (api: any) => caseD(api, id) },
    { id: "S-" + id, section: "second save", title: id + " insert + strike → re-import → decide → strike again", run: (api: any) => caseS(api, id) },
  ]),
  ...[...manifest.map((m) => m.id), "L1"].map((id) => ({ id: "G-" + id, section: "sweep", title: id + " an insertion after and a strike of every paragraph: right outcome or typed refusal", run: (api: any) => caseG(api, id) })),
];
