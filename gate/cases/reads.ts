import { expected, check, eq, ok, refused, ctx, openCorpus, openMarkdown, findOne, blockText, type Case } from "../lib.ts";

const P = expected.payment;
const L = expected.limits;
const utf8 = (s: string) => new TextEncoder().encode(s).length;

export const cases: Case[] = [
  {
    id: "R01", section: "§4 reads", title: "describe(T1): bounded outline with labels, unsupported regions and head",
    run: async (api) => {
      const d = await openCorpus(api, "T1");
      const v = ok<any>(d.describe({}), "describe");
      eq(v.outline.map((o: any) => ({ text: o.text, level: o.level, label: o.label })), expected.t1.outline, "outline");
      check(v.outline.every((o: any) => typeof o.id === "string" && o.blocks >= 1), "outline ids and section sizes");
      const len = utf8(JSON.stringify(v));
      check(len <= L.defaultDescribeBudget && v.bytes === len, "bytes reported and within the default budget: " + len + " / " + v.bytes);
      const kinds = new Set(v.unsupported.map((u: any) => u.kind));
      check(kinds.has("header") && kinds.has("footer"), "headers and footers reported as preserved");
      const h = ok<any>(d.head(), "head");
      eq([v.tx, v.digest, v.more], [h.tx, h.digest, false], "head and completeness");
      eq(v.proposals, { pending: 0, stale: 0 }, "no proposals");
    },
  },
  {
    id: "R02", section: "§4 reads", title: "describe honours every budget on a 300-section document and refuses out-of-range budgets",
    run: async (api) => {
      let md = "";
      for (let i = 1; i <= 300; i++) md += "## Section " + i + "\n\nBody of section " + i + ".\n\n";
      const d = await openMarkdown(api, md);
      const order = ok<any>(d.view({}), "view").blocks.map((b: any) => b.id);
      for (const budget of [256, 300, 1000, 4000, 100000]) {
        const v = ok<any>(d.describe({ budget }), "describe " + budget);
        const len = utf8(JSON.stringify(v));
        check(len <= budget && v.bytes === len, "budget " + budget + ": " + len);
        const pos = v.outline.map((o: any) => order.indexOf(o.id));
        check(pos.every((p: number, i: number) => p >= 0 && (i === 0 || p > pos[i - 1])), "outline in document order");
        eq(v.more, budget < 100000, "more flag at " + budget);
      }
      eq(ok<any>(d.describe({ budget: 100000 }), "full").outline.length, 300, "full outline at 100k");
      refused(d.describe({ budget: L.minDescribeBudget - 1 }), "InvalidRequest", "budget below minimum");
      refused(d.describe({ budget: L.maxDescribeBudget + 1 }), "InvalidRequest", "budget above maximum");
    },
  },
  {
    id: "R03", section: "§4 reads", title: "find narrows by heading, returns handles, quotes and paths; ambiguous text targets are refused",
    run: async (api) => {
      const d = await openCorpus(api, "T1");
      const all = ok<any>(d.find({ text: P.heading }), "find Payment");
      eq(all.total, expected.t1.paymentFindCount, "Payment appears twice");
      const h = ok<any>(d.head(), "head");
      const amb = refused(d.apply({ ctx: ctx("agent", 1), edits: [{ op: "replace", at: { match: P.heading }, text: "Fees" }] }), "AmbiguousMatch", "ambiguous apply");
      check(amb.count === 2 && Array.isArray(amb.candidates) && amb.candidates.length === 2, "ambiguity details");
      refused(d.propose({ ctx: ctx("agent", 1), at: { match: P.heading }, text: "Fees" }), "AmbiguousMatch", "ambiguous propose");
      eq(ok<any>(d.head(), "head"), h, "refusals change nothing");
      const m = findOne(d, P.old, P.heading);
      eq([m.text, m.path, m.from, m.to], [P.old, [P.heading], P.paragraph.indexOf(P.old), P.paragraph.indexOf(P.old) + 2], "match");
      check(m.quote.before.endsWith("due in ") && m.quote.after.startsWith(" days") && m.quote.before.length <= 40 && m.quote.after.length <= 40, "quote");
      check(typeof m.handle === "string" && m.handle.length > 0, "handle");
      refused(d.find({ text: "x", under: "Nowhere" }), "NoMatch", "unknown heading");
      eq(ok<any>(d.find({ text: "zzz" }), "no hits"), { tx: h.tx, total: 0, matches: [], truncated: false }, "zero matches is a value");
      const two = await openMarkdown(api, "## Terms\n\nx one\n\n## Terms\n\nx two\n");
      refused(two.find({ text: "x", under: "Terms" }), "AmbiguousMatch", "heading text names two headings");
      refused(two.apply({ ctx: ctx("agent", 1), edits: [{ op: "replace", at: { match: "x", under: "Terms" }, text: "y" }] }), "AmbiguousMatch", "ambiguous heading in a target");
    },
  },
  {
    id: "R04", section: "§4 reads", title: "read returns exact text, marks, handle, path and section",
    run: async (api) => {
      const d = await openCorpus(api, "T1");
      const m = findOne(d, P.old, P.heading);
      const b = ok<any>(d.read({ block: m.block }), "read").blocks[0];
      eq([b.id, b.type, b.text, b.path, b.proposals], [m.block, "paragraph", P.paragraph, [P.heading], []], "read block");
      const digits = b.content.find((i: any) => i.text === P.old);
      eq(digits?.marks, P.digitMarks, "the split digit runs read as one strong span");
      const sec = ok<any>(d.read({ under: P.heading }), "read section").blocks.map((x: any) => x.text);
      eq(sec, [P.heading, P.paragraph], "section = heading and its paragraph");
      ok(d.apply({ ctx: ctx("person", 1), edits: [{ op: "replace", at: b.handle, text: "Payment is due on receipt." }] }), "whole-block handle");
      eq(blockText(d, m.block), "Payment is due on receipt.", "replaced");
      refused(d.read({ block: "missing" }), "UnknownBlock", "unknown block");
    },
  },
  {
    id: "R05", section: "§4 reads", title: "handles expire after handleMaxAge transactions; malformed handles are refused",
    run: async (api) => {
      const d = await openMarkdown(api, "keep this\n\nchurn\n");
      const v = ok<any>(d.view({}), "view");
      const h = findOne(d, "this").handle;
      for (let i = 0; i < L.handleMaxAge; i++) ok(d.apply({ ctx: ctx("person", i + 1), edits: [{ op: "replace", at: { block: v.blocks[1].id, from: 0, to: 0 }, text: "c" }] }), "churn " + i);
      ok(d.propose({ ctx: ctx("agent", 999), at: h, text: "that" }), "age " + L.handleMaxAge + " still valid");
      ok(d.apply({ ctx: ctx("person", 1000), edits: [{ op: "replace", at: { block: v.blocks[1].id, from: 0, to: 0 }, text: "c" }] }), "one more");
      refused(d.apply({ ctx: ctx("person", 1001), edits: [{ op: "replace", at: h, text: "that" }] }), "HandleExpired", "expired handle");
      refused(d.apply({ ctx: ctx("person", 1001), edits: [{ op: "replace", at: "not-a-handle", text: "x" }] }), "HandleExpired", "malformed handle");
    },
  },
  {
    id: "R06", section: "§4 reads", title: "ranges that split a grapheme are refused",
    run: async (api) => {
      const G = expected.graphemes;
      const d = await openMarkdown(api, G.text + "\n");
      const id = ok<any>(d.view({}), "view").blocks[0].id;
      eq(blockText(d, id), G.text, "text");
      for (const [from, to] of G.bad) {
        refused(d.apply({ ctx: ctx("person", 1), edits: [{ op: "format", at: { block: id, from, to }, add: [{ type: "strong" }] }] }), "PartialGrapheme", "format " + from + "-" + to);
        refused(d.propose({ ctx: ctx("agent", 1), at: { block: id, from, to }, text: "x" }), "PartialGrapheme", "propose " + from + "-" + to);
      }
      for (const [from, to] of G.good) ok(d.apply({ ctx: ctx("person", 2), edits: [{ op: "format", at: { block: id, from, to }, add: [{ type: "em" }] }] }), "good " + from + "-" + to);
    },
  },
  {
    id: "R07", section: "§4 reads", title: "reads at a past tx answer as then; a handle from the past maps forward or conflicts",
    run: async (api) => {
      const d = await openMarkdown(api, "# H\n\nfirst version\n\nother text\n");
      const v0 = ok<any>(d.view({}), "view 0");
      const old = findOne(d, "other");
      const id = v0.blocks[1].id;
      ok(d.apply({ ctx: ctx("person", 1), edits: [{ op: "replace", at: { block: id, from: 0, to: 13 }, text: "second version" }] }), "rewrite");
      eq(blockText(d, id, 0), "first version", "read at 0");
      eq(blockText(d, id), "second version", "read at head");
      eq(ok<any>(d.find({ text: "first", at: 0 }), "find at 0").total, 1, "find at 0");
      eq(ok<any>(d.find({ text: "first" }), "find at head").total, 0, "find at head");
      eq(ok<any>(d.view({ at: 0 }), "view at 0"), v0, "view at 0");
      eq(ok<any>(d.describe({ at: 0 }), "describe at 0").tx, 0, "describe at 0");
      const past = ok<any>(d.find({ text: "first", at: 0 }), "find at 0").matches[0];
      const c = refused(d.apply({ ctx: ctx("person", 2), edits: [{ op: "replace", at: past.handle, text: "1st" }] }), "Conflict", "past handle over rewritten text");
      eq([c.reason, c.headTx, c.blocks], ["changed", 1, [id]], "conflict details");
      check(typeof c.current === "string" || typeof c.current?.text === "string", "current context returned");
      ok(d.apply({ ctx: ctx("person", 3), edits: [{ op: "replace", at: old.handle, text: "another" }] }), "past handle over untouched text maps forward");
      eq(blockText(d, v0.blocks[2].id), "another text", "mapped");
      refused(d.read({ block: id, at: 99 }), "TxOutOfRange", "at past head");
    },
  },
];
