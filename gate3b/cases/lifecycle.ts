// P3b clause proposals through their life, and their typed refusals (docs/contracts/p3b.md §3-§5).
import { strToU8, unzipSync, zipSync } from "fflate";
import type { Case } from "../../gate/lib.ts";
import { AGENT, block, check, corpus, ctx, decided, doc, eq, fail, head, manifest, markdown, ok, open, openBytes, outcome, outputs, pending, read, refused, resolve, same, srcOf, texts, tracked, type P } from "./common.ts";

const EVAL = "The parties wish to evaluate", LASTS = "This agreement lasts two years", GOV = "=Governing law", LAWS = "This agreement is governed by";
const NEW = "Notices must be in writing.";
const ins = (d: any, target: any, blocks: any[], who = "agent", sec = 1, extra: any = {}) => d.propose({ ctx: ctx(who, sec), insert: { ...target, blocks }, ...extra });
const strike = (d: any, blocks: string[], who = "agent", sec = 1, extra: any = {}) => d.propose({ ctx: ctx(who, sec), strike: { blocks }, ...extra });
const person = (d: any, edits: any[], sec = 5) => ok<any>(d.apply({ ctx: ctx("person", sec), edits }), "person " + edits[0].op);
const get = (d: any, id: string) => (ok<any>(d.proposals({}), "proposals").proposals as any[]).find((p) => p.id === id) ?? fail("no proposal " + id);
const accept = (d: any, id: string, sec = 20) => ok<any>(d.accept({ ctx: ctx("reviewer", sec), proposal: id }), "accept");
const reject = (d: any, id: string, sec = 20) => ok<any>(d.reject({ ctx: ctx("reviewer", sec), proposal: id }), "reject");
const content = (d: any) => head(d).contentDigest;
/** The texts around the inserted one, to see where it landed. */
const around = (d: any, lit: string) => { const t = texts(d); const i = t.findIndex((x) => x === lit); check(i >= 0, JSON.stringify(lit) + " is not in the document"); return [t[i - 1]?.slice(0, 14), t[i + 1]?.slice(0, 14)]; };
const patch = (bytes: Uint8Array, f: (xml: string) => string) => { const z = unzipSync(bytes); const x = f(new TextDecoder().decode(z["word/document.xml"])); return zipSync({ ...z, "word/document.xml": strToU8(x) }); };

