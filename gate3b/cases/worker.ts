// P3b over the Worker (docs/contracts/p3b.md §2, §6) in local workerd, beside a core fed the same calls. Node only.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { fail, type Case } from "../../gate/lib.ts";
import { DIST, Failures, OUT, ROOT, Workerd, ctx, docId, observed, stage } from "../../gate3/lib3.ts";
import { envelopeProblems } from "../../gate3/envelope.ts";
import { Doc, HOSTC, L1, dbOf, kvGet, kvSet, partsGet, utf8 } from "../../gate3/steps/common.ts";

void fileURLToPath;
const PAY = "Payment is due in";
const VISITOR = { kind: "visitor", id: "vis_link", label: "Link visitor" };
export const workerCase: Case = {
  id: "W", section: "worker", title: "mode, clauses, guests, forks, restarts and p1 documents over RPC; every outcome validates against the contract",
  run: async () => {
    const f = new Failures();
    const built = spawnSync("npm", ["run", "build:worker"], { cwd: ROOT, encoding: "utf8", timeout: 300_000 });
    if (built.status !== 0) fail("build:worker: " + (built.stdout + built.stderr).slice(-1500));
    const contract = JSON.parse(readFileSync(DIST + "contract.json", "utf8"));
    for (const m of ["open", "apply", "accept", "reject", "undo", "revertTo"]) f.check(contract.methods[m].errors.includes("ReviewRequired"), m + " lists ReviewRequired");
    observed.length = 0;
    const dir = stage(OUT + "p3b/", { host: HOSTC });
    const w = new Workerd(dir);
    let b = await w.start();
    const find = async (d: Doc, text: string) => (await d.r("find", { text }, "find " + text)).value?.matches?.[0];
    const held = async (r: any, reason: string, actor: string, label: string) => f.check(r.code === "ReviewRequired" && r.details?.reason === reason && r.details?.actor === actor && r.details?.mode === "review", label, r.describe());
    try {
      const d = await Doc.open(f, b, docId("review"), { docx: L1() });
      f.eq((await d.r("describe", {}, "describe")).value?.mode, "review", "Word opens in review");
      const m = await find(d, PAY);
      const text = (await d.r("read", { block: m.block }, "read")).value.blocks[0].text as string;
      const edit = { edits: [{ op: "replace", at: { block: m.block, from: 0, to: 7, expect: "Payment" }, text: "Settlement" }] };
      const h0 = await d.head();
      await held(await d.w("apply", edit, "agent", "agent apply"), "proposalOnly", "agent", "an agent's apply is refused");
      await held(await d.w("apply", edit, "system", "system apply"), "proposalOnly", "system", "the host's apply is refused");
      const p = await d.w("propose", { insert: { after: m.block, blocks: [{ text: "The Client may withhold a disputed amount." }] }, reason: "P3b" }, "agent", "agent inserts a clause");
      const next = (await d.r("view", {}, "view")).value.blocks;
      const at = next.findIndex((x: any) => x.id === m.block);
      const q = await d.w("propose", { strike: { blocks: [next[at + 1].id] } }, "agent", "agent strikes a clause");
      f.check(p.ok && q.ok, "clauses are proposed over RPC", [p.describe(), q.describe()]);
      await d.r("proposals", { status: "pending" }, "proposals");
      await d.r("export", { format: "docx", mode: "tracked" }, "tracked export");
      for (const op of ["accept", "reject"]) await held(await d.w(op, { proposal: p.value.proposal }, "agent", "agent " + op), "humanDecision", "agent", "an agent cannot " + op);
      await held(await d.w("revertTo", { tx: 0 }, "agent", "agent revertTo"), "humanDecision", "agent", "an agent cannot revert");
      // Guests: recorded as people, held to the agent rules.
      for (const [kind, over] of [["grant", {}], ["visitor", { actor: VISITOR }]] as [string, any][]) {
        const c = () => ctx(d.d, "grant", "editor", over);
        let k = kind === "grant" ? 500 : 600;
        await held(await b.call("apply", c(), { requestId: k++, ...edit }), "proposalOnly", kind, kind + " apply");
        for (const op of ["accept", "reject"]) await held(await b.call(op, c(), { requestId: k++, proposal: p.value.proposal }), "humanDecision", kind, kind + " " + op);
        await held(await b.call("undo", c(), { requestId: k++, tx: 1 }), "humanDecision", kind, kind + " undoes an agent's proposal");
        await held(await b.call("revertTo", c(), { requestId: k++, tx: 0 }), "humanDecision", kind, kind + " revertTo");
        const o = await b.call("open", ctx(docId("guest"), "grant", "editor", over), { format: "docx", bytes: L1(), mode: "edit" });
        await held(o, "mode", kind, kind + " opens Word in edit");
      }
      f.eq((await d.head()).tx, h0.tx + 2, "refused writes committed nothing");
      const g = await Doc.open(f, b, docId("guestdoc"), { docx: L1() });
      const gp = await b.call("propose", ctx(g.d, "grant"), { requestId: 1, at: { block: (await find(g, PAY)).block, from: 0, to: 7 }, text: "Settlement" });
      f.check(gp.ok, "a guest may propose", gp.describe());
      const gu = await b.call("undo", ctx(g.d, "grant"), { requestId: 2, tx: 1 });
      f.check(gu.ok, "and withdraw it", gu.describe());
      // Callers cannot choose the mode later, or smuggle core arguments.
      for (const [method, input] of [["apply", { ...edit, mode: "edit" }], ["propose", { at: { match: PAY }, text: "x", mode: "edit" }], ["apply", { ...edit, ctx: { actor: { id: "x", kind: "person" } } }], ["revertTo", { tx: 0, state: {} }], ["create", { mode: "edit" }]] as [string, any][]) {
        const r = await b.call(method, method === "create" ? ctx(docId("c")) : d.ctx("agent"), method === "create" ? input : { requestId: 700, ...input });
        f.check(r.code === "InvalidRequest", method + " with " + Object.keys(input).pop() + " answers InvalidRequest", r.describe());
      }
      f.check((await b.call("open", ctx(docId("m")), { format: "docx", bytes: L1(), mode: "Edit" })).code === "InvalidRequest", "an unknown mode answers InvalidRequest");
      f.check((await b.call("open", ctx(docId("m"), "agent"), { format: "docx", bytes: L1(), mode: "edit" })).code === "ReviewRequired", "an agent cannot open Word in edit");
      f.check((await b.call("open", d.ctx(), { format: "docx", bytes: L1() })).ok, "the same open again is a retry");
      f.check((await b.call("open", d.ctx(), { format: "docx", bytes: L1(), mode: "review" })).ok, "naming the default is the same open");
      f.check((await b.call("open", d.ctx(), { format: "docx", bytes: L1(), mode: "edit" })).code === "DocumentExists", "another mode is another open");
      // People decide.
      await d.w("accept", { proposal: p.value.proposal }, "person", "person accepts the clause");
      await d.w("undo", { tx: (await d.head()).tx }, "person", "person undoes it");
      await d.w("accept", { proposal: p.value.proposal }, "reviewer", "accepted again");
      await d.w("reject", { proposal: q.value.proposal }, "person", "the strike is rejected");
      await d.w("apply", { edits: [{ op: "replace", at: { block: m.block, from: 0, to: 7, expect: "Payment" }, text: "Settlement" }] }, "person", "a person edits directly");
      await d.r("export", { format: "docx", mode: "tracked" }, "tracked export after decisions");
      await d.r("traceInstance", { proposal: p.value.proposal }, "trace");
      // An explicit edit document, a fork, a Markdown upload.
      const e = docId("edit");
      f.check((await b.call("open", ctx(e), { format: "docx", bytes: L1(), mode: "edit" })).ok, "a person opens Word in edit");
      f.eq((await b.call("capabilities", ctx(e), {})).value?.mode, "edit", "edit mode");
      const ea = await b.call("apply", ctx(e, "agent"), { requestId: 1, edits: [{ op: "replace", at: { match: PAY }, text: "Payment falls due in" }] });
      f.check(ea.ok, "an agent edits an edit document", ea.describe());
      const F1 = docId("fork"), F2 = docId("fork2");
      f.check((await b.call("fork", d.ctx("agent"), { requestId: 900, target: ctx(F1, "agent") })).ok, "an agent forks a review document");
      await held(await b.call("apply", ctx(F1, "agent"), { requestId: 1, edits: [{ op: "format", at: { match: "Canal Wharf" }, add: [{ type: "strong" }] }] }), "proposalOnly", "agent", "the fork is still in review");
      f.check((await b.call("fork", ctx(e, "agent"), { requestId: 901, target: ctx(F2, "agent") })).ok, "fork the edit document");
      const md = await b.call("open", ctx(docId("md"), "agent"), { format: "markdown", bytes: utf8("# Terms\n") });
      f.check(md.ok, "Markdown opens", md.describe());
      // Restart: the mode is durable; documents and forks written by chiselkit-doc/p1 still open, in edit.
      await w.stop();
      const older = (doc: string) => {
        const db = dbOf(dir, doc);
        if (!f.check(db, "the stored document is found")) return;
        try {
          const text = (kind: string, key: number) => JSON.parse(new TextDecoder().decode(partsGet(db!, kind, key)!));
          const put = (kind: string, key: number, v: unknown) => { db!.prepare("DELETE FROM parts WHERE kind = ? AND key = ?").run(kind, key); db!.prepare("INSERT INTO parts(kind, key, part, data) VALUES (?, ?, 0, ?)").run(kind, key, utf8(JSON.stringify(v))); };
          for (const kind of ["journal", "detail"]) for (const r of db!.prepare("SELECT DISTINCT key FROM parts WHERE kind = ?").all(kind) as any[]) { const v = text(kind, Number(r.key)); v.release = "chiselkit-doc/p1"; if (v.input) delete v.input.mode; put(kind, Number(r.key), v); }
          for (const r of db!.prepare("SELECT tx FROM snapshots").all() as any[]) { const v = text("snapshot", Number(r.tx)); v.release = "chiselkit-doc/p1"; delete v.mode; put("snapshot", Number(r.tx), v); }
          db!.prepare("UPDATE snapshots SET release = 'chiselkit-doc/p1'").run();
          kvSet(db!, "identity", { ...kvGet(db!, "identity"), release: "chiselkit-doc/p1" });
          const load = kvGet(db!, "load"); delete load.mode; kvSet(db!, "load", load);
        } finally { db!.close(); }
      };
      older(e); older(F2);
      b = await w.start(); d.b = b;
      await d.r("describe", {}, "describe after a restart");
      await held(await d.w("apply", { edits: [{ op: "format", at: { match: "Canal Wharf" }, add: [{ type: "strong" }] }] }, "agent", "agent apply after a restart"), "proposalOnly", "agent", "still refused after a restart");
      await d.r("proposals", {}, "proposals after a restart");
      await held(await b.call("undo", ctx(d.d, "grant"), { requestId: 800, tx: 1 }), "humanDecision", "grant", "a guest cannot undo an old transaction after a restart");
      for (const [x, label] of [[e, "a p1 document"], [F2, "a p1 fork"]]) {
        const v = await b.call("describe", ctx(x), {});
        f.eq(v.value?.mode ?? v.describe(), "edit", label + " opens in edit");
        const r = await b.call("apply", ctx(x, "agent"), { requestId: 50, edits: [{ op: "format", at: { match: "Canal Wharf" }, add: [{ type: "strong" }] }] });
        f.check(r.ok, label + " still takes agent edits", r.describe());
      }
      f.check((await b.call("open", ctx(e), { format: "docx", bytes: L1(), mode: "edit" })).ok, "re-opening a p1 document as edit is a retry");
      void text;
    } finally { await w.stop(); }
    let bad = 0;
    for (const o of observed) { const p = envelopeProblems(o.method, o.raw, contract); if (p.length && bad++ < 10) f.push("outside the contract: " + p[0]); }
    if (f.length) fail(f.length + " failures\n" + f.join("\n"));
  },
};
