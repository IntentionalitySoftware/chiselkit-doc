import { expected, check, eq, ok, refused, ctx, openCorpus, openMarkdown, findOne, textblocks, rng, type Case } from "../lib.ts";

const ALL_MD = "# Title\n\nPara with *em*, **strong**, `code`, [link](https://e.org), a break  \nhere ![img](https://e.org/i.png).\n\n> quote\n\n- item one\n- item two\n\n1. first\n\n```ts\nlet x = 1\n```\n\n---\n\n<div>raw</div>\n";
const ids = (view: any) => view.blocks.map((b: any) => b.id);
const unique = (xs: string[]) => new Set(xs).size === xs.length && xs.every((x) => typeof x === "string" && x.length > 0);

export const cases: Case[] = [
  {
    id: "M01", section: "§3 model", title: "schema covers headings, paragraphs, lists, code, quotes, rules, marks, links, breaks, images and opaque HTML; blank doc",
    run: async (api) => {
      const d = await openMarkdown(api, ALL_MD);
      const v = ok<any>(d.view({}), "view");
      const types = new Set(v.blocks.map((b: any) => b.type));
      for (const t of ["heading", "paragraph", "blockquote", "bullet_list", "ordered_list", "list_item", "code_block", "horizontal_rule", "opaque"]) check(types.has(t), "has " + t);
      check(unique(ids(v)), "block ids unique and non-empty");
      const para = v.blocks.find((b: any) => b.type === "paragraph");
      const kinds = para.content.map((i: any) => ("text" in i ? "text" : i.type));
      check(kinds.includes("hard_break") && kinds.includes("image"), "inline break and image");
      const marks = new Set(para.content.flatMap((i: any) => (i.marks ?? []).map((m: any) => m.type)));
      for (const m of ["em", "strong", "code", "link"]) check(marks.has(m), "mark " + m);
      eq(ok<any>(d.verifyIntegrity(), "integrity").ok, true, "integrity ok");
      const blank = ok<any>(await api.openDoc({ ctx: ctx("importer"), idSeed: "blank", source: { kind: "blank" } }), "blank");
      eq(ok<any>(blank.view({}), "view").blocks.map((b: any) => [b.type, b.content]), [["paragraph", []]], "blank is one empty paragraph");
    },
  },
  {
    id: "M02", section: "§3 model", title: "IDs: split keeps left and allocates right, join retires right, move and retype keep, revive only retired",
    run: async (api) => {
      const d = await openMarkdown(api, "# A\n\nalpha beta\n\ngamma\n");
      const [h, p1, p2] = ids(ok<any>(d.view({}), "view"));
      const s = ok<any>(d.apply({ ctx: ctx("person", 1), edits: [{ op: "splitBlock", block: p1, offset: 5 }] }), "split");
      check(s.created.length === 1 && ![h, p1, p2].includes(s.created[0]), "split allocates one new id");
      const r = s.created[0];
      eq(s.changes.lineage, [{ op: "split", block: p1, into: r }], "split lineage");
      eq(textblocks(ok<any>(d.view({}), "view")).map((b) => [b.id, b.text]), [[h, "A"], [p1, "alpha"], [r, " beta"], [p2, "gamma"]], "after split");
      const j = ok<any>(d.apply({ ctx: ctx("person", 2), edits: [{ op: "joinBlocks", block: p1 }] }), "join");
      eq(j.changes.lineage, [{ op: "join", block: p1, retired: r }], "join lineage");
      eq(textblocks(ok<any>(d.view({}), "view")).map((b) => [b.id, b.text]), [[h, "A"], [p1, "alpha beta"], [p2, "gamma"]], "after join");
      ok(d.apply({ ctx: ctx("person", 3), edits: [{ op: "moveBlock", block: p2, before: h }] }), "move");
      eq(ids(ok<any>(d.view({}), "view")), [p2, h, p1], "after move");
      ok(d.apply({ ctx: ctx("person", 4), edits: [{ op: "setBlock", block: p1, type: "heading", level: 2 }] }), "retype");
      eq(ok<any>(d.view({}), "view").blocks.map((b: any) => [b.id, b.type, b.attrs.level ?? null]), [[p2, "paragraph", null], [h, "heading", 1], [p1, "heading", 2]], "after retype");
      refused(d.apply({ ctx: ctx("person", 5), edits: [{ op: "insertBlock", after: p1, block: { type: "paragraph", text: "x", id: p2 } }] }), "InvalidEdit", "a live id cannot be reused");
      const rv = ok<any>(d.apply({ ctx: ctx("person", 6), edits: [{ op: "insertBlock", after: p1, block: { type: "paragraph", text: "back", id: r } }] }), "revive retired id");
      eq(rv.created, [r], "revived id reported");
      check(unique(ids(ok<any>(d.view({}), "view"))), "ids unique");
    },
  },
  {
    id: "M03", section: "§3 model", title: "seeded differential: 300 edits against a hand-written shadow keep every surviving block's ID and text",
    run: async (api) => {
      const R = rng(expected.seeds.ids);
      const words = ["alpha", "beta", "gamma", "delta", "pay", "term", "clause", "fee"];
      const d = await openMarkdown(api, "one two\n\nthree four\n\nfive six\n", "shadow");
      let shadow = textblocks(ok<any>(d.view({}), "view")).map((b) => ({ id: b.id, text: b.text }));
      for (let i = 0; i < 300; i++) {
        const k = R.int(shadow.length), b = shadow[k];
        const kind = R.pick(["replace", "replace", "split", "join", "move", "insert", "remove"]);
        const c = ctx("person", i + 1);
        if (kind === "replace") {
          const from = R.int(b.text.length + 1), to = from + R.int(b.text.length - from + 1), text = R.pick(words) + (R.int(2) ? " " : "");
          ok(d.apply({ ctx: c, edits: [{ op: "replace", at: { block: b.id, from, to }, text }] }), "replace " + i);
          b.text = b.text.slice(0, from) + text + b.text.slice(to);
        } else if (kind === "split" && b.text.length > 1) {
          const off = 1 + R.int(b.text.length - 1);
          const v = ok<any>(d.apply({ ctx: c, edits: [{ op: "splitBlock", block: b.id, offset: off }] }), "split " + i);
          shadow.splice(k + 1, 0, { id: v.created[0], text: b.text.slice(off) });
          b.text = b.text.slice(0, off);
        } else if (kind === "join" && k + 1 < shadow.length) {
          ok(d.apply({ ctx: c, edits: [{ op: "joinBlocks", block: b.id }] }), "join " + i);
          b.text += shadow[k + 1].text;
          shadow.splice(k + 1, 1);
        } else if (kind === "move" && shadow.length > 1) {
          let t = R.int(shadow.length - 1); if (t >= k) t++;
          const after = R.int(2) === 1;
          const target = shadow[t].id;
          ok(d.apply({ ctx: c, edits: [{ op: "moveBlock", block: b.id, [after ? "after" : "before"]: target }] }), "move " + i);
          shadow.splice(k, 1);
          shadow.splice(shadow.findIndex((x) => x.id === target) + (after ? 1 : 0), 0, b);
        } else if (kind === "insert") {
          const text = R.pick(words) + " " + R.pick(words);
          const v = ok<any>(d.apply({ ctx: c, edits: [{ op: "insertBlock", after: b.id, block: { type: "paragraph", text } }] }), "insert " + i);
          shadow.splice(k + 1, 0, { id: v.created[0], text });
        } else if (kind === "remove" && shadow.length > 1) {
          ok(d.apply({ ctx: c, edits: [{ op: "removeBlock", block: b.id }] }), "remove " + i);
          shadow.splice(k, 1);
        } else continue;
        const got = textblocks(ok<any>(d.view({}), "view")).map((x) => ({ id: x.id, text: x.text }));
        eq(got, shadow, "after step " + i + " (" + kind + ")");
      }
      eq(ok<any>(d.verifyIntegrity(), "integrity").ok, true, "integrity after 300 edits");
    },
  },
  {
    id: "M04", section: "§3 model", title: "opaque HTML is preserved and cannot be edited, removed or moved",
    run: async (api) => {
      const d = await openMarkdown(api, "Intro\n\n<div>keep</div>\n\nOutro\n");
      const v = ok<any>(d.view({}), "view");
      const op = v.blocks.find((b: any) => b.type === "opaque");
      check(op && op.attrs.kind === "html", "html block is opaque");
      const h = ok<any>(d.head(), "head");
      refused(d.apply({ ctx: ctx("person", 1), edits: [{ op: "replace", at: { block: op.id, from: 0, to: 0 }, text: "x" }] }), "UnsupportedRange", "edit opaque");
      refused(d.apply({ ctx: ctx("person", 1), edits: [{ op: "removeBlock", block: op.id }] }), "UnsupportedRange", "remove opaque");
      refused(d.apply({ ctx: ctx("person", 1), edits: [{ op: "moveBlock", block: op.id, before: v.blocks[0].id }] }), "UnsupportedRange", "move opaque");
      eq(ok<any>(d.head(), "head"), h, "nothing changed");
      check(ok<any>(d.exportMarkdown({}), "md").markdown.includes("<div>keep</div>"), "exported verbatim");
    },
  },
  {
    id: "M05", section: "§3 model", title: "DOCX preserved regions: headers/footers reported, the anchored logo image cannot be overwritten but text can sit beside it",
    run: async (api) => {
      const t3 = await openCorpus(api, "T3");
      const kinds = new Set(ok<any>(t3.describe({ budget: 100000 }), "describe").unsupported.map((u: any) => u.kind));
      for (const k of expected.t3Unsupported) check(kinds.has(k), "T3 reports " + k);
      const d = await openCorpus(api, "T1");
      const first = ok<any>(d.view({}), "view").blocks.find((b: any) => Array.isArray(b.content) && b.content.some((i: any) => i.type === "image"));
      check(first, "logo is an inline image");
      eq(first.content.filter((i: any) => i.type === "image").length, expected.t1.imageCount, "one image");
      const at = first.content.findIndex((i: any) => i.type === "image");
      check(at === 0, "logo is the first inline");
      refused(d.apply({ ctx: ctx("person", 1), edits: [{ op: "replace", at: { block: first.id, from: 0, to: 1 }, text: "X" }] }), "UnsupportedRange", "overwrite image");
      ok(d.apply({ ctx: ctx("person", 1), edits: [{ op: "replace", at: { block: first.id, from: 1, to: 1 }, text: "X" }] }), "insert beside image");
    },
  },
  {
    id: "M06", section: "§3 model", title: "DOCX tables and numbered clause headings import as structure",
    run: async (api) => {
      const d = await openCorpus(api, "T1");
      const v = ok<any>(d.view({}), "view");
      const types = v.blocks.map((b: any) => b.type);
      for (const t of ["table", "table_row", "table_cell"]) check(types.includes(t), "has " + t);
      const byId = new Map(v.blocks.map((b: any) => [b.id, b]));
      const inCell = textblocks(v).filter((b) => (byId.get((byId.get(b.id) as any).parent) as any)?.type === "table_cell").map((b) => b.text);
      eq(inCell, expected.t1.tableCells, "table cell paragraphs");
      const heads = v.blocks.filter((b: any) => b.type === "heading").map((b: any) => ({ text: b.content.map((i: any) => i.text ?? "").join(""), level: b.attrs.level, label: b.attrs.list?.label, inferred: !!b.attrs.inferred }));
      eq(heads, expected.t1.outline.map((o: any) => ({ ...o, inferred: true })), "numbered bold clause titles are inferred headings");
      const t2 = await openCorpus(api, "T2");
      const h2 = ok<any>(t2.view({}), "view").blocks[0];
      eq([h2.type, h2.attrs.level, !!h2.attrs.inferred], ["heading", 1, false], "Heading 1 style");
      const t4 = await openCorpus(api, "T4");
      const p4 = ok<any>(t4.view({}), "view").blocks[0];
      eq([p4.type, p4.attrs.list?.label], ["paragraph", "1."], "List Number paragraph keeps its label");
    },
  },
];
