import { expected, check, eq, ok, refused, ctx, corpus, openCorpus, openMarkdown, findOne, blockText, docXml, paragraphs, paraTexts, allRevisions, skeleton, sameEntriesExcept, resolveWithDocxkeun, type Case } from "../lib.ts";

const P = expected.payment;
const inv = (revs: any[]) => revs.map((r) => [r.kind, r.text]);
/** The <w:r> holding exactly this w:t text. */
function runWith(xml: string, text: string): string {
  const re = /<w:r(?=[\s>])[^>]*>((?:(?!<\/w:r>)[\s\S])*?)<\/w:r>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) if (new RegExp("<w:t(?:\\s[^>]*)?>" + text + "</w:t>").test(m[0])) return m[0];
  return "";
}
async function proposePayment(api: any, name: string) {
  const d = await openCorpus(api, name);
  const m = findOne(d, P.old, P.heading);
  const v = ok<any>(d.propose({ ctx: ctx("agent", 0), at: m.handle, text: P.new, reason: P.reason }), "propose 30→45 in " + name);
  check(typeof v.proposal === "string" && v.proposal.length > 0, "propose returns a proposal id");
  return { d, m, p: v.proposal as string, v };
}

export const cases: Case[] = [
  {
    id: "V01", section: "§6 review", title: "first acceptance test on T1: find, propose, typo fix, mapped anchor, tracked export, Word-equal accept/reject, retry",
    run: async (api) => {
      const orig = corpus("T1.docx");
      const d = await openCorpus(api, "T1");
      const outline = ok<any>(d.describe({}), "describe").outline;
      check(outline.some((o: any) => o.text === P.heading), "outline names the Payment heading");
      const m = findOne(d, P.old, P.heading);
      eq(blockText(d, m.block), P.paragraph, "read the payment paragraph");
      const v = ok<any>(d.propose({ ctx: ctx("agent", 0), at: m.handle, text: P.new, reason: P.reason }), "propose");
      const head1 = ok<any>(d.head(), "head");
      const again = ok<any>(d.propose({ ctx: ctx("agent", 5), at: m.handle, text: P.new, reason: P.reason }), "retry");
      eq([again.proposal, again.duplicate], [v.proposal, true], "a retry returns the same proposal, marked duplicate");
      eq(ok<any>(d.head(), "head").tx, head1.tx, "a retry commits nothing");
      ok(d.apply({ ctx: ctx("person", 10), edits: [{ op: "replace", at: { match: P.typo[0] }, text: P.typo[1] }] }), "typo fix");
      const props = ok<any>(d.proposals({}), "proposals").proposals;
      check(props.length === 1, "one proposal");
      const pr = props[0];
      eq([pr.id, pr.status, pr.stale, pr.oldText, pr.newText, pr.author, pr.reason, pr.block, pr.from, pr.to, pr.createdAt, pr.source, pr.authenticated],
        [v.proposal, "pending", false, P.old, P.new, P.author, P.reason, m.block, P.corrected.indexOf(P.old), P.corrected.indexOf(P.old) + 2, P.proposedAt, "core", true], "the proposal still points to 30 after the typo fix");
      eq(blockText(d, m.block), P.corrected, "clean text still says 30 with the typo fixed");
      const tracked = ok<any>(await d.exportDocx({ mode: "tracked" }), "tracked export");
      check(tracked.untouched === false, "tracked export is not untouched");
      const revs = allRevisions(tracked.bytes);
      eq(inv(revs), P.trackedInventory, "del 3, del 0, ins 45");
      check(revs.every((r) => r.author === P.author && r.date === P.proposedAt), "author and proposal time on every revision");
      eq(new Set(revs.map((r) => r.id)).size, 3, "unique revision ids");
      eq([...tracked.revisions[v.proposal]].sort(), revs.map((r) => r.id).sort(), "one proposal id groups all three Word revisions");
      eq(inv(allRevisions(corpus("word/phase0-tracked.docx"))), inv(revs), "same revision inventory as the Word-verified Phase 0 file");
      const accepted = await resolveWithDocxkeun(tracked.bytes, "accept");
      const rejected = await resolveWithDocxkeun(tracked.bytes, "reject");
      eq(paraTexts(accepted), paraTexts(corpus("word/word-accepted.docx")), "Accept All equals desktop Word's accepted file (paragraph texts)");
      eq(paraTexts(rejected), paraTexts(corpus("word/word-rejected.docx")), "Reject All equals desktop Word's rejected file (paragraph texts)");
      check(paraTexts(accepted).includes(P.accepted) && paraTexts(rejected).includes(P.corrected), "45 on accept, 30 on reject, typo fixed in both");
      const r45 = runWith(docXml(accepted), "45");
      check(P.digitRunProps.every((s: string) => r45.includes(s)), "45 keeps the digits' run properties: " + r45);
      sameEntriesExcept(orig, tracked.bytes, ["word/document.xml"], "tracked export keeps numbering, logo, header, footer parts");
      const a = skeleton(docXml(orig)), b = skeleton(docXml(tracked.bytes));
      eq(b.frame, a.frame, "document framing unchanged");
      const changed = a.paras.map((x, i) => (x === b.paras[i] ? -1 : i)).filter((i) => i >= 0);
      eq(changed.map((i) => paragraphs(docXml(orig))[i].accept), [P.paragraph], "only the payment paragraph's XML changed");
    },
  },
  {
    id: "V02", section: "§6 review", title: "a tracked export re-imports as one grouped pending proposal",
    run: async (api) => {
      const { d, p } = await proposePayment(api, "T1");
      const t = ok<any>(await d.exportDocx({ mode: "tracked" }), "tracked export");
      const back = ok<any>(await api.openDoc({ ctx: ctx("importer"), idSeed: "reimport", source: { kind: "docx", bytes: t.bytes } }), "reimport");
      const props = ok<any>(back.proposals({}), "proposals").proposals;
      eq(props.map((x: any) => [x.status, x.oldText, x.newText, x.author, x.authenticated, x.source, x.createdAt, x.actor]),
        [["pending", P.old, P.new, P.author, false, "import", P.proposedAt, null]], "one pending imported proposal");
      eq([...props[0].revisions].sort(), [...t.revisions[p]].sort(), "its Word revision ids");
      eq(blockText(back, props[0].block), P.paragraph, "accepted content excludes the pending insertion");
    },
  },
  {
    id: "V03", section: "§6 review", title: "two pending proposals by one author are decided independently (core and Word ids)",
    run: async (api) => {
      const { d, m, p } = await proposePayment(api, "T1");
      const q = ok<any>(d.propose({ ctx: ctx("agent", 1), at: findOne(d, "delivery").handle, text: "acceptance", reason: "Align with acceptance" }), "second proposal").proposal;
      check(p !== q, "distinct ids");
      const t = ok<any>(await d.exportDocx({ mode: "tracked" }), "tracked export");
      const ids = t.revisions;
      eq(ids[p].length, 3, "first proposal: three revisions");
      eq(ids[q].length, 2, "second proposal: two revisions");
      check(!ids[p].some((x: string) => ids[q].includes(x)), "disjoint revision ids");
      const firstOnly = await resolveWithDocxkeun(t.bytes, "accept", { ids: ids[p] });
      eq(inv(allRevisions(firstOnly)), [["delete", "delivery"], ["insert", "acceptance"]], "accepting the first leaves the second pending");
      check(paraTexts(firstOnly, "reject").includes("An invoce is issued on delivery. Payment is due in 45 days."), "45 accepted, delivery still original");
      const back = ok<any>(await api.openDoc({ ctx: ctx("importer"), idSeed: "reimport", source: { kind: "docx", bytes: firstOnly } }), "reimport");
      eq(ok<any>(back.proposals({}), "proposals").proposals.map((x: any) => [x.oldText, x.newText]), [["delivery", "acceptance"]], "the remaining proposal");
      ok(d.accept({ ctx: ctx("reviewer", 20), proposal: p }), "accept first");
      ok(d.reject({ ctx: ctx("reviewer", 21), proposal: q, reason: "Keep delivery" }), "reject second");
      eq(blockText(d, m.block), "An invoce is issued on delivery. Payment is due in 45 days.", "core text after independent decisions");
      eq(ok<any>(d.proposals({}), "proposals").proposals.map((x: any) => [x.id, x.status]).sort(), [[p, "accepted"], [q, "rejected"]].sort(), "statuses");
    },
  },
  {
    id: "V04", section: "§6 review", title: "a direct change to the target marks the proposal stale; stale blocks accept and tracked export",
    run: async (api) => {
      const { d, m, p } = await proposePayment(api, "T1");
      const w = ok<any>(d.apply({ ctx: ctx("person", 10), edits: [{ op: "replace", at: { match: P.old }, text: P.overlapNew }] }), "direct 30→60");
      eq(w.changes.review, [{ proposal: p, from: { status: "pending", stale: false }, to: { status: "pending", stale: true } }], "ChangeSet reports the stale transition");
      check(ok<any>(d.proposals({}), "proposals").proposals[0].stale === true, "proposal is stale");
      const before = ok<any>(d.head(), "head");
      refused(d.accept({ ctx: ctx("reviewer", 11), proposal: p }), "ProposalStale", "accept stale");
      eq(ok<any>(d.head(), "head"), before, "refused accept changes nothing");
      refused(await d.exportDocx({ mode: "tracked" }), "StaleProposals", "tracked export with a stale proposal");
      const clean = ok<any>(await d.exportDocx({ mode: "clean" }), "clean export");
      check(paraTexts(clean.bytes).includes("An invoce is issued on delivery. Payment is due in 60 days."), "clean export has 60, never 45");
      ok(d.reject({ ctx: ctx("reviewer", 12), proposal: p }), "reject stale");
      const t = ok<any>(await d.exportDocx({ mode: "tracked" }), "tracked export after reject");
      eq(allRevisions(t.bytes), [], "no revisions remain");
      eq(blockText(d, m.block), "An invoce is issued on delivery. Payment is due in 60 days.", "text 60");
    },
  },
  {
    id: "V05", section: "§6 review", title: "overlapping proposals are refused; disjoint ones are fine; noop and code blocks are refused",
    run: async (api) => {
      const { d, m, p } = await proposePayment(api, "T1");
      const at = P.paragraph.indexOf(P.old);
      const h = ok<any>(d.head(), "head");
      refused(d.propose({ ctx: ctx("agent", 1), at: { match: P.old }, text: P.overlapNew }), "ProposalOverlap", "30→60 over 30→45");
      refused(d.propose({ ctx: ctx("agent", 1), at: { block: m.block, from: at + 1, to: at + 1 }, text: "5" }), "ProposalOverlap", "insertion inside 30");
      refused(d.propose({ ctx: ctx("agent2", 1), at: m.handle, text: P.new, reason: P.reason }), "ProposalOverlap", "same change by another actor");
      eq(ok<any>(d.head(), "head"), h, "refusals change nothing");
      ok(d.propose({ ctx: ctx("agent2", 2), at: findOne(d, "days").handle, text: "business days" }), "adjacent disjoint proposal");
      refused(d.propose({ ctx: ctx("agent2", 3), at: findOne(d, "delivery").handle, text: "delivery" }), "InvalidEdit", "noop proposal");
      const md = await openMarkdown(api, "# Ops\n\n```text\nowner: Finance\n```\n");
      const code = ok<any>(md.find({ text: "Finance" }), "find in code").matches[0];
      refused(md.propose({ ctx: ctx("agent", 1), at: code.handle, text: "Legal" }), "InvalidEdit", "proposal in a code block");
      eq(ok<any>(d.proposals({ status: "pending" }), "pending").proposals.length, 2, "two pending");
      check(ok<any>(d.proposals({}), "all").proposals.some((x: any) => x.id === p), "first still there");
    },
  },
  {
    id: "V06", section: "§6 review", title: "C3: a proposal in a table cell exports, resolves and keeps the other author's pair",
    run: async (api) => {
      const { d, m, p } = await proposePayment(api, "C3");
      const view = ok<any>(d.view({}), "view");
      const byId = new Map(view.blocks.map((b: any) => [b.id, b]));
      let cur: any = byId.get(m.block), inCell = false;
      while (cur && cur.parent) { cur = byId.get(cur.parent); if (cur?.type === "table_cell") inCell = true; }
      check(inCell, "target paragraph is inside a table cell");
      const t = ok<any>(await d.exportDocx({ mode: "tracked" }), "tracked export");
      const xml = docXml(t.bytes);
      for (const id of t.revisions[p]) {
        const at = xml.indexOf('w:id="' + id + '"');
        check(at > 0 && xml.lastIndexOf("<w:tc", at) > xml.lastIndexOf("</w:tc>", at), "revision " + id + " sits in a table cell");
      }
      const acc = await resolveWithDocxkeun(t.bytes, "accept", { ids: t.revisions[p] });
      const rej = await resolveWithDocxkeun(t.bytes, "reject", { ids: t.revisions[p] });
      check(paraTexts(acc, "reject").includes("An invoce is issued on delivery. Payment is due in 45 days."), "accept → 45");
      check(paraTexts(rej, "reject").includes(P.paragraph), "reject → 30");
      for (const b of [acc, rej]) eq(allRevisions(b).map((r) => [r.id, r.author]), [["71", "Casey Bell"], ["72", "Casey Bell"]], "Casey Bell's pair stays pending");
    },
  },
  {
    id: "V07", section: "§6 review", title: "C1–C4: imported w:ins/w:del become one pending unauthenticated proposal; accept resolves it in both exports",
    run: async (api) => {
      const I = expected.imported;
      for (const name of I.cases) {
        const orig = corpus(name + ".docx");
        const d = await openCorpus(api, name);
        const props = ok<any>(d.proposals({}), "proposals " + name).proposals;
        eq(props.map((x: any) => [x.status, x.stale, x.oldText, x.newText, x.author, x.authenticated, x.actor, x.source, x.createdAt, [...x.revisions].sort()]),
          [["pending", false, I.oldText, I.newText, I.author, false, null, "import", I.date, I.revisions]], name + ": imported proposal");
        eq(blockText(d, props[0].block), I.paragraph[name], name + ": accepted content keeps the deleted text, not the insertion");
        const t0 = ok<any>(await d.exportDocx({ mode: "tracked" }), name + " tracked untouched");
        check(t0.untouched === true && t0.bytes.length === orig.length && t0.bytes.every((b: number, i: number) => b === orig[i]), name + ": untouched tracked export is the original bytes");
        const tr = ok<any>(d.trace({ proposal: props[0].id }), "trace");
        eq([tr.author, tr.authenticated], [I.author, false], name + ": imported author is not an authenticated identity");
        ok(d.accept({ ctx: ctx("reviewer", 30), proposal: props[0].id }), name + " accept imported");
        eq(blockText(d, props[0].block), I.paragraph[name].replace(I.oldText, I.newText), name + ": accepted text");
        for (const mode of ["clean", "tracked"]) {
          const out = ok<any>(await d.exportDocx({ mode }), name + " " + mode);
          eq(allRevisions(out.bytes), [], name + " " + mode + ": revisions resolved");
          check(paraTexts(out.bytes).includes(I.paragraph[name].replace(I.oldText, I.newText)), name + " " + mode + ": monthly");
          sameEntriesExcept(orig, out.bytes, ["word/document.xml"], name + " " + mode);
        }
      }
    },
  },
  {
    id: "V08", section: "§6 review", title: "C2: the imported pair in the same paragraph survives byte-for-byte next to a new proposal and a direct edit",
    run: async (api) => {
      const orig = corpus("C2.docx");
      const { d, p } = await proposePayment(api, "C2");
      ok(d.apply({ ctx: ctx("person", 10), edits: [{ op: "replace", at: { match: P.typo[0] }, text: P.typo[1] }] }), "typo fix");
      const t = ok<any>(await d.exportDocx({ mode: "tracked" }), "tracked export");
      const ox = docXml(orig), tx = docXml(t.bytes);
      for (const tag of ["w:del", "w:ins"]) {
        const s = ox.indexOf("<" + tag + " w:id=\"" + (tag === "w:del" ? "71" : "72") + "\"");
        const e = ox.indexOf("</" + tag + ">", s) + tag.length + 3;
        check(s > 0 && tx.includes(ox.slice(s, e)), "imported " + tag + " XML preserved verbatim");
      }
      check(t.revisions[p].every((id: string) => id !== "71" && id !== "72"), "new revision ids are fresh");
      eq(new Set(allRevisions(t.bytes).map((r) => r.id)).size, 5, "five unique revision ids");
      const back = ok<any>(await api.openDoc({ ctx: ctx("importer"), idSeed: "reimport", source: { kind: "docx", bytes: t.bytes } }), "reimport");
      eq(ok<any>(back.proposals({}), "proposals").proposals.map((x: any) => [x.author, x.oldText, x.newText]),
        [["Casey Bell", "weekly", "monthly"], [P.author, P.old, P.new]], "two proposals in document order");
    },
  },
  {
    id: "V09", section: "§6 review", title: "C4: insertion takes the first digit's format; rejection restores the mixed sizes",
    run: async (api) => {
      const { d, p } = await proposePayment(api, "C4");
      const t = ok<any>(await d.exportDocx({ mode: "tracked" }), "tracked export");
      const acc = docXml(await resolveWithDocxkeun(t.bytes, "accept", { ids: t.revisions[p] }));
      const rej = docXml(await resolveWithDocxkeun(t.bytes, "reject", { ids: t.revisions[p] }));
      const r45 = runWith(acc, "45");
      check(P.digitRunProps.every((s: string) => r45.includes(s)) && !r45.includes(P.c4ZeroSize), "45 formatted like 3: " + r45);
      check(!runWith(rej, "3").includes(P.c4ZeroSize) && runWith(rej, "0").includes(P.c4ZeroSize), "3 and 0 keep their own sizes after reject");
    },
  },
  {
    id: "V10", section: "§6 review", title: "T2: a heading proposal across a bookmark groups its revisions and keeps the bookmark",
    run: async (api) => {
      const E = expected.docxEdits.T2;
      const d = await openCorpus(api, "T2");
      const m = findOne(d, E.old);
      const p = ok<any>(d.propose({ ctx: ctx("agent", 0), at: m.handle, text: E.new }), "propose in heading").proposal;
      const t = ok<any>(await d.exportDocx({ mode: "tracked" }), "tracked export");
      eq(inv(allRevisions(t.bytes)), expected.t2Inventory, "del Para, del graph, ins Section");
      eq(t.revisions[p].length, 3, "grouped under one proposal");
      check(docXml(t.bytes).includes('w:name="_GoBack"'), "bookmark kept");
      const acc = await resolveWithDocxkeun(t.bytes, "accept");
      eq(paraTexts(acc)[0], E.after, "accept → Heading Section");
      const back = ok<any>(await api.openDoc({ ctx: ctx("importer"), idSeed: "reimport", source: { kind: "docx", bytes: t.bytes } }), "reimport");
      eq(ok<any>(back.proposals({}), "proposals").proposals.map((x: any) => [x.oldText, x.newText]), [[E.old, E.new]], "one proposal on reimport");
    },
  },
  {
    id: "V11", section: "§6 review", title: "accept/reject transitions, closed and unknown proposals, tx and review digest advance",
    run: async (api) => {
      const { d, m, p } = await proposePayment(api, "T1");
      const h0 = ok<any>(d.head(), "head");
      const a = ok<any>(d.accept({ ctx: ctx("reviewer", 20), proposal: p }), "accept");
      eq(a.changes.review, [{ proposal: p, from: { status: "pending", stale: false }, to: { status: "accepted", stale: false } }], "accept transition");
      eq(a.changes.kind, "accept", "ChangeSet kind");
      check(a.changes.blocks.some((b: any) => b.id === m.block && b.op === "update"), "accept updates the block");
      const h1 = ok<any>(d.head(), "head");
      check(h1.tx === h0.tx + 1 && h1.reviewDigest !== h0.reviewDigest && h1.contentDigest !== h0.contentDigest, "accept advances tx, content and review digests");
      refused(d.accept({ ctx: ctx("reviewer", 21), proposal: p }), "ProposalClosed", "accept twice");
      refused(d.reject({ ctx: ctx("reviewer", 21), proposal: p }), "ProposalClosed", "reject accepted");
      refused(d.accept({ ctx: ctx("reviewer", 21), proposal: "nope" }), "ProposalNotFound", "unknown proposal");
      const q = ok<any>(d.propose({ ctx: ctx("agent", 22), at: findOne(d, "delivery").handle, text: "acceptance" }), "propose").proposal;
      const h2 = ok<any>(d.head(), "head");
      const r = ok<any>(d.reject({ ctx: ctx("reviewer", 23), proposal: q, reason: "no" }), "reject");
      eq(r.changes.review, [{ proposal: q, from: { status: "pending", stale: false }, to: { status: "rejected", stale: false } }], "reject transition");
      eq(r.changes.blocks, [], "reject changes no block");
      const h3 = ok<any>(d.head(), "head");
      check(h3.tx === h2.tx + 1 && h3.contentDigest === h2.contentDigest && h3.reviewDigest !== h2.reviewDigest && h3.digest !== h2.digest, "reject advances tx and review digest only");
    },
  },
];
