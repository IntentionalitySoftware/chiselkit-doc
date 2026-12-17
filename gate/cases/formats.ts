import { expected, check, eq, canon, ok, refused, ctx, corpus, openCorpus, openMarkdown, findOne, textblocks, docXml, paragraphs, paraTexts, allRevisions, skeleton, sameEntriesExcept, type Case } from "../lib.ts";

const DOCX = ["T1", "T2", "T3", "T4", "C1", "C2", "C3", "C4"];
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);
/** Parsed meaning: block types, attributes other than ids, inline content with marks. */
function meaning(view: any) {
  return view.blocks.map((b: any) => {
    const { id, ...attrs } = b.attrs ?? {};
    return { type: b.type, attrs, content: b.content ?? null };
  });
}
function proj(view: any) {
  return view.blocks.map((b: any) => [b.type, b.attrs?.level ?? b.attrs?.language ?? null, Array.isArray(b.content) ? b.content.map((i: any) => i.text ?? (i.type === "hard_break" ? "\n" : "￼")).join("") : null]);
}

export const cases: Case[] = [
  {
    id: "F01", section: "§9 formats", title: "an untouched export returns the original bytes (tracked always; clean when the file has no revisions)",
    run: async (api) => {
      for (const name of DOCX) {
        const orig = corpus(name + ".docx");
        const d = await openCorpus(api, name);
        const t = ok<any>(await d.exportDocx({ mode: "tracked" }), name + " tracked");
        check(t.untouched === true && same(t.bytes, orig), name + ": tracked untouched = original bytes");
        const c = ok<any>(await d.exportDocx({ mode: "clean" }), name + " clean");
        if (name.startsWith("T")) check(c.untouched === true && same(c.bytes, orig), name + ": clean untouched = original bytes");
        else {
          check(c.untouched === false && !same(c.bytes, orig), name + ": clean differs (pending revisions excluded)");
          eq(allRevisions(c.bytes), [], name + ": clean has no revisions");
          sameEntriesExcept(orig, c.bytes, ["word/document.xml"], name + " clean");
        }
      }
    },
  },
  {
    id: "F02", section: "§9 formats", title: "a direct edit rewrites only its paragraph's XML in word/document.xml",
    run: async (api) => {
      for (const name of DOCX) {
        const E = expected.docxEdits[name];
        const orig = corpus(name + ".docx");
        const d = await openCorpus(api, name);
        ok(d.apply({ ctx: ctx("person", 1), edits: [{ op: "replace", at: { match: E.old }, text: E.new }] }), name + " edit");
        const out = ok<any>(await d.exportDocx({ mode: name.startsWith("C") ? "tracked" : "clean" }), name + " export");
        sameEntriesExcept(orig, out.bytes, ["word/document.xml"], name);
        const a = skeleton(docXml(orig)), b = skeleton(docXml(out.bytes));
        eq(b.frame, a.frame, name + ": framing outside paragraphs unchanged");
        eq(b.paras.length, a.paras.length, name + ": paragraph count");
        const changed = a.paras.map((x, i) => (x === b.paras[i] ? -1 : i)).filter((i) => i >= 0);
        eq(changed.length, 1, name + ": exactly one paragraph changed");
        const before = paragraphs(docXml(orig))[changed[0]], after = paragraphs(docXml(out.bytes))[changed[0]];
        check(before.reject.includes(E.old) && after.reject.includes(E.new) && after.reject === before.reject.replace(E.old, E.new), name + ": paragraph text " + JSON.stringify(after.reject));
        if (E.after) eq(after.accept, E.after, name + ": edited text");
        if (name === "T4") check(after.xml.includes('w:val="ListNumber"'), "T4 keeps its List Number style");
        if (name.startsWith("C")) eq(allRevisions(out.bytes).map((r) => r.id), ["71", "72"], name + ": imported pair kept");
      }
    },
  },
  {
    id: "F03", section: "§9 formats", title: "edit then undo exports the original bytes again",
    run: async (api) => {
      for (const name of ["T1", "C2"]) {
        const orig = corpus(name + ".docx");
        const d = await openCorpus(api, name);
        const w = ok<any>(d.apply({ ctx: ctx("person", 1), edits: [{ op: "replace", at: { match: "30" }, text: "45" }] }), "edit");
        ok(d.undo({ ctx: ctx("person", 2), tx: w.tx }), "undo");
        const t = ok<any>(await d.exportDocx({ mode: "tracked" }), "export");
        check(t.untouched === true && same(t.bytes, orig), name + ": original bytes after undo");
      }
    },
  },
  {
    id: "F04", section: "§9 formats", title: "exports are stable: same state, same bytes; a re-imported export exports itself",
    run: async (api) => {
      const d = await openCorpus(api, "T1");
      ok(d.propose({ ctx: ctx("agent", 0), at: findOne(d, "30", "Payment").handle, text: "45" }), "propose");
      ok(d.apply({ ctx: ctx("person", 1), edits: [{ op: "replace", at: { match: "invoce" }, text: "invoice" }] }), "typo");
      const t1 = ok<any>(await d.exportDocx({ mode: "tracked" }), "export 1");
      const t2 = ok<any>(await d.exportDocx({ mode: "tracked" }), "export 2");
      check(same(t1.bytes, t2.bytes), "repeat export identical");
      const back = ok<any>(await api.openDoc({ ctx: ctx("importer"), idSeed: "again", source: { kind: "docx", bytes: t1.bytes } }), "reimport");
      const t3 = ok<any>(await back.exportDocx({ mode: "tracked" }), "export reimport");
      check(t3.untouched && same(t3.bytes, t1.bytes), "untouched reimport returns the exported bytes");
      const c = ok<any>(await d.exportDocx({ mode: "clean" }), "clean");
      eq(allRevisions(c.bytes), [], "clean has no revisions");
      check(paraTexts(c.bytes).includes(expected.payment.corrected), "clean = accepted content (30, typo fixed)");
    },
  },
  {
    id: "F05", section: "§9 formats", title: "Markdown corpus M1–M4: structure, marks, links, code; export re-imports to the same meaning",
    run: async (api) => {
      for (const name of ["M1", "M2", "M3", "M4"]) {
        const E = expected.markdown[name];
        const d = await openCorpus(api, name);
        const v = ok<any>(d.view({}), "view " + name);
        eq(proj(v), E.blocks, name + ": blocks");
        for (const [text, mark, href] of E.marked) {
          const hit = v.blocks.flatMap((b: any) => b.content ?? []).find((i: any) => i.text === text);
          check(hit && hit.marks?.some((m: any) => m.type === mark && (href === undefined || m.href === href)), name + ": " + text + " has " + mark);
        }
        const md = ok<any>(d.exportMarkdown({}), "export " + name);
        eq(md.omitted, [], name + ": nothing omitted");
        const again = await openMarkdown(api, md.markdown, "re" + name);
        eq(meaning(ok<any>(again.view({}), "view")), meaning(v), name + ": same meaning after round trip");
        eq(ok<any>(again.exportMarkdown({}), "export again").markdown, md.markdown, name + ": export is stable");
      }
    },
  },
  {
    id: "F06", section: "§9 formats", title: "CommonMark samples round-trip by meaning; raw HTML is kept verbatim",
    run: async (api) => {
      for (const [i, sample] of expected.commonmarkSamples.entries()) {
        const d = await openMarkdown(api, sample, "cm" + i);
        const v = ok<any>(d.view({}), "view");
        const md = ok<any>(d.exportMarkdown({}), "export " + i).markdown;
        const again = await openMarkdown(api, md, "cm2" + i);
        eq(meaning(ok<any>(again.view({}), "view")), meaning(v), "sample " + i + " meaning: " + JSON.stringify(md));
        eq(ok<any>(again.exportMarkdown({}), "export again").markdown, md, "sample " + i + " stable");
        if (sample.includes("<div>")) check(md.includes("<div>keep me</div>"), "html verbatim");
      }
    },
  },
  {
    id: "F07", section: "§9 formats", title: "Markdown export of DOCX content needs consent for loss and reports omitted review data",
    run: async (api) => {
      const d = await openCorpus(api, "T1");
      const r = refused(d.exportMarkdown({}), "Lossy", "T1 without consent");
      const kinds = new Set(r.omitted.map((o: any) => o.kind));
      check(kinds.has("image") && kinds.has("table"), "image and table reported: " + JSON.stringify(r.omitted));
      const md = ok<any>(d.exportMarkdown({ allowLossy: true }), "T1 lossy");
      check(/^# Payment$/m.test(md.markdown) && md.markdown.includes("Payment is due in **30** days."), "headings and strong digits");
      const c1 = ok<any>((await openCorpus(api, "C1")).exportMarkdown({ allowLossy: true }), "C1");
      check(c1.omitted.some((o: any) => o.kind === "proposals" && o.count === 1), "C1 reports its pending proposal");
      check(c1.markdown.includes("weekly reporting") && !c1.markdown.includes("monthly"), "clean accepted view");
    },
  },
  {
    id: "F08", section: "§9 formats", title: "DOCX export of inserted, split and removed paragraphs; moves are refused",
    run: async (api) => {
      const orig = corpus("T1.docx");
      const d = await openCorpus(api, "T1");
      const pay = findOne(d, "30", "Payment").block;
      const notice = findOne(d, "Send any billing question").block;
      const last = findOne(d, "Both parties retain").block;
      ok(d.apply({ ctx: ctx("person", 1), edits: [
        { op: "insertBlock", after: pay, block: { type: "paragraph", text: "Late fees apply after 60 days." } },
        { op: "splitBlock", block: notice, offset: 25 },
        { op: "removeBlock", block: last },
      ] }), "structural edits");
      const out = ok<any>(await d.exportDocx({ mode: "clean" }), "export");
      sameEntriesExcept(orig, out.bytes, ["word/document.xml"], "structural export");
      const back = ok<any>(await api.openDoc({ ctx: ctx("importer"), idSeed: "back", source: { kind: "docx", bytes: out.bytes } }), "reimport");
      eq(textblocks(ok<any>(back.view({}), "view")).map((b) => [b.type, b.text]), textblocks(ok<any>(d.view({}), "view")).map((b) => [b.type, b.text]), "reimport equals the model");
      const a = skeleton(docXml(orig)), b = skeleton(docXml(out.bytes));
      const kept = a.paras.filter((x) => b.paras.includes(x)).length;
      eq(kept, a.paras.length - 2, "every paragraph except the split and removed ones is byte-identical");
      const notices = ok<any>(d.find({ text: "Notices" }), "find").matches[0].block;
      const scope = ok<any>(d.find({ text: "Scope" }), "find").matches[0].block;
      ok(d.apply({ ctx: ctx("person", 2), edits: [{ op: "moveBlock", block: notices, before: scope }] }), "move");
      eq(refused(await d.exportDocx({ mode: "clean" }), "ExportUnsupported", "move export").reason, "move", "reason move");
    },
  },
  {
    id: "F09", section: "§9 formats", title: "exports at a past tx",
    run: async (api) => {
      const d = await openCorpus(api, "T1");
      const md0 = ok<any>(d.exportMarkdown({ allowLossy: true }), "md 0").markdown;
      ok(d.apply({ ctx: ctx("person", 1), edits: [{ op: "replace", at: { match: "30" }, text: "45" }] }), "edit");
      check(same(ok<any>(await d.exportDocx({ mode: "tracked", at: 0 }), "docx at 0").bytes, corpus("T1.docx")), "DOCX at 0 = original");
      eq(ok<any>(d.exportMarkdown({ allowLossy: true, at: 0 }), "md at 0").markdown, md0, "Markdown at 0");
      check(paraTexts(ok<any>(await d.exportDocx({ mode: "clean" }), "head").bytes).includes("An invoce is issued on delivery. Payment is due in 45 days."), "head export has the edit");
    },
  },
  {
    id: "F10", section: "§9 formats", title: "DOCX export refuses what it cannot write faithfully",
    run: async (api) => {
      const md = await openMarkdown(api, "# Hi\n\ntext\n");
      eq(refused(await md.exportDocx({ mode: "clean" }), "ExportUnsupported", "markdown source").reason, "noSource", "noSource");
      const d = await openCorpus(api, "T1");
      const pay = findOne(d, "30", "Payment").block;
      ok(d.apply({ ctx: ctx("person", 1), edits: [{ op: "insertBlock", after: pay, block: { type: "code_block", text: "x = 1" } }] }), "code block");
      const r = refused(await d.exportDocx({ mode: "clean" }), "ExportUnsupported", "code block export");
      check(r.reason === "codeBlock" && Array.isArray(r.blocks) && r.blocks.length === 1, "reason codeBlock with the block");
    },
  },
  {
    id: "F11", section: "§9 formats", title: "C2 clean export is the accepted view: imported pending pair excluded, other paragraphs untouched",
    run: async (api) => {
      const orig = corpus("C2.docx");
      const c = ok<any>(await (await openCorpus(api, "C2")).exportDocx({ mode: "clean" }), "clean");
      eq(allRevisions(c.bytes), [], "no revisions");
      check(paraTexts(c.bytes).includes(expected.imported.paragraph.C2), "weekly, not monthly");
      const a = skeleton(docXml(orig)), b = skeleton(docXml(c.bytes));
      eq(b.frame, a.frame, "framing unchanged");
      eq(a.paras.filter((x, i) => x !== b.paras[i]).length, 1, "only the paragraph with the pair changed");
    },
  },
];
