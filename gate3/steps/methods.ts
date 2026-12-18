// methods (p3 §4): every method over RPC equals the core in Node on the same inputs.
import { Failures, Twin, ctx, docId, withWorkerd, sha, reference } from "../lib3.ts";
import { resolveWithDocxkeun } from "../../gate/lib.ts";
import { runWorkload } from "../workload.ts";
import { Doc, HOSTC, L1, L2, driver, historyReads, exportsEqual, docxParagraphs, utf8 } from "./common.ts";

export async function methods(): Promise<Failures> {
  const f = new Failures();
  await withWorkerd("methods", { host: HOSTC }, async (b) => {
    // ---- the acceptance-test session on L1 (gameplan §5): a person and an agent negotiate.
    const doc = await Doc.open(f, b, docId("accept"), { docx: L1() });
    const fm = await doc.r("find", { text: "Payment is due in" }, "agent finds Payment");
    const m = fm.value?.matches?.[0];
    const rd = await doc.r("read", { block: m?.block }, "agent reads the clause");
    const text: string = rd.value?.blocks?.[0]?.text ?? "";
    const at = text.indexOf("30 days");
    const p45 = await doc.w("propose", { at: { block: m?.block, from: at, to: at + 2, expect: "30" }, text: "45", reason: "Align with the tender clarifications" }, "agent", "agent proposes 30 → 45");
    const fixAt = (await doc.r("find", { text: "reasonable endeavours" }, "find a phrase")).value?.matches?.[0];
    await doc.w("apply", { edits: [{ op: "replace", at: fixAt?.handle, text: "best endeavours" }] }, "person", "person fixes wording directly");
    const tracked = await doc.r("export", { format: "docx", mode: "tracked" }, "tracked export with 30 → 45 pending");
    if (tracked.ok) {
      const acc = docxParagraphs(await resolveWithDocxkeun(tracked.value.bytes, "accept"));
      const rej = docxParagraphs(await resolveWithDocxkeun(tracked.value.bytes, "reject"));
      f.check(acc.some((p) => p.includes("Payment is due in 45 days")), "docxkeun accept-all reads 45 days");
      f.check(rej.some((p) => p.includes("Payment is due in 30 days")), "docxkeun reject-all reads 30 days");
      f.check(acc.some((p) => p.includes("best endeavours")) && rej.some((p) => p.includes("best endeavours")), "the direct fix is in both");
    }
    const props = (await doc.r("proposals", { status: "pending" }, "pending proposals")).value?.proposals ?? [];
    const imported = props.find((p: any) => p.source === "import");
    if (imported) await doc.w("reject", { proposal: imported.id, reason: "Keep the cap" }, "reviewer", "reviewer rejects the imported change");
    await doc.w("accept", { proposal: p45.value?.proposal }, "person", "person accepts 45");
    await doc.r("traceInstance", { proposal: p45.value?.proposal }, "trace of the accepted proposal");
    if (m) await doc.r("traceInstance", { block: m.block }, "trace of the clause");
    if (m) await doc.r("lastEdited", { block: m.block }, "lastEdited of the clause");
    await exportsEqual(doc, undefined, "session");
    await exportsEqual(doc, 1, "session at tx 1");
    await doc.r("changesSince", { tx: 0 }, "session changesSince 0");
    await doc.r("changesSince", { tx: 2, maxBytes: 4096 }, "session changesSince small budget");
    await doc.r("changesSince", { tx: 99 }, "changesSince past the head");
    await doc.r("head", {}, "session head");
    await doc.w("undo", { tx: (await doc.head()).tx }, "person", "undo the acceptance");
    await doc.w("revertTo", { tx: 1 }, "person", "revert to tx 1");
    await doc.w("revertTo", { tx: 0 }, "person", "revert to the import");
    // Core refusals pass through unchanged.
    await doc.w("propose", { at: { match: "no such words" }, text: "x" }, "agent", "NoMatch");
    await doc.w("propose", { at: { match: "the" }, text: "x" }, "agent", "AmbiguousMatch");
    await doc.w("accept", { proposal: "p0000000000" }, "person", "ProposalNotFound");
    await doc.w("apply", { edits: [] }, "person", "empty edits");
    await doc.w("undo", { tx: 9999 }, "person", "undo past the head");
    await doc.r("read", { block: "bnope" }, "UnknownBlock");
    await doc.r("view", { at: 9999 }, "view past the head");
    await doc.r("export", { format: "markdown" }, "markdown export without allowLossy");
    // ---- untouched exports are the upload, byte for byte.
    for (const [name, bytes] of [["L1", L1()], ["L2", L2()]] as [string, Uint8Array][]) {
      const u = await Doc.open(f, b, docId("untouched"), { docx: bytes });
      const t = await u.r("export", { format: "docx", mode: "tracked" }, name + " untouched tracked export");
      f.check(t.ok && t.value.untouched === true && sha(t.value.bytes) === sha(bytes), name + ": untouched tracked export is the upload byte for byte", t.describe());
      await u.r("export", { format: "docx", mode: "clean" }, name + " untouched clean export");
      await u.r("describe", { budget: 100000 }, name + " describe");
      await u.r("capabilities", {}, name + " capabilities");
    }
    // ---- the 300-write workload on L1, with history reads and exports at sampled txs.
    const wl = await Doc.open(f, b, docId("workload"), { docx: L1() });
    try { await runWorkload(driver(wl), 7, 300); } catch (e) { f.push("workload: " + String(e).slice(0, 300)); }
    const head = (await wl.head())?.tx ?? 0;
    for (const tx of [0, 1, 37, 150, head - 1, head]) await historyReads(wl, tx, "workload");
    for (const tx of [0, 150, head]) await exportsEqual(wl, tx, "workload@" + tx);
    const ps = (await wl.r("proposals", {}, "all proposals")).value?.proposals ?? [];
    for (const p of [ps[0], ps[Math.floor(ps.length / 2)], ps[ps.length - 1]].filter(Boolean)) await wl.r("traceInstance", { proposal: p.id }, "workload trace " + p.status);
    const blocks = (await wl.r("view", {}, "workload view")).value?.blocks ?? [];
    for (const bl of blocks.slice(0, 40)) await wl.r("traceInstance", { block: bl.id }, "workload trace block");
    for (const tx of [0, 250, head - 1]) await wl.r("changesSince", { tx }, "workload changesSince " + tx);
    await wl.r("changesSince", { tx: 250, maxBytes: 1024 }, "workload changesSince over budget");
    // ---- Markdown open and export; a leading byte-order mark is skipped.
    const md = "# Service levels\n\nThe Supplier will restore the *Platform* within four hours.\n\n- first item\n- second item\n\n| a | b |\n| - | - |\n| 1 | 2 |\n";
    const mdoc = await Doc.open(f, b, docId("md"), { markdown: md });
    await mdoc.r("export", { format: "markdown" }, "markdown export");
    await mdoc.r("export", { format: "docx", mode: "tracked" }, "docx export of a Markdown document");
    await mdoc.w("propose", { at: { match: "four hours" }, text: "two hours" }, "agent", "markdown propose");
    await mdoc.r("export", { format: "markdown", allowLossy: true }, "markdown export with a proposal");
    const bomId = docId("bom");
    const bom = await b.call("open", ctx(bomId), { format: "markdown", bytes: new Uint8Array([0xef, 0xbb, 0xbf, ...utf8(md)]) });
    const bomTwin = await Twin.open({ kind: "markdown", text: md }, "person", bomId);
    f.check(bom.ok && bom.value.digest === bomTwin.core.head().value.digest, "a BOM-prefixed upload opens like the text without it", bom.describe());
    // ---- a blank create.
    const blank = await Doc.open(f, b, docId("blank"), { blank: true });
    const first = (await blank.r("view", {}, "blank view")).value?.blocks?.[0]?.id;
    await blank.w("apply", { edits: [{ op: "replace", at: { block: first, from: 0, to: 0 }, text: "Minutes of the steering group" }] }, "person", "blank first words");
    await blank.r("export", { format: "markdown" }, "blank markdown export");
    // ---- values carry the engine id.
    const api: any = await reference();
    const cr = await b.call("create", ctx(docId("engine")), {});
    f.check(cr.ok && cr.value.engine === api.RELEASE && Object.keys(cr.value).sort().join() === "digest,engine,tx", "create answers { tx, digest, engine }", cr.describe());
  });
  return f;
}
