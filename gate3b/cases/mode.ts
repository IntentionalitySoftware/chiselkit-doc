// P3b review mode in the core (docs/contracts/p3b.md §1, §2).
import type { Case } from "../../gate/lib.ts";
import { WHO, block, check, corpus, ctx, doc, eq, fail, head, markdown, ok, open, openBytes, outputs, pending, refused, texts, tracked } from "./common.ts";

const FEE = "The Supplier may increase its rates once per";
const at = (d: any, lit: string, from = 0, to = 3) => ({ block: block(d, lit), from, to });
const logOf = (d: any) => ok<any>(d.log({}), "log").entries as any[];
const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v));
/** A write refused by the mode: the code, the four details, and nothing changed. */
function held(d: any, o: any, reason: string, op: string, who: string, label: string) {
  const before = canonState(d);
  eq(refused(o(), "ReviewRequired", label), { mode: "review", reason, op, actor: WHO[who].kind }, label + ": details");
  eq(canonState(d), before, label + ": nothing changed");
}
const canonState = (d: any) => JSON.stringify([head(d), logOf(d).length, ok<any>(d.proposals({}), "proposals")]);

export const cases: Case[] = [
  {
    id: "M1", section: "mode", title: "Word opens in review, Markdown and blank in edit; an agent cannot open Word in edit; describe and capabilities say which",
    run: async (api) => {
      const mode = (d: any) => { const a = ok<any>(d.describe({}), "describe").mode, b = ok<any>(d.capabilities({}), "capabilities").mode, c = logOf(d)[0].input.mode, e = ok<any>(d.snapshot({}), "snapshot").mode; eq([b, c, e], [a, a, a], "capabilities, log and snapshot agree with describe"); return a; };
      eq(mode(await open(api, "K1")), "review", "Word default");
      eq(mode(await open(api, "K1", undefined, "agent")), "review", "Word default, opened by an agent");
      eq(mode(await open(api, "K1", "review", "agent")), "review", "Word, review asked for");
      eq(mode(await open(api, "K1", "edit", "person")), "edit", "Word, a person asks for edit");
      eq(mode(await open(api, "K1", "edit", "system")), "edit", "Word, the host asks for edit");
      eq(mode(await markdown(api, "Hello")), "edit", "Markdown default");
      eq(mode(await markdown(api, "Hello", "review")), "review", "Markdown, review asked for");
      eq(mode(ok(await api.openDoc({ ctx: ctx("agent"), idSeed: "b", source: { kind: "blank" } }), "blank")), "edit", "blank default");
      const src = { kind: "docx", bytes: corpus("K1") };
      eq(refused(await api.openDoc({ ctx: ctx("agent"), idSeed: "x", source: src, mode: "edit" }), "ReviewRequired", "agent opens Word in edit"), { mode: "review", reason: "mode", op: "open", actor: "agent" }, "details");
      for (const bad of ["Edit", "", null, true, "open"]) refused(await api.openDoc({ ctx: ctx("person"), idSeed: "x", source: src, mode: bad }), "InvalidRequest", "mode " + JSON.stringify(bad));
    },
  },
  {
    id: "M2", section: "mode", title: "the bypass: an agent's direct replace, insert, remove, format and batch on K1 are refused and leave the file byte for byte",
    run: async (api) => {
      const src = corpus("K1");
      const edits = (d: any): Record<string, any[]> => ({
        replace: [{ op: "replace", at: at(d, FEE), text: "Our" }],
        "replace by match": [{ op: "replace", at: { match: "once per" }, text: "twice per" }],
        insertBlock: [{ op: "insertBlock", after: block(d, FEE), block: { type: "paragraph", text: "A quiet new clause." } }],
        removeBlock: [{ op: "removeBlock", block: block(d, "These obligations survive termination") }],
        format: [{ op: "format", at: at(d, FEE), add: [{ type: "strong" }] }],
        splitBlock: [{ op: "splitBlock", block: block(d, FEE), offset: 4 }],
        setBlock: [{ op: "setBlock", block: block(d, FEE), attrs: {} }],
        batch: [{ op: "format", at: at(d, FEE), add: [{ type: "em" }] }, { op: "replace", at: at(d, FEE), text: "Our" }],
      });
      const d = await open(api, "K1");
      for (const who of ["agent", "system"]) for (const [k, e] of Object.entries(edits(d))) held(d, () => d.apply({ ctx: ctx(who, 1), edits: e }), "proposalOnly", "apply", who, who + " " + k);
      held(d, () => d.apply({ ctx: ctx("agent", 1), edits: edits(d).replace, mode: "edit" }), "proposalOnly", "apply", "agent", "a mode argument on the write");
      held(d, () => d.apply({ ctx: ctx("agent", 1) }), "proposalOnly", "apply", "agent", "the actor is checked before the edits");
      held(d, () => d.apply({ ctx: { ...ctx("agent", 1), actor: { ...WHO.agent, onBehalfOf: "person:dana" } }, edits: edits(d).replace }), "proposalOnly", "apply", "agent", "an agent acting for a person is an agent");
      const ex = await tracked(d);
      check(Buffer.compare(Buffer.from(ex.bytes), Buffer.from(src)) === 0, "the tracked export is still the source, byte for byte");
      // The trap itself, now only behind an explicit edit mode: plain content, no revisions.
      const t = await open(api, "K1", "edit");
      const e = edits(t);
      ok(t.apply({ ctx: ctx("agent", 1), edits: [...e.replace, ...e.insertBlock, ...e.removeBlock] }), "edit mode applies");
      const y = await tracked(t);
      const count = (b: Uint8Array) => (doc(b).match(/<w:(ins|del)\b/g) ?? []).length;
      eq(count(y.bytes), count(src), "edit mode writes direct edits as plain content");
      check(doc(y.bytes).includes("A quiet new clause."), "edit mode keeps the direct edit");
      // The same change in review: a proposal, tracked.
      ok(d.propose({ ctx: ctx("agent", 2), at: at(d, FEE), text: "Our" }), "propose");
      check(count((await tracked(d)).bytes) > count(src), "a proposal is tracked");
    },
  },
  {
    id: "M3", section: "mode", title: "agents and the system cannot accept, reject, undo or revert, except to withdraw their own proposal",
    run: async (api) => {
      const d = await open(api, "K1");
      const own = ok<any>(d.propose({ ctx: ctx("agent", 1), at: at(d, FEE), text: "Our" }), "propose");
      const other = ok<any>(d.propose({ ctx: ctx("agent2", 2), at: at(d, "These obligations survive", 0, 5), text: "Those" }), "propose 2");
      const theirs = ok<any>(d.apply({ ctx: ctx("person", 3), edits: [{ op: "replace", at: at(d, "This agreement is made", 0, 4), text: "That" }] }), "person applies");
      const imported = pending(d).find((p) => p.source === "import")!;
      for (const who of ["agent", "system"]) {
        for (const p of [own.proposal, other.proposal, imported.id, "p0000000000"]) for (const op of ["accept", "reject"]) held(d, () => d[op]({ ctx: ctx(who, 9), proposal: p }), "humanDecision", op, who, who + " " + op);
        held(d, () => d.undo({ ctx: ctx(who, 9), tx: theirs.tx }), "humanDecision", "undo", who, who + " undoes a person's edit");
        held(d, () => d.undo({ ctx: ctx(who, 9), tx: other.tx }), "humanDecision", "undo", who, who + " undoes another agent's proposal");
        for (const tx of [0, own.tx, 99]) held(d, () => d.revertTo({ ctx: ctx(who, 9), tx }), "humanDecision", "revertTo", who, who + " reverts to " + tx);
      }
      const alias = (kind: string) => ({ actor: { id: WHO.agent.id, kind }, time: ctx("agent", 9).time });
      eq(refused(d.undo({ ctx: alias("system"), tx: own.tx }), "ReviewRequired", "same ID, another kind").reason, "humanDecision", "same ID, another kind");
      const w = ok<any>(d.undo({ ctx: ctx("agent", 10), tx: own.tx }), "an agent withdraws its own proposal");
      eq(ok<any>(d.proposals({ status: "withdrawn" }), "withdrawn").proposals.map((p: any) => p.id), [own.proposal], "withdrawn");
      held(d, () => d.undo({ ctx: ctx("agent", 11), tx: w.tx }), "humanDecision", "undo", "agent", "an agent cannot undo its undo");
      const again = ok<any>(d.propose({ ctx: ctx("agent", 12), at: at(d, FEE), text: "Our" }), "propose again");
      ok(d.accept({ ctx: ctx("reviewer", 13), proposal: again.proposal }), "a person accepts");
      const det = refused(d.undo({ ctx: ctx("agent", 14), tx: again.tx }), "Conflict", "an accepted proposal cannot be withdrawn");
      eq(det.reason, "dependent", "conflict reason");
    },
  },
  {
    id: "M4", section: "mode", title: "in review a person can still edit, decide, undo and revert; direct edits export as plain content",
    run: async (api) => {
      const d = await open(api, "K1");
      const src = corpus("K1");
      const t0 = texts(d);
      const e = ok<any>(d.apply({ ctx: ctx("person", 1), edits: [{ op: "replace", at: at(d, FEE), text: "Our" }, { op: "insertBlock", after: block(d, "These obligations survive"), block: { type: "paragraph", text: "Dana added this herself." } }] }), "person applies");
      const y = (await tracked(d)).bytes;
      outputs.set("M4-direct", { bytes: y, source: src });
      const count = (b: Uint8Array) => (doc(b).match(/<w:(ins|del)\b/g) ?? []).length;
      eq(count(y), count(src), "no revision for a person's own edit");
      check(doc(y).includes("Dana added this herself."), "the edit is in the file");
      const p = ok<any>(d.propose({ ctx: ctx("agent", 2), at: at(d, "These obligations survive", 0, 5), text: "Those" }), "agent proposes");
      ok(d.accept({ ctx: ctx("person", 3), proposal: p.proposal }), "accept");
      ok(d.undo({ ctx: ctx("person2", 4), tx: 3 }), "undo a decision");
      ok(d.reject({ ctx: ctx("reviewer", 5), proposal: p.proposal }), "reject");
      ok(d.undo({ ctx: ctx("person", 6), tx: e.tx }), "undo the edit");
      eq(texts(d), t0, "back to the source text");
      ok(d.revertTo({ ctx: ctx("person", 7), tx: 1 }), "revertTo");
      check(texts(d).includes("Dana added this herself."), "reverted to tx 1");
      ok(d.propose({ ctx: ctx("person", 8), at: at(d, "Definitions", 0, 3), text: "Con" }), "a person may propose too");
    },
  },
  {
    id: "M5", section: "mode", title: "replay and restore enforce the recorded mode; a log or snapshot cannot be relabelled into edit by dropping it",
    run: async (api) => {
      const src = { kind: "docx", bytes: corpus("K1") };
      const d = await open(api, "K1");
      ok(d.propose({ ctx: ctx("agent", 1), at: at(d, FEE), text: "Our" }), "propose");
      const log = copy(logOf(d));
      const r = ok<any>(await api.replayDoc({ source: src, log }), "replay");
      eq(head(r), head(d), "replay head");
      held(r, () => r.apply({ ctx: ctx("agent", 2), edits: [{ op: "replace", at: at(r, "Definitions"), text: "Con" }] }), "proposalOnly", "apply", "agent", "after replay");
      const e = await open(api, "K1", "edit");
      ok(e.apply({ ctx: ctx("agent", 1), edits: [{ op: "replace", at: at(e, FEE), text: "Our" }] }), "edit mode");
      const elog = copy(logOf(e));
      eq(head(ok<any>(await api.replayDoc({ source: src, log: elog }), "replay edit")), head(e), "edit replay head");
      const forged = copy(elog); forged[0].input.mode = "review";
      eq(refused(await api.replayDoc({ source: src, log: forged }), "ReplayMismatch", "a review log holding an agent's direct edit").tx, 1, "at the forbidden write");
      eq(refused(await api.replayDoc({ source: src, log: forged, verify: false }), "ReplayMismatch", "also unverified").tx, 1, "at the forbidden write");
      for (const m of [undefined, null, "Edit"]) { const l = copy(elog); if (m === undefined) delete l[0].input.mode; else l[0].input.mode = m; eq(refused(await api.replayDoc({ source: src, log: l }), "ReplayMismatch", "log mode " + m).tx, 0, "at the open entry"); }
      const snap = copy(ok<any>(d.snapshot({}), "snapshot"));
      const s = ok<any>(await api.restoreDoc({ source: src, snapshot: snap }), "restore");
      eq(ok<any>(s.describe({}), "describe").mode, "review", "restored mode");
      held(s, () => s.apply({ ctx: ctx("agent", 2), edits: [{ op: "replace", at: at(s, "Definitions"), text: "Con" }] }), "proposalOnly", "apply", "agent", "after restore");
      for (const m of [undefined, null, "Edit"]) { const x = copy(snap); if (m === undefined) delete x.mode; else x.mode = m; refused(await api.restoreDoc({ source: src, snapshot: x }), "InvalidRequest", "snapshot mode " + m); }
      const tail = [{ ...copy(elog[1]), tx: snap.tx + 1 }];
      refused(await api.restoreDoc({ source: src, snapshot: snap, log: tail, verify: false }), "ReplayMismatch", "a restored review document replaying an agent's direct edit");
      ok(s.propose({ ctx: ctx("agent", 3), at: at(s, "Definitions", 0, 3), text: "Con" }), "propose after restore");
      ok(s.undo({ ctx: ctx("agent", 4), tx: snap.tx + 1 }), "withdraw after restore");
    },
  },
  {
    id: "M6", section: "mode", title: "a chiselkit-doc/p1 log or snapshot keeps P1 behaviour, digests and agent edits",
    run: async (api) => {
      const src = { kind: "docx", bytes: corpus("K1") };
      check(api.RELEASE !== "chiselkit-doc/p1", "the release id changed");
      const e = await open(api, "K1", "edit");
      ok(e.apply({ ctx: ctx("agent", 1), edits: [{ op: "replace", at: at(e, FEE), text: "Our" }] }), "agent edits");
      const log = copy(logOf(e)).map((x: any) => ({ ...x, release: "chiselkit-doc/p1" }));
      delete log[0].input.mode;
      const r = ok<any>(await api.replayDoc({ source: src, log }), "replay a p1 log");
      eq([head(r).digest, ok<any>(r.describe({}), "describe").mode], [head(e).digest, "edit"], "same digest, edit mode");
      eq(logOf(r), log, "the p1 rows come back unchanged");
      ok(r.apply({ ctx: ctx("agent", 2), edits: [{ op: "replace", at: at(r, "Definitions", 0, 3), text: "Con" }] }), "agent edits still apply");
      const mixed = ok<any>(await api.replayDoc({ source: src, log: copy(logOf(r)) }), "a p1 log continued by this release");
      eq(head(mixed), head(r), "mixed log head");
      const snap = { ...copy(ok<any>(e.snapshot({}), "snapshot")), release: "chiselkit-doc/p1" };
      delete (snap as any).mode;
      const s = ok<any>(await api.restoreDoc({ source: src, snapshot: snap }), "restore a p1 snapshot");
      eq([head(s).digest, ok<any>(s.describe({}), "describe").mode], [head(e).digest, "edit"], "same digest, edit mode");
    },
  },
  {
    id: "M7", section: "mode", title: "review mode on a Markdown document holds agents to proposals too",
    run: async (api) => {
      const d = await markdown(api, "# Terms\n\nPay in 30 days.\n", "review");
      held(d, () => d.apply({ ctx: ctx("agent", 1), edits: [{ op: "replace", at: { match: "30" }, text: "45" }] }), "proposalOnly", "apply", "agent", "markdown apply");
      const p = ok<any>(d.propose({ ctx: ctx("agent", 1), at: { match: "30" }, text: "45" }), "propose");
      ok(d.accept({ ctx: ctx("person", 2), proposal: p.proposal }), "accept");
      eq(texts(d), ["Terms", "Pay in 45 days."], "text");
      if (d.mode !== undefined) { try { d.mode = "edit"; } catch { /* read-only */ } }
      held(d, () => d.apply({ ctx: ctx("agent", 3), edits: [{ op: "replace", at: { match: "45" }, text: "60" }] }), "proposalOnly", "apply", "agent", "assigning a mode property changes nothing");
      void fail; void openBytes;
    },
  },
];
