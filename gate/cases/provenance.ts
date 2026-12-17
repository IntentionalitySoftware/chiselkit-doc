import { expected, check, eq, ok, refused, ctx, ACT, time, corpus, openCorpus, openMarkdown, findOne, type Case } from "../lib.ts";

const P = expected.payment;
const kindsOf = (v: any) => new Set(v.flags.map((f: any) => f.kind));

export const cases: Case[] = [
  {
    id: "PV01", section: "§8 provenance", title: "every transaction records its actor and time; lastEdited names the last editor",
    run: async (api) => {
      const d = await openMarkdown(api, "alpha\n\nbeta\n\ngamma\n");
      const [a, b, c] = ok<any>(d.view({}), "view").blocks.map((x: any) => x.id);
      const calls: any[] = [ctx("importer", 0)];
      const w = (o: any, cx: any) => { ok(o, "write"); calls.push(cx); };
      let cx = ctx("person", 5); w(d.apply({ ctx: cx, edits: [{ op: "replace", at: { block: a, from: 0, to: 5 }, text: "ALPHA" }] }), cx);
      cx = ctx("agent", 6); w(d.propose({ ctx: cx, at: { block: a, from: 0, to: 5 }, text: "Alpha" }), cx);
      const p = ok<any>(d.proposals({}), "props").proposals[0].id;
      cx = ctx("reviewer", 7); w(d.accept({ ctx: cx, proposal: p }), cx);
      cx = ctx("agent", 8); w(d.apply({ ctx: cx, edits: [{ op: "moveBlock", block: b, after: c }] }), cx);
      const log = ok<any>(d.log(), "log").entries;
      eq(log.map((e: any) => [e.tx, e.release, e.ctx]), calls.map((cc, i) => [i, expected.release, cc]), "actor and time on every entry");
      eq(log.map((e: any) => e.op), ["open", "apply", "propose", "accept", "apply"], "ops");
      eq(ok<any>(d.lastEdited({ block: a }), "a"), { tx: 4, block: a, actor: ACT.reviewer, editTx: 3, time: time(7) }, "a: reviewer accepted last");
      eq(ok<any>(d.lastEdited({ block: b }), "b"), { tx: 4, block: b, actor: ACT.agent, editTx: 4, time: time(8) }, "b: moved by agent");
      eq(ok<any>(d.lastEdited({ block: c }), "c"), { tx: 4, block: c, actor: ACT.importer, editTx: 0, time: time(0) }, "c: import");
      eq(ok<any>(d.lastEdited({ block: a, at: 1 }), "a at 1").actor, ACT.person, "a at tx 1: person");
      refused(d.lastEdited({ block: "zz" }), "UnknownBlock", "unknown block");
    },
  },
  {
    id: "PV02", section: "§8 provenance", title: "trace separates proposer from reviewer; block trace lists its transactions",
    run: async (api) => {
      const d = await openCorpus(api, "T1");
      const m = findOne(d, P.old, P.heading);
      const p = ok<any>(d.propose({ ctx: ctx("agent", 0), at: m.handle, text: P.new, reason: P.reason }), "propose");
      ok(d.apply({ ctx: ctx("person", 10), edits: [{ op: "replace", at: { match: P.typo[0] }, text: P.typo[1] }] }), "typo");
      const a = ok<any>(d.accept({ ctx: ctx("reviewer", 20), proposal: p.proposal }), "accept");
      const t = ok<any>(d.trace({ proposal: p.proposal }), "trace");
      eq([t.proposal, t.author, t.authenticated, t.reason], [p.proposal, P.author, true, P.reason], "trace header");
      eq(t.proposer, { actor: ACT.agent, tx: p.tx, time: time(0) }, "proposer");
      eq(t.reviewer, { actor: ACT.reviewer, tx: a.tx, time: time(20), decision: "accept" }, "reviewer");
      check(Array.isArray(t.history) && t.history.length >= 2, "proposal history");
      const bt = ok<any>(d.trace({ block: m.block }), "block trace");
      eq(bt.history.map((h: any) => h.tx), [a.tx, 2], "block history newest first: accept, typo");
      check(bt.history.every((h: any) => h.actor && h.time), "history carries actor and time");
      refused(d.trace({ proposal: "nope" }), "ProposalNotFound", "unknown proposal");
    },
  },
  {
    id: "PV03", section: "§8 provenance", title: "verifyIntegrity passes on every corpus import",
    run: async (api) => {
      for (const name of ["T1", "T2", "T3", "T4", "C1", "C2", "C3", "C4", "M1", "M2", "M3", "M4"]) {
        const v = ok<any>((await openCorpus(api, name)).verifyIntegrity(), "integrity " + name);
        eq([v.ok, v.flags], [true, []], name);
      }
    },
  },
  {
    id: "PV04", section: "§8 provenance", title: "verifyIntegrity flags tampered snapshots: duplicate IDs, schema, anchors, package references",
    run: async (api) => {
      const source = { kind: "docx", bytes: corpus("T1.docx") };
      const d = await openCorpus(api, "T1");
      ok(d.propose({ ctx: ctx("agent", 0), at: findOne(d, P.old, P.heading).handle, text: P.new }), "propose");
      const snap = ok<any>(d.snapshot({}), "snapshot");
      const clean = ok<any>(await api.restoreDoc({ source, snapshot: snap }), "restore");
      eq(ok<any>(clean.head(), "head"), ok<any>(d.head(), "head"), "restored head equals");
      eq(ok<any>(clean.verifyIntegrity(), "integrity").ok, true, "untampered ok");
      const tamper = async (label: string, f: (s: any) => void, kind: string) => {
        const s = JSON.parse(JSON.stringify(snap));
        f(s);
        const r = ok<any>(await api.restoreDoc({ source, snapshot: s }), "restore " + label);
        const v = ok<any>(r.verifyIntegrity(), "integrity " + label);
        check(v.ok === false && kindsOf(v).has(kind), label + ": expected flag " + kind + ", got " + JSON.stringify(v.flags).slice(0, 300));
      };
      const blocks = (s: any) => s.doc.content;
      await tamper("duplicate id", (s) => { blocks(s)[1].attrs.id = blocks(s)[0].attrs.id; }, "duplicateId");
      await tamper("schema", (s) => { blocks(s)[0].content = [{ type: "paragraph", attrs: blocks(s)[1].attrs, content: [] }]; }, "schema");
      await tamper("anchor text", (s) => { s.proposals[0].oldText = "99"; }, "anchor");
      await tamper("anchor range", (s) => { s.proposals[0].from = 5000; s.proposals[0].to = 5002; }, "anchor");
      await tamper("image ref", (s) => { const img = blocks(s)[0].content.find((i: any) => i.type === "image"); img.attrs.ref = "rId999"; }, "packageRef");
      await tamper("paragraph src", (s) => { blocks(s)[1].attrs.src = 9999; }, "packageRef");
    },
  },
];