export const cases: Case[] = [
  {
    id: "C1", section: "record", title: "what a clause proposal looks like, and an identical retry",
    run: async (api) => {
      const d = await open(api, "K2");
      const before = head(d);
      const anchor = block(d, EVAL), heading = block(d, "=Term");
      const a = ok<any>(ins(d, { after: anchor }, [{ text: "Notices", like: heading }, { text: NEW }], "agent", 1, { reason: "Tender point 4" }), "insert");
      eq([a.tx, a.changes.counts, a.changes.blocks, a.changes.review.map((r: any) => [r.from, r.to])], [1, { inserted: 0, updated: 0, removed: 0, structure: 0, review: 1 }, [], [[null, { status: "pending", stale: false }]]], "the ChangeSet holds only the proposal");
      eq(head(d).contentDigest, before.contentDigest, "accepted content is unchanged");
      const p = get(d, a.proposal);
      eq([p.block, p.from, p.to, p.oldText, p.newText, p.author, p.source, p.authenticated, p.reason, p.status], [anchor, 0, 0, "", "Notices\n" + NEW, AGENT, "core", true, "Tender point 4", "pending"], "insertion record");
      eq([p.clause.op, p.clause.side, p.clause.blocks.map((b: any) => b.type)], ["insert", "after", ["heading", "paragraph"]], "insertion clause");
      const again = ok<any>(ins(d, { after: anchor }, [{ text: "Notices", like: heading }, { text: NEW }], "agent", 9, { reason: "Tender point 4" }), "retry");
      eq([again.duplicate, again.proposal, again.changes, head(d).tx], [true, a.proposal, null, 1], "an identical retry commits nothing");
      const g = [block(d, GOV), block(d, LAWS)];
      const s = ok<any>(strike(d, g, "agent", 2), "strike");
      const q = get(d, s.proposal);
      eq([q.block, q.from, q.to, q.oldText.split("\n")[0], q.newText, q.clause], [g[0], 0, 0, "Governing law", "", { op: "strike", blocks: g }], "strike record");
      eq(ok<any>(strike(d, g, "agent", 3), "retry").duplicate, true, "an identical strike retry");
      eq(ok<any>(d.read({ block: g[1] }), "read").blocks[0].proposals, [s.proposal], "a struck block names its proposal");
      const text = ok<any>(d.propose({ ctx: ctx("agent", 4), at: { block: heading, from: 0, to: 4 }, text: "Duration" }), "text proposal");
      check(!("clause" in get(d, text.proposal)), "a text proposal has no clause field");
      eq(ok<any>(d.verifyIntegrity({}), "verifyIntegrity").flags, [], "integrity");
      const x = accept(d, a.proposal);
      const now = texts(d), ai = now.findIndex((t) => t.startsWith(EVAL));
      eq([x.changes.counts.inserted, now.slice(ai + 1, ai + 4)], [2, ["Notices", NEW, "Obligations"]], "accepting inserts both paragraphs");
      const t = ok<any>(d.trace({ proposal: a.proposal }), "trace");
      eq([t.status, t.reviewer.actor.name, t.proposer.actor.name], ["accepted", "Lee Park", AGENT], "trace");
    },
  },
  {
    id: "C2", section: "refusals", title: "malformed and impossible targets are refused and change nothing",
    run: async (api) => {
      const d = await open(api, "K2");
      const a = block(d, LASTS), g = block(d, GOV), l = block(d, LAWS), term = block(d, "=Term");
      const table = ok<any>(d.view({}), "view").blocks.find((b: any) => b.type === "table").id;
      const many = Array.from({ length: 501 }, () => ({ text: "x" }));
      const R = (o: any) => d.propose({ ctx: ctx("agent", 1), ...o });
      const T: [string, any, string, string | undefined][] = [
        ["no target", {}, "InvalidRequest", undefined],
        ["text and insert", { at: { block: a, from: 0, to: 4 }, text: "x", insert: { after: a, blocks: [{ text: "x" }] } }, "InvalidRequest", undefined],
        ["insert and strike", { insert: { after: a, blocks: [{ text: "x" }] }, strike: { blocks: [a] } }, "InvalidRequest", undefined],
        ["after and before", { insert: { after: a, before: g, blocks: [{ text: "x" }] } }, "InvalidRequest", undefined],
        ["neither side", { insert: { blocks: [{ text: "x" }] } }, "InvalidRequest", undefined],
        ["no blocks", { insert: { after: a, blocks: [] } }, "InvalidRequest", undefined],
        ["501 blocks", { insert: { after: a, blocks: many } }, "BatchLimitExceeded", undefined],
        ["text not a string", { insert: { after: a, blocks: [{ text: 7 }] } }, "InvalidRequest", undefined],
        ["unknown block field", { insert: { after: a, blocks: [{ text: "x", type: "heading" }] } }, "InvalidRequest", undefined],
        ["blank text", { insert: { after: a, blocks: [{ text: " \t" }] } }, "InvalidEdit", "blank"],
        ["a line break", { insert: { after: a, blocks: [{ text: "one\ntwo" }] } }, "InvalidEdit", "newline"],
        ["a carriage return", { insert: { after: a, blocks: [{ text: "one\rtwo" }] } }, "InvalidEdit", "newline"],
        ["an object character", { insert: { after: a, blocks: [{ text: "one\uFFFC" }] } }, "InvalidEdit", "schema"],
        ["a control character", { insert: { after: a, blocks: [{ text: "one\u0001" }] } }, "InvalidEdit", "schema"],
        ["too much text", { insert: { after: a, blocks: [{ text: "x".repeat(60_000) }, { text: "y".repeat(60_000) }] } }, "TextTooLong", undefined],
        ["unknown anchor", { insert: { after: "bnope", blocks: [{ text: "x" }] } }, "UnknownBlock", undefined],
        ["unknown like", { insert: { after: a, blocks: [{ text: "x", like: "bnope" }] } }, "UnknownBlock", undefined],
        ["a table anchor", { insert: { after: table, blocks: [{ text: "x", like: a }] } }, "UnsupportedRange", "notParagraph"],
        ["a table as like", { insert: { after: a, blocks: [{ text: "x", like: table }] } }, "UnsupportedRange", "notParagraph"],
        ["strike nothing", { strike: { blocks: [] } }, "InvalidRequest", undefined],
        ["strike a string", { strike: { blocks: a } }, "InvalidRequest", undefined],
        ["strike 501", { strike: { blocks: many.map(() => a) } }, "BatchLimitExceeded", undefined],
        ["strike a table", { strike: { blocks: [table] } }, "UnsupportedRange", "notParagraph"],
        ["strike with a gap", { strike: { blocks: [term, g] } }, "InvalidEdit", "notContiguous"],
        ["strike out of order", { strike: { blocks: [l, g] } }, "InvalidEdit", "notContiguous"],
        ["strike one twice", { strike: { blocks: [g, g] } }, "InvalidEdit", "notContiguous"],
        ["strike unknown", { strike: { blocks: ["bnope"] } }, "UnknownBlock", undefined],
        ["a long reason", { strike: { blocks: [g] }, reason: "r".repeat(2001) }, "InvalidRequest", undefined],
      ];
      const before = JSON.stringify([head(d), pending(d)]);
      for (const [label, o, code, reason] of T) { const det = refused(R(o), code, label); if (reason) eq(det.reason, reason, label + ": reason"); }
      eq(JSON.stringify([head(d), pending(d)]), before, "nothing changed");
      const t = await markdown(api, "- only item\n");
      const li = block(t, "=only item");
      eq(refused(strike(t, [li]), "InvalidEdit", "the paragraph a list item needs").reason, "lastChild", "lastChild");
      person(d, [{ op: "replace", at: { block: a, from: 0, to: 4 }, text: "That" }]);
      eq(refused(R({ baseTx: 0, insert: { after: a, blocks: [{ text: "x" }] } }), "Conflict", "baseTx, insert").reason, "stale", "stale");
      eq(refused(R({ baseTx: 0, strike: { blocks: [term, block(d, "That agreement lasts")] } }), "Conflict", "baseTx, strike").reason, "stale", "stale");
    },
  },
  {
    id: "C3", section: "refusals", title: "what a Word file cannot track is refused by reason; the document and its export are untouched",
    run: async (api) => {
      const why = (o: any, reason: string | undefined, label: string) => { const det = refused(o, "UnsupportedRange", label); check(typeof det.block === "string", label + ": names a block"); if (reason) eq(det.reason, reason, label); };
      const k1 = await open(api, "K1"), k2 = await open(api, "K2"), k3 = await open(api, "K3"), k4 = await open(api, "K4"), u2 = await open(api, "U02");
      why(strike(k1, [block(k1, "Each party shall keep")]), "annotation", "a commented paragraph");
      why(strike(k1, [block(k1, "In this agreement, Services means")]), undefined, "a footnote reference");
      why(strike(k3, [block(k3, "Regional results")]), "sectionBreak", "a paragraph ending a section");
      why(strike(k3, [block(k3, "Q3 revenue by region")]), undefined, "a field");
      const title = block(k2, "Mutual Non-Disclosure Agreement");
      why(strike(k2, [title]), "clauseBoundary", "a title directly above a table");
      why(ins(k2, { after: title }, [{ text: NEW, like: block(k2, LASTS) }]), "clauseBoundary", "body text between a title and a table");
      const fee = { block: block(k4, "The fee is a fixed") };
      why(strike(k4, [fee.block]), "paragraphMarkRevision", "a paragraph whose mark another reviewer deleted");
      why(ins(k4, { after: fee.block }, [{ text: NEW }]), "paragraphMarkRevision", "after a paragraph whose mark another reviewer deleted");
      const locked = ok<any>(u2.view({}), "view").blocks.find((b: any) => b.content && b.attrs.locked);
      why(strike(u2, [locked.id]), locked.attrs.locked, "a locked paragraph");
      why(ins(u2, { after: block(u2, "peak is about 29.39 min") }, [{ text: NEW, like: locked.id }]), "notParagraph", "like a locked paragraph");
      const split = patch(corpus("K2"), (x) => { const a = x.indexOf("This agreement lasts"), b = x.indexOf("This agreement is governed"); const s = x.lastIndexOf("<w:r>", a), e = x.lastIndexOf("<w:r>", b); return x.slice(0, s) + '<w:bookmarkStart w:id="901" w:name="span"/>' + x.slice(s, e) + '<w:bookmarkEnd w:id="901"/>' + x.slice(e); });
      const kb = await openBytes(api, split, "p3b-bm");
      why(strike(kb, [block(kb, LASTS)]), "bookmark", "half a bookmark");
      ok(strike(kb, [block(kb, "=Term"), block(kb, LASTS), block(kb, GOV), block(kb, LAWS)]), "the whole bookmark");
      person(k2, [{ op: "insertBlock", after: block(k2, LASTS), block: { type: "paragraph", text: "Dana wrote this." } }]);
      why(ins(k2, { after: block(k2, LASTS) }, [{ text: NEW, like: block(k2, "=Dana wrote this.") }]), "template", "like a paragraph with no source formatting");
      for (const [d, id] of [[k1, "K1"], [k3, "K3"]] as [any, string][]) { eq(head(d).tx, 0, id + ": no transaction"); check(Buffer.compare(Buffer.from((await tracked(d)).bytes), Buffer.from(corpus(id))) === 0, id + ": the export is the source"); }
    },
  },
  {
    id: "C4", section: "overlap", title: "what may and may not be open together",
    run: async (api) => {
      const d = await open(api, "K2");
      const term = block(d, "=Term"), a = block(d, LASTS), g = block(d, GOV), l = block(d, LAWS);
      const s = ok<any>(strike(d, [term, a]), "strike").proposal;
      eq(refused(strike(d, [a, g], "agent2"), "ProposalOverlap", "strike over a strike").proposals, [s], "names it");
      refused(d.propose({ ctx: ctx("agent2", 2), at: { block: a, from: 0, to: 4 }, text: "That" }), "ProposalOverlap", "text in a struck paragraph");
      refused(ins(d, { after: term }, [{ text: NEW }], "agent2"), "ProposalOverlap", "an insertion between struck paragraphs");
      const i = ok<any>(ins(d, { after: a }, [{ text: NEW }]), "a replacement beside the strike").proposal;
      eq(refused(ins(d, { after: a }, [{ text: "Another." }], "agent2"), "ProposalOverlap", "a second insertion there").proposals, [i], "names it");
      refused(ins(d, { before: g }, [{ text: "Another.", like: l }], "agent2"), "ProposalOverlap", "the same place named from the other side");
      const t = ok<any>(d.propose({ ctx: ctx("agent2", 3), at: { block: l, from: 0, to: 4 }, text: "That" }), "text elsewhere").proposal;
      eq(refused(strike(d, [g, l], "agent2"), "ProposalOverlap", "strike over a text proposal").proposals, [t], "names it");
      const e = await open(api, "K2", undefined, "importer", "p3b-c4b");
      ok(ins(e, { after: block(e, "=Term") }, [{ text: NEW, like: block(e, LASTS) }]), "insertion");
      refused(strike(e, [block(e, "=Term"), block(e, LASTS)]), "ProposalOverlap", "a strike around an insertion");
      ok(e.propose({ ctx: ctx("agent2", 3), at: { block: block(e, "=Term"), from: 0, to: 0 }, text: "The " }), "text at the start of the anchor is not the same place");
    },
  },
  {
    id: "C5", section: "anchors", title: "an insertion keeps its place through edits, splits and removals around it",
    run: async (api) => {
      const run = async (label: string, target: (d: any) => any, edits: (d: any) => any[], want: (string | undefined)[]) => {
        const d = await open(api, "K2");
        const id = ok<any>(ins(d, target(d), [{ text: NEW, like: block(d, LASTS) }]), label).proposal;
        person(d, edits(d));
        eq(get(d, id).stale, false, label + ": still open");
        const y = (await tracked(d, label)).bytes;
        accept(d, id);
        eq(around(d, NEW), want, label);
        const got = read(resolve(doc(y), "accept", new Set((await openBytes(api, y, "p3b-c5")).proposals({ status: "pending" }).value.proposals.find((p: any) => p.clause).revisions)).xml).map((p) => p.text);
        // The whole document in order; the core shows preserved inline content (a field) as U+FFFC.
        const file = got.filter((t) => t.trim()), core = texts(d).filter((t) => t.trim());
        eq(file.map((t, i) => (new RegExp("^" + (core[i] ?? "").split("\uFFFC").map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$").test(t) ? core[i] : t)), core, label + ": Word order");
        eq([got[got.indexOf(NEW) - 1]?.slice(0, 14), got[got.indexOf(NEW) + 1]?.slice(0, 14)], want, label + ": in the exported file");
      };
      const after = (l: string) => (d: any) => ({ after: block(d, l) }), before = (l: string) => (d: any) => ({ before: block(d, l) });
      await run("anchor text changes", after(LASTS), (d) => [{ op: "replace", at: { block: block(d, LASTS), from: 0, to: 4 }, text: "Such" }], ["Such agreement", "Governing law"]);
      await run("anchor is split", after(LASTS), (d) => [{ op: "splitBlock", block: block(d, LASTS), offset: 21 }], ["two years from", "Governing law"]);
      await run("anchor is removed", after(LASTS), (d) => [{ op: "removeBlock", block: block(d, LASTS) }], ["Term", "Governing law"]);
      await run("anchor after it is removed", before(GOV), (d) => [{ op: "removeBlock", block: block(d, GOV) }], ["This agreement", "This agreement"]);
      await run("a paragraph is added above", after(LASTS), (d) => [{ op: "insertBlock", before: block(d, "=Term"), block: { type: "paragraph", text: "Above." } }], ["This agreement", "Governing law"]);
      await run("the last paragraph, followed by a person's new one", after(LAWS), (d) => [{ op: "insertBlock", after: block(d, LAWS), block: { type: "paragraph", text: "Below." } }], ["This agreement", "Below."]);
      await run("the following paragraphs are removed", after(LASTS), (d) => [{ op: "removeBlock", block: block(d, GOV) }, { op: "removeBlock", block: block(d, LAWS) }], ["This agreement", undefined]);
      const stale = async (label: string, anchor: string, edits: (d: any) => any[]) => {
        const d = await open(api, "K3");
        const id = ok<any>(ins(d, { after: block(d, anchor) }, [{ text: NEW }]), label).proposal;
        person(d, edits(d));
        eq(get(d, id).stale, true, label + ": stale");
        refused(d.accept({ ctx: ctx("person", 9), proposal: id }), "ProposalStale", label);
        refused(await d.exportDocx({ mode: "tracked" }), "StaleProposals", label);
        reject(d, id);
        ok(await d.exportDocx({ mode: "tracked" }), label + ": exports once decided");
      };
      await stale("its two sides are joined", "Revenue grew 5%", (d) => [{ op: "joinBlocks", block: block(d, "Revenue grew 5%") }]);
      const m = await markdown(api, "one\n\ntwo\n\nthree\n");
      const id = ok<any>(ins(m, { after: block(m, "=one") }, [{ text: NEW }]), "markdown insert").proposal;
      person(m, [{ op: "moveBlock", block: block(m, "=one"), after: block(m, "=three") }]);
      eq(get(m, id).stale, true, "a moved anchor makes it stale");
    },
  },
  {
    id: "C6", section: "anchors", title: "a strike goes stale when a struck paragraph changes, never when its neighbours do",
    run: async (api) => {
      const run = async (label: string, stale: boolean, edits: (d: any) => any[]) => {
        const d = await open(api, "K2");
        const id = ok<any>(strike(d, [block(d, "=Term"), block(d, LASTS)]), label).proposal;
        person(d, edits(d));
        eq(get(d, id).stale, stale, label);
        if (stale) refused(d.accept({ ctx: ctx("person", 9), proposal: id }), "ProposalStale", label);
        else { accept(d, id); check(!texts(d).some((t) => t.startsWith("This agreement lasts")), label + ": struck"); }
      };
      await run("text", true, (d) => [{ op: "replace", at: { block: block(d, LASTS), from: 0, to: 4 }, text: "Such" }]);
      await run("format", true, (d) => [{ op: "format", at: { block: block(d, LASTS), from: 0, to: 4 }, add: [{ type: "strong" }] }]);
      await run("split", true, (d) => [{ op: "splitBlock", block: block(d, LASTS), offset: 21 }]);
      await run("one removed", true, (d) => [{ op: "removeBlock", block: block(d, "=Term") }]);
      await run("a block between", true, (d) => [{ op: "insertBlock", after: block(d, "=Term"), block: { type: "paragraph", text: "Between." } }]);
      await run("a block beside", false, (d) => [{ op: "insertBlock", after: block(d, LASTS), block: { type: "paragraph", text: "Beside." } }]);
      await run("a neighbour edited", false, (d) => [{ op: "replace", at: { block: block(d, GOV), from: 0, to: 9 }, text: "Applicable" }]);
    },
  },
  {
    id: "C7", section: "history", title: "undo, redo, withdraw, revert, replay and restore give the same document, digests and file",
    run: async (api) => {
      const src = { kind: "docx", bytes: corpus("K1") };
      const d = await open(api, "K1");
      const s0 = content(d);
      const i = ok<any>(ins(d, { after: block(d, "These obligations survive") }, [{ text: "Audit", like: block(d, "=Liability") }, { text: NEW }], "agent", 1), "insert");
      const s = ok<any>(strike(d, [block(d, "=Term and termination"), block(d, "Either party may terminate")], "agent2", 2), "strike");
      const a = accept(d, i.proposal, 3); const s1 = content(d);
      const b = accept(d, s.proposal, 4); const s2 = content(d);
      ok(d.undo({ ctx: ctx("person", 5), tx: b.tx }), "undo the strike");
      eq([content(d), get(d, s.proposal).status, get(d, s.proposal).stale], [s1, "pending", false], "the struck paragraphs are back and the proposal is open");
      ok(d.undo({ ctx: ctx("person", 6), tx: a.tx }), "undo the insertion");
      eq([content(d), get(d, i.proposal).status, get(d, i.proposal).stale], [s0, "pending", false], "the inserted paragraphs are gone and the proposal is open");
      const y = (await tracked(d)).bytes;
      accept(d, i.proposal, 7); eq(content(d), s1, "accepted again: the same content");
      accept(d, s.proposal, 8); eq(content(d), s2, "struck again: the same content");
      ok(d.undo({ ctx: ctx("person", 9), tx: head(d).tx }), "undo");
      ok(d.undo({ ctx: ctx("person", 10), tx: head(d).tx }), "redo by undoing the undo");
      eq([content(d), get(d, s.proposal).status], [s2, "accepted"], "redone");
      ok(d.revertTo({ ctx: ctx("person", 11), tx: 2 }), "revertTo");
      eq([content(d), pending(d).filter((p) => p.clause).length], [s0, 2], "reverted with both open");
      check(Buffer.compare(Buffer.from((await tracked(d)).bytes), Buffer.from(y)) === 0, "the same tracked file after revertTo");
      ok(d.undo({ ctx: ctx("agent", 12), tx: 1 }), "the agent withdraws its insertion");
      eq(get(d, i.proposal).status, "withdrawn", "withdrawn");
      const log = JSON.parse(JSON.stringify(ok<any>(d.log({}), "log").entries));
      const r = ok<any>(await api.replayDoc({ source: src, log }), "replay");
      eq(head(r), head(d), "replay head");
      const snap = JSON.parse(JSON.stringify(ok<any>(d.snapshot({ at: 4 }), "snapshot")));
      const q = ok<any>(await api.restoreDoc({ source: src, snapshot: snap }), "restore");
      eq([content(q), get(q, s.proposal).status], [s2, "accepted"], "restored");
      const x1 = ok<any>(await d.exportDocx({ mode: "tracked", at: 4 }), "export").bytes, x2 = (await tracked(q)).bytes, x3 = ok<any>(await r.exportDocx({ mode: "tracked", at: 4 }), "export").bytes;
      eq([x2, x3], [x1, x1], "the same bytes from history, a restored core and a replayed core");
      eq(ok<any>(d.verifyIntegrity({}), "verifyIntegrity").flags, [], "integrity");
    },
  },
  {
    id: "C8", section: "together", title: "K2: the last clause struck and its replacement inserted after it; each of the four decisions, by three readers",
    run: async (api) => {
      const src = corpus("K2"), S = srcOf("K2");
      const d = await open(api, "K2");
      const g = block(d, GOV), l = block(d, LAWS);
      const i = ok<any>(ins(d, { after: l }, [{ text: "Jurisdiction", like: g }, { text: "The courts of England decide any dispute." }], "agent2", 2), "replacement").proposal;
      const s = ok<any>(strike(d, [g, l]), "strike the last clause").proposal;
      const ex = await tracked(d);
      outputs.set("C8", { bytes: ex.bytes, source: src });
      const gi = S.findIndex((p) => p.text.trim() === "Governing law");
      const I = { at: gi + 2, blocks: [{ text: "Jurisdiction", like: gi }, { text: "The courts of England decide any dispute.", like: gi + 1 }] }, K = { from: gi, to: gi + 1 };
      for (const [ia, sa] of [[true, true], [true, false], [false, true], [false, false]]) {
        const label = "insertion " + (ia ? "accepted" : "rejected") + ", strike " + (sa ? "accepted" : "rejected");
        const want = outcome(S, ia ? I : null, sa ? K : null);
        for (const order of [[0, 1], [1, 0]]) {
          let xml = doc(ex.bytes);
          for (const k of order) { const r = resolve(xml, (k === 0 ? ia : sa) ? "accept" : "reject", new Set(ex.revisions[k === 0 ? i : s])); eq(r.dangling, [], label + ": dangling"); xml = r.xml; }
          same(read(xml), want, label + " (gate resolver, order " + order + ")");
        }
        const c = await openBytes(api, ex.bytes, "p3b-c8");
        const ps = pending(c);
        const ci = ps.find((p) => p.clause?.op === "insert"), cs = ps.find((p) => p.clause?.op === "strike");
        ok(c[ia ? "accept" : "reject"]({ ctx: ctx("person", 5), proposal: ci.id }), label);
        ok(c[sa ? "accept" : "reject"]({ ctx: ctx("person", 6), proposal: cs.id }), label);
        const y = (await tracked(c, label)).bytes;
        same(read(doc(y)), want, label + " (core after re-import)");
        outputs.set("C8-" + ia + "-" + sa, { bytes: y, source: src });
      }
      await decided(ex.bytes, [...ex.revisions[i], ...ex.revisions[s]], "accept", outcome(S, I, K), "both");
      await decided(ex.bytes, [...ex.revisions[i], ...ex.revisions[s]], "reject", S, "neither");
      const w = await open(api, "K2");
      ok(strike(w, [block(w, GOV), block(w, LAWS)]), "strike the last clause");
      eq(refused(ins(w, { after: block(w, LASTS) }, [{ text: NEW }]), "UnsupportedRange", "in front of a clause struck at the end").reason, "clauseBoundary", "the mark between them is spoken for");
    },
  },
  {
    id: "C9", section: "together", title: "a second person's edits around open clauses, before and after re-import",
    run: async (api) => {
      const src = corpus("K2");
      const d = await open(api, "K2");
      const id = ok<any>(ins(d, { after: block(d, LAWS) }, [{ text: NEW }]), "at the end").proposal;
      const ex = await tracked(d);
      const c = await openBytes(api, ex.bytes, "p3b-c9");
      const p = pending(c).find((x) => x.clause)!;
      for (const e of [{ op: "splitBlock", block: block(c, LAWS), offset: 5 }, { op: "joinBlocks", block: block(c, GOV) }, { op: "removeBlock", block: block(c, LAWS) }]) eq(refused(c.apply({ ctx: ctx("person", 2), edits: [e] }), "UnsupportedRange", e.op).reason, "paragraphMarkRevision", e.op + " on the paragraph holding the clause's mark");
      person(c, [{ op: "replace", at: { block: block(c, LAWS), from: 0, to: 4 }, text: "Our" }, { op: "insertBlock", after: block(c, LAWS), block: { type: "paragraph", text: "Dana's last word." } }, { op: "insertBlock", before: block(c, GOV), block: { type: "paragraph", text: "Dana above." } }]);
      const y = await tracked(c);
      outputs.set("C9", { bytes: y.bytes, source: ex.bytes });
      eq(y.revisions[p.id], p.revisions, "the open clause keeps its Word IDs");
      const T = (dec: "accept" | "reject") => read(resolve(doc(y.bytes), dec, new Set(p.revisions)).xml).map((x) => x.text).slice(-5).map((t) => t.slice(0, 14));
      eq(T("accept"), ["Dana above.", "Governing law", "Our agreement ", NEW.slice(0, 14), "Dana's last wo"], "accepted beside the person's edits");
      eq(T("reject").slice(-4), ["Dana above.", "Governing law", "Our agreement ", "Dana's last wo"], "rejected beside the person's edits");
      reject(c, p.id);
      ok(c.apply({ ctx: ctx("person", 30), edits: [{ op: "splitBlock", block: block(c, "Our agreement is governed"), offset: 4 }] }), "free to split once decided");
      // Later edits that leave no way to write the clause.
      const e = await open(api, "K2");
      const q = ok<any>(ins(e, { after: block(e, GOV) }, [{ text: NEW, like: block(e, LASTS) }]), "between heading and body").proposal;
      person(e, [{ op: "removeBlock", block: block(e, LAWS) }]);
      eq(refused(await e.exportDocx({ mode: "tracked" }), "ExportUnsupported", "body text after a last heading").reason, "clauseBoundary", "reason");
      ok(await e.exportDocx({ mode: "clean" }), "a clean export still works");
      accept(e, q); ok(await e.exportDocx({ mode: "tracked" }), "and so does a decided one");
      void id; void src;
    },
  },
  {
    id: "C10", section: "exports", title: "a clean export holds accepted content only: no pending insertion, struck text kept, no trace of either",
    run: async (api) => {
      // A clean export settles other reviewers' open changes as rejected (p1 §9).
      const S = srcOf("K2").map((p) => ({ ...p, pending: p.text }));
      const d = await open(api, "K2");
      const i = ok<any>(ins(d, { after: block(d, EVAL) }, [{ text: NEW }]), "insert").proposal, s = ok<any>(strike(d, [block(d, GOV), block(d, LAWS)]), "strike").proposal;
      const clean = async (x: any) => ok<any>(await x.exportDocx({ mode: "clean" }), "clean").bytes as Uint8Array;
      const a = await clean(d);
      same(read(doc(a)), S, "nothing accepted: the source's own text");
      const back = await openBytes(api, (await tracked(d)).bytes, "p3b-c10");
      const b = await clean(back);
      same(read(doc(b)), S, "clean export of a re-import with open clauses");
      check(!/<w:(ins|del)\b|w:rsidDel=/.test(doc(b)), "no revision left");
      outputs.set("C10-clean", { bytes: b, source: corpus("K2") });
      accept(d, i); accept(d, s, 21);
      const c = await clean(d);
      outputs.set("C10-accepted", { bytes: c, source: corpus("K2") });
      const li = S.findIndex((p) => p.text.startsWith(EVAL)), gi = S.findIndex((p) => p.text.trim() === "Governing law");
      same(read(doc(c)), outcome(S, { at: li + 1, blocks: [{ text: NEW, like: li }] }, { from: gi, to: gi + 1 }), "clean export after accepting both");
      check(!/<w:(ins|del)\b/.test(doc(c)), "no revision left");
    },
  },
  {
    id: "C11", section: "markdown", title: "clauses in a Markdown document",
    run: async (api) => {
      const d = await markdown(api, "# Terms\n\nPay in 30 days.\n\n## Law\n\nEnglish law applies.\n");
      const i = ok<any>(ins(d, { before: block(d, "=Law") }, [{ text: "Audit", like: block(d, "=Law") }, { text: "One audit a year.", like: block(d, "Pay in 30") }]), "insert").proposal;
      const s = ok<any>(strike(d, [block(d, "=Law"), block(d, "English law")], "agent2"), "strike").proposal;
      eq(texts(d), ["Terms", "Pay in 30 days.", "Law", "English law applies."], "pending");
      accept(d, i); accept(d, s, 21);
      eq(ok<any>(d.exportMarkdown({}), "markdown").markdown.trim(), "# Terms\n\nPay in 30 days.\n\n## Audit\n\nOne audit a year.", "accepted");
      ok(d.undo({ ctx: ctx("person", 22), tx: 4 }), "undo the strike");
      eq(texts(d).length, 6, "restored");
    },
  },
  {
    id: "C12", section: "recognition", title: "only an intact Doc clause is offered as one: the corpus has none, and a changed one falls back without loss",
    run: async (api) => {
      for (const id of [...manifest.map((m) => m.id), "L1"]) eq(pending(await open(api, id)).filter((p) => p.clause).length, 0, id + ": no clause proposals in an untouched corpus file");
      const d = await open(api, "K2");
      ok(ins(d, { after: block(d, EVAL) }, [{ text: "Notices", like: block(d, "=Term") }, { text: NEW }]), "insert");
      ok(strike(d, [block(d, GOV), block(d, LAWS)]), "strike");
      const y = (await tracked(d)).bytes;
      const n = async (bytes: Uint8Array, label: string) => {
        const c = await openBytes(api, bytes, "p3b-c12");
        check(Buffer.compare(Buffer.from((await tracked(c, label)).bytes), Buffer.from(bytes)) === 0, label + ": untouched export");
        const ps = pending(c);
        const p = ps[0];
        if (p) { ok(c.reject({ ctx: ctx("person", 3), proposal: p.id }), label + ": still decidable"); ok(await c.exportDocx({ mode: "tracked" }), label + ": still exports"); }
        return ps.filter((x) => x.clause).map((x) => x.clause.op).sort();
      };
      eq(await n(y, "intact"), ["insert", "strike"], "intact");
      eq(await n(patch(y, (x) => x), "re-zipped"), ["insert", "strike"], "re-zipped");
      eq(await n(patch(y, (x) => x.replace("Notices must be in writing.", "Notices may be oral.")), "text changed"), ["strike"], "inserted text changed");
      eq(await n(patch(y, (x) => { const i = x.lastIndexOf("</w:delText>"); return x.slice(0, i) + " Really." + x.slice(i); }), "struck text changed"), ["insert"], "struck text changed");
      eq(await n(patch(y, (x) => x.replace('w:author="' + AGENT + '"', 'w:author="Somebody Else"')), "author changed"), ["strike"], "one author changed");
      eq(await n(patch(y, (x) => x.replace(/ w:rsidR="[^"]*"/g, "").replace(/ w:rsidDel="[^"]*"/g, "")), "save IDs dropped"), [], "save IDs dropped");
      const m = /<w:p [^>]*w:rsidR="[^"]*"[^>]*>(?:(?!<\/w:p>)[\s\S])*Notices must be in writing\.[\s\S]*?<\/w:p>/;
      check(m.test(doc(y)), "the inserted paragraph is found");
      eq(await n(patch(y, (x) => x.replace(m, "")), "one paragraph of it gone"), ["strike"], "one paragraph of it gone");
    },
  },
];
void ({} as P);
