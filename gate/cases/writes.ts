import { expected, check, eq, canon, ok, refused, ctx, openCorpus, openMarkdown, findOne, blockText, rng, type Case } from "../lib.ts";

const P = expected.payment;
const L = expected.limits;

/** A viewer that only applies ChangeSets (p1 §7). */
function viewer(view: any) {
  const blocks = new Map<string, any>(view.blocks.map((b: any) => [b.id, b]));
  const children = new Map<string, string[]>(view.children.map((c: any) => [String(c.parent), c.children]));
  return {
    apply(cs: any) {
      check(cs.blocks !== null && cs.structure !== null, "untruncated ChangeSet expected");
      for (const b of cs.blocks) if (b.op === "remove") { blocks.delete(b.id); children.delete(b.id); }
      for (const b of cs.blocks) if (b.op !== "remove") blocks.set(b.id, b.state);
      for (const s of cs.structure) { if (s.children.length) children.set(String(s.parent), s.children); else children.delete(String(s.parent)); }
    },
    state: () => canon({ blocks: [...blocks.values()].sort((a, b) => (a.id < b.id ? -1 : 1)), children: [...children.entries()].sort() }),
  };
}
const full = (view: any) => canon({ blocks: [...view.blocks].sort((a: any, b: any) => (a.id < b.id ? -1 : 1)), children: view.children.map((c: any) => [String(c.parent), c.children]).sort() });

/** Seeded mixed session; returns every successful write value. */
export async function seededSession(api: any, seed: number, steps: number, check_view?: (d: any, v: any) => void) {
  const R = rng(seed);
  const d = await openCorpus(api, "T1", "seeded");
  const writes: any[] = [];
  const words = ["net", "fee", "term", "invoice", "days", "notice"];
  let decisions = 0, undos = 0;
  for (let i = 0; writes.length < steps && i < steps * 20; i++) {
    const view = ok<any>(d.view({}), "view");
    const tbs = view.blocks.filter((b: any) => Array.isArray(b.content) && !b.attrs.locked && !b.content.some((x: any) => !("text" in x)));
    const b = R.pick(tbs) as any;
    const text = b.content.map((x: any) => x.text).join("");
    const from = R.int(text.length + 1), to = from + R.int(Math.min(6, text.length - from) + 1);
    const c = ctx(R.pick(["person", "agent", "reviewer"]), i + 1);
    const head = ok<any>(d.head(), "head");
    const roll = R.int(14);
    let o: any;
    if (roll < 4) o = d.apply({ ctx: c, edits: [{ op: "replace", at: { block: b.id, from, to }, text: R.pick(words) }] });
    else if (roll === 4 && to > from) o = d.apply({ ctx: c, edits: [{ op: "format", at: { block: b.id, from, to }, add: [{ type: R.pick(["strong", "em"]) }] }] });
    else if (roll === 5) o = d.apply({ ctx: c, edits: [{ op: "insertBlock", after: b.id, block: { type: "paragraph", text: R.pick(words) } }] });
    else if (roll === 6) o = d.apply({ ctx: c, edits: [{ op: "removeBlock", block: b.id }] });
    else if (roll === 7 && text.length > 1) o = d.apply({ ctx: c, edits: [{ op: "splitBlock", block: b.id, offset: 1 + R.int(text.length - 1) }] });
    else if (roll === 8) o = d.apply({ ctx: c, edits: [{ op: "joinBlocks", block: b.id }] });
    else if (roll === 9) o = d.apply({ ctx: c, edits: [{ op: "moveBlock", block: b.id, after: (R.pick(tbs) as any).id }] });
    else if (roll === 10) o = d.propose({ ctx: c, at: { block: b.id, from, to }, text: R.pick(words) });
    else if (roll === 11) {
      const open = ok<any>(d.proposals({ status: "pending" }), "pending").proposals;
      if (!open.length) continue;
      const accepting = decisions++ % 2 === 0;
      const live = open.filter((x: any) => !x.stale);
      const p = R.pick(accepting && live.length ? live : open) as any;
      o = accepting ? d.accept({ ctx: c, proposal: p.id }) : d.reject({ ctx: c, proposal: p.id });
    } else if (roll === 12 && head.tx > 0) o = d.undo({ ctx: c, tx: undos++ % 2 === 0 ? head.tx : 1 + R.int(head.tx) });
    else if (roll === 13 && head.tx > 0) o = d.revertTo({ ctx: c, tx: R.int(head.tx) });
    else continue;
    if (!o.ok) { eq(ok<any>(d.head(), "head"), head, "refused write " + o.code + " changed nothing"); continue; }
    writes.push(o.value);
    check(o.value.tx === head.tx + 1 && o.value.changes.tx === o.value.tx, "tx advances by one");
    eq(o.value.changes.digest, ok<any>(d.head(), "head").digest, "ChangeSet digest is the head digest");
    if (check_view) check_view(d, o.value);
  }
  return { d, writes };
}

export const cases: Case[] = [
  {
    id: "W01", section: "§5 writes", title: "a batch is all or nothing",
    run: async (api) => {
      const d = await openMarkdown(api, "alpha\n\nbeta\n");
      const v = ok<any>(d.view({}), "view"), h = ok<any>(d.head(), "head");
      refused(d.apply({ ctx: ctx("person", 1), edits: [{ op: "replace", at: { block: v.blocks[0].id, from: 0, to: 5 }, text: "A" }, { op: "replace", at: { block: "nope", from: 0, to: 0 }, text: "B" }] }), "UnknownBlock", "second edit fails");
      eq(ok<any>(d.head(), "head"), h, "head unchanged");
      eq(ok<any>(d.view({}), "view"), v, "view unchanged");
    },
  },
  {
    id: "W02", section: "§5 writes", title: "batch targets name the pre-batch state and map through earlier entries; overlaps are refused",
    run: async (api) => {
      const d = await openMarkdown(api, "one two three\n");
      const id = ok<any>(d.view({}), "view").blocks[0].id;
      ok(d.apply({ ctx: ctx("person", 1), edits: [{ op: "replace", at: { block: id, from: 0, to: 3 }, text: "1" }, { op: "replace", at: { block: id, from: 8, to: 13, expect: "three" }, text: "3" }] }), "two edits");
      eq(blockText(d, id), "1 two 3", "both applied at pre-batch offsets");
      const r = refused(d.apply({ ctx: ctx("person", 2), edits: [{ op: "replace", at: { block: id, from: 0, to: 3 }, text: "x" }, { op: "replace", at: { block: id, from: 2, to: 5 }, text: "y" }] }), "InvalidEdit", "overlap in one batch");
      eq(r.reason, "overlap", "reason overlap");
      const e = refused(d.apply({ ctx: ctx("person", 3), edits: [{ op: "replace", at: { block: id, from: 0, to: 1, expect: "9" }, text: "x" }] }), "Conflict", "expect mismatch");
      eq(e.reason, "changed", "expect mismatch is a changed conflict");
      refused(d.apply({ ctx: ctx("person", 3), edits: [] }), "InvalidRequest", "empty batch");
    },
  },
  {
    id: "W03", section: "§5 writes", title: "a stale baseTx conflicts on touched blocks and maps forward for disjoint ones",
    run: async (api) => {
      const d = await openMarkdown(api, "alpha\n\nbeta\n");
      const [x, y] = ok<any>(d.view({}), "view").blocks.map((b: any) => b.id);
      const base = ok<any>(d.head(), "head").tx;
      ok(d.apply({ ctx: ctx("person", 1), edits: [{ op: "replace", at: { block: x, from: 0, to: 5 }, text: "ALPHA" }] }), "A edits X");
      const c = refused(d.apply({ ctx: ctx("agent", 2), baseTx: base, edits: [{ op: "replace", at: { block: x, from: 0, to: 1 }, text: "a" }] }), "Conflict", "B edits X at stale base");
      eq([c.reason, c.headTx, c.blocks], ["stale", base + 1, [x]], "conflict details");
      ok(d.apply({ ctx: ctx("agent", 3), baseTx: base, edits: [{ op: "replace", at: { block: y, from: 0, to: 4 }, text: "BETA" }] }), "B edits Y at stale base");
      eq([blockText(d, x), blockText(d, y)], ["ALPHA", "BETA"], "both writes");
      refused(d.apply({ ctx: ctx("agent", 4), baseTx: 99, edits: [{ op: "replace", at: { block: y, from: 0, to: 0 }, text: "z" }] }), "TxOutOfRange", "baseTx past head");
    },
  },
  {
    id: "W04", section: "§5 writes", title: "handles map through other people's edits, and conflict when their text changed or vanished",
    run: async (api) => {
      const d = await openCorpus(api, "T1");
      const h30 = findOne(d, P.old, P.heading).handle;
      const hDelivery = findOne(d, "delivery").handle;
      const hNotice = findOne(d, "Send any billing question");
      ok(d.apply({ ctx: ctx("person", 1), edits: [{ op: "replace", at: { match: P.typo[0] }, text: P.typo[1] }] }), "typo fix");
      const w = ok<any>(d.apply({ ctx: ctx("agent", 2), edits: [{ op: "replace", at: h30, text: P.new }] }), "agent edit through handle");
      eq(blockText(d, findOne(d, "45").block), P.accepted, "45 lands on the mapped range");
      check(w.changes.blocks.length === 1 && w.changes.blocks[0].range.from === P.corrected.indexOf(P.old), "ChangeSet range at the mapped offset");
      ok(d.apply({ ctx: ctx("person", 3), edits: [{ op: "replace", at: { match: "delivery" }, text: "acceptance" }] }), "someone changes delivery");
      const c = refused(d.apply({ ctx: ctx("agent", 4), edits: [{ op: "replace", at: hDelivery, text: "receipt" }] }), "Conflict", "changed text");
      eq(c.reason, "changed", "changed");
      ok(d.apply({ ctx: ctx("person", 5), edits: [{ op: "removeBlock", block: hNotice.block }] }), "paragraph removed");
      const g = refused(d.apply({ ctx: ctx("agent", 6), edits: [{ op: "replace", at: hNotice.handle, text: "x" }] }), "Conflict", "vanished");
      eq(g.reason, "vanished", "vanished");
    },
  },
  {
    id: "W05", section: "§5 writes", title: "handles follow a moved block and the right half of a split",
    run: async (api) => {
      const d = await openMarkdown(api, "first para here\n\nsecond para\n");
      const [p1, p2] = ok<any>(d.view({}), "view").blocks.map((b: any) => b.id);
      const here = findOne(d, "here").handle;
      const para2 = findOne(d, "para", p2).handle;
      ok(d.apply({ ctx: ctx("person", 1), edits: [{ op: "moveBlock", block: p1, after: p2 }] }), "move");
      ok(d.apply({ ctx: ctx("agent", 2), edits: [{ op: "replace", at: here, text: "there" }] }), "through move");
      eq(blockText(d, p1), "first para there", "moved block edited");
      const s = ok<any>(d.apply({ ctx: ctx("person", 3), edits: [{ op: "splitBlock", block: p2, offset: 3 }] }), "split");
      ok(d.apply({ ctx: ctx("agent", 4), edits: [{ op: "replace", at: para2, text: "item" }] }), "through split");
      eq([blockText(d, p2), blockText(d, s.created[0])], ["sec", "ond item"], "right half edited");
    },
  },
  {
    id: "W06", section: "§5 writes", title: "previous restores the content for every edit kind and for accept",
    run: async (api) => {
      const md = "# Head\n\nalpha beta gamma\n\nsecond\n\nthird\n";
      const kinds: [string, (ids: string[]) => any][] = [
        ["replace", (i) => ({ op: "replace", at: { block: i[1], from: 6, to: 10 }, text: [{ text: "BE", marks: [{ type: "strong" }] }, { text: "TA" }] })],
        ["format", (i) => ({ op: "format", at: { block: i[1], from: 0, to: 5 }, add: [{ type: "em" }, { type: "link", href: "https://e.org" }] })],
        ["insertBlock", (i) => ({ op: "insertBlock", before: i[2], block: { type: "heading", level: 3, text: "New" } })],
        ["removeBlock", (i) => ({ op: "removeBlock", block: i[2] })],
        ["splitBlock", (i) => ({ op: "splitBlock", block: i[1], offset: 6 })],
        ["joinBlocks", (i) => ({ op: "joinBlocks", block: i[2] })],
        ["moveBlock", (i) => ({ op: "moveBlock", block: i[3], before: i[0] })],
        ["setBlock", (i) => ({ op: "setBlock", block: i[0], level: 2 })],
      ];
      for (const [name, make] of kinds) {
        const d = await openMarkdown(api, md);
        const i = ok<any>(d.view({}), "view").blocks.map((b: any) => b.id);
        const before = ok<any>(d.head(), "head").contentDigest;
        const w = ok<any>(d.apply({ ctx: ctx("person", 1), edits: [make(i)] }), name);
        check(Array.isArray(w.changes.previous) && w.changes.previous.length > 0, name + ": previous present");
        ok(d.apply({ ctx: ctx("person", 2), edits: w.changes.previous }), name + ": apply previous");
        eq(ok<any>(d.head(), "head").contentDigest, before, name + ": content restored");
      }
      const d = await openMarkdown(api, md);
      const id = ok<any>(d.view({}), "view").blocks[1].id;
      const before = ok<any>(d.head(), "head").contentDigest;
      const p = ok<any>(d.propose({ ctx: ctx("agent", 1), at: { block: id, from: 0, to: 5 }, text: "ALPHA" }), "propose");
      eq(p.changes.previous, [], "propose changes no content");
      const a = ok<any>(d.accept({ ctx: ctx("reviewer", 2), proposal: p.proposal }), "accept");
      ok(d.apply({ ctx: ctx("person", 3), edits: a.changes.previous }), "previous of accept");
      eq(ok<any>(d.head(), "head").contentDigest, before, "accept content restored");
    },
  },
  {
    id: "W07", section: "§7 change data", title: "diffLimit truncates to counts and invalidation; out-of-range limits are refused",
    run: async (api) => {
      const d = await openMarkdown(api, "short\n");
      const id = ok<any>(d.view({}), "view").blocks[0].id;
      const w = ok<any>(d.apply({ ctx: ctx("person", 1), diffLimit: L.minDiffLimit, edits: [{ op: "replace", at: { block: id, from: 0, to: 5 }, text: "x".repeat(3000) }] }), "big edit");
      eq([w.changes.truncated, w.changes.blocks, w.changes.structure, w.changes.invalidate, w.changes.counts.updated], [true, null, null, [id], 1], "truncated change");
      const n = ok<any>(d.apply({ ctx: ctx("person", 2), edits: [{ op: "replace", at: { block: id, from: 0, to: 1 }, text: "y" }] }), "small edit");
      check(n.changes.truncated === undefined && n.changes.blocks.length === 1, "default limit keeps a small change");
      refused(d.apply({ ctx: ctx("person", 3), diffLimit: L.minDiffLimit - 1, edits: [{ op: "replace", at: { block: id, from: 0, to: 1 }, text: "z" }] }), "InvalidRequest", "limit too small");
      refused(d.apply({ ctx: ctx("person", 3), diffLimit: L.maxDiffLimit + 1, edits: [{ op: "replace", at: { block: id, from: 0, to: 1 }, text: "z" }] }), "InvalidRequest", "limit too large");
    },
  },
  {
    id: "W08", section: "§7 change data", title: "seeded 150-write session: a viewer replaying ChangeSets equals view() after every write",
    run: async (api) => {
      const d0 = await openCorpus(api, "T1", "seeded");
      const vw = viewer(ok<any>(d0.view({}), "view 0"));
      const { writes } = await seededSession(api, expected.seeds.changes, 150, (d, v) => {
        vw.apply(v.changes);
        const now = full(ok<any>(d.view({}), "view"));
        if (vw.state() !== now) eq(vw.state(), now, "viewer diverged at tx " + v.tx + " (" + v.changes.kind + ")");
      });
      eq(writes.length, 150, "150 writes");
      const kinds = new Set(writes.map((w) => w.changes.kind));
      for (const k of ["apply", "propose", "accept", "reject", "undo", "revert"]) check(kinds.has(k), "session covers " + k);
      const again = await seededSession(api, expected.seeds.changes, 150);
      eq(again.writes.map((w) => w.changes), writes.map((w) => w.changes), "ChangeSets are deterministic");
    },
  },
  {
    id: "W09", section: "§7 change data", title: "changesSince returns each write's ChangeSet or ChangesUnavailable(gap | size | release)",
    run: async (api) => {
      const { d, writes } = await seededSession(api, 99, 30);
      const head = ok<any>(d.head(), "head").tx;
      const all = ok<any>(d.changesSince({ tx: 0 }), "since 0");
      eq([all.tx, all.changes], [head, writes.map((w) => w.changes)], "since 0 = every ChangeSet");
      eq(ok<any>(d.changesSince({ tx: 10 }), "since 10").changes, writes.filter((w) => w.tx > 10).map((w) => w.changes), "since 10");
      eq(ok<any>(d.changesSince({ tx: head }), "since head").changes, [], "since head");
      refused(d.changesSince({ tx: head + 1 }), "TxOutOfRange", "past head");
      eq(refused(d.changesSince({ tx: 0, maxBytes: 10 }), "ChangesUnavailable", "small maxBytes").reason, "size", "size");
      const big = await openMarkdown(api, "a\n\nb\n");
      const [a] = ok<any>(big.view({}), "view").blocks.map((b: any) => b.id);
      for (let i = 0; i < L.maxChangesSinceTx + 1; i++) ok(big.apply({ ctx: ctx("person", i), edits: [{ op: "replace", at: { block: a, from: 0, to: 1 }, text: i % 2 ? "a" : "b" }] }), "tiny " + i);
      eq(refused(big.changesSince({ tx: 0 }), "ChangesUnavailable", "too many").reason, "gap", "gap");
      eq(ok<any>(big.changesSince({ tx: 1 }), "exactly the cap").changes.length, L.maxChangesSinceTx, "cap allowed");
      ok(big.apply({ ctx: ctx("person", 5000), diffLimit: L.minDiffLimit, edits: [{ op: "replace", at: { block: a, from: 0, to: 1 }, text: "q".repeat(2000) }] }), "truncated write");
      eq(refused(big.changesSince({ tx: L.maxChangesSinceTx }), "ChangesUnavailable", "range with truncated").reason, "size", "truncated → size");
      const md = await openMarkdown(api, "x\n\ny\n", "rel");
      const [x] = ok<any>(md.view({}), "view").blocks.map((b: any) => b.id);
      for (let i = 1; i <= 4; i++) ok(md.apply({ ctx: ctx("person", i), edits: [{ op: "replace", at: { block: x, from: 0, to: 0 }, text: String(i) }] }), "w" + i);
      const log = ok<any>(md.log(), "log").entries.map((e: any) => (e.tx === 1 || e.tx === 2 ? { ...e, release: "chiselkit-doc/p0-test" } : e));
      const old = ok<any>(await api.replayDoc({ source: { kind: "markdown", text: "x\n\ny\n" }, log }), "replay with older release");
      const r = refused(old.changesSince({ tx: 0 }), "ChangesUnavailable", "older release in range");
      eq([r.reason, r.headTx], ["release", 4], "release");
      eq(ok<any>(old.changesSince({ tx: 2 }), "after older release").changes.length, 2, "later txs available");
    },
  },
  {
    id: "W10", section: "§4 reads", title: "head is monotonic; reject changes the review digest only; refusals leave head as is",
    run: async (api) => {
      const d = await openMarkdown(api, "alpha beta\n");
      const id = ok<any>(d.view({}), "view").blocks[0].id;
      const h0 = ok<any>(d.head(), "head");
      eq([h0.tx, h0.release], [0, expected.release], "tx 0 and release");
      check([h0.digest, h0.contentDigest, h0.reviewDigest].every((x) => /^[0-9a-f]{64}$/.test(x)), "SHA-256 hex digests");
      const p = ok<any>(d.propose({ ctx: ctx("agent", 1), at: { block: id, from: 0, to: 5 }, text: "ALPHA" }), "propose");
      const h1 = ok<any>(d.head(), "head");
      check(h1.tx === 1 && h1.contentDigest === h0.contentDigest && h1.reviewDigest !== h0.reviewDigest, "propose: review only");
      ok(d.reject({ ctx: ctx("reviewer", 2), proposal: p.proposal }), "reject");
      const h2 = ok<any>(d.head(), "head");
      check(h2.tx === 2 && h2.contentDigest === h1.contentDigest && h2.reviewDigest !== h1.reviewDigest && h2.digest !== h1.digest, "reject: tx and review digest advance");
      for (const bad of [
        d.apply({ ctx: ctx("person", 3), edits: [{ op: "replace", at: { block: id, from: 0, to: 99 }, text: "x" }] }),
        d.apply({ ctx: { actor: { id: "", kind: "person" }, time: "2026-12-15T12:00:00Z" }, edits: [{ op: "replace", at: { block: id, from: 0, to: 0 }, text: "x" }] }),
        d.apply({ ctx: { actor: ctx("person").actor, time: "2026-12-15 12:00" }, edits: [{ op: "replace", at: { block: id, from: 0, to: 0 }, text: "x" }] }),
        d.apply({ ctx: ctx("person", 3), edits: [{ op: "explode" }] }),
        d.apply(null as any),
      ]) check(!bad.ok && expected.errorCodes.includes(bad.code), "typed refusal: " + bad.code);
      eq(ok<any>(d.head(), "head"), h2, "refusals change nothing");
    },
  },
  {
    id: "W11", section: "§5 writes", title: "revertTo appends one transaction restoring content and review state; it can be undone",
    run: async (api) => {
      const d = await openMarkdown(api, "alpha\n\nbeta\n\ngamma\n");
      const ids = ok<any>(d.view({}), "view").blocks.map((b: any) => b.id);
      const heads = [ok<any>(d.head(), "head")];
      const step = (o: any) => { ok(o, "write"); heads.push(ok<any>(d.head(), "head")); };
      step(d.apply({ ctx: ctx("person", 1), edits: [{ op: "replace", at: { block: ids[0], from: 0, to: 5 }, text: "ALPHA" }] }));
      step(d.propose({ ctx: ctx("agent", 2), at: { block: ids[1], from: 0, to: 4 }, text: "BETA" }));
      step(d.apply({ ctx: ctx("person", 3), edits: [{ op: "removeBlock", block: ids[2] }] }));
      const p = ok<any>(d.proposals({}), "props").proposals[0].id;
      step(d.accept({ ctx: ctx("reviewer", 4), proposal: p }));
      step(d.apply({ ctx: ctx("person", 5), edits: [{ op: "splitBlock", block: ids[0], offset: 2 }] }));
      const v2 = ok<any>(d.view({ at: 2 }), "view at 2");
      const r = ok<any>(d.revertTo({ ctx: ctx("reviewer", 6), tx: 2 }), "revert");
      eq(r.tx, 6, "one new tx");
      const h = ok<any>(d.head(), "head");
      eq([h.contentDigest, h.reviewDigest], [heads[2].contentDigest, heads[2].reviewDigest], "content and review equal tx 2");
      eq(ok<any>(d.view({}), "view").blocks, v2.blocks, "blocks equal tx 2 (ids revived)");
      eq(ok<any>(d.proposals({}), "props").proposals.map((x: any) => x.status), ["pending"], "proposal pending again");
      ok(d.undo({ ctx: ctx("reviewer", 7), tx: 6 }), "undo revert");
      eq(ok<any>(d.head(), "head").contentDigest, heads[5].contentDigest, "undo restores tx 5 content");
      refused(d.revertTo({ ctx: ctx("reviewer", 8), tx: 99 }), "TxOutOfRange", "revert past head");
    },
  },
  {
    id: "W12", section: "§5 writes", title: "undo appends a mapped inverse, refuses dependent work, and restores proposal state",
    run: async (api) => {
      const d = await openMarkdown(api, "alpha\n\nbeta\n");
      const [a, b] = ok<any>(d.view({}), "view").blocks.map((x: any) => x.id);
      ok(d.apply({ ctx: ctx("person", 1), edits: [{ op: "replace", at: { block: a, from: 0, to: 5 }, text: "ALPHA" }] }), "tx1");
      ok(d.apply({ ctx: ctx("person", 2), edits: [{ op: "replace", at: { block: b, from: 0, to: 4 }, text: "BETA" }] }), "tx2");
      ok(d.apply({ ctx: ctx("person", 3), edits: [{ op: "replace", at: { block: a, from: 0, to: 0 }, text: "> " }] }), "tx3 inserts before");
      ok(d.undo({ ctx: ctx("person", 4), tx: 1 }), "undo tx1 through tx3");
      eq([blockText(d, a), blockText(d, b)], ["> alpha", "BETA"], "mapped inverse");
      ok(d.apply({ ctx: ctx("person", 5), edits: [{ op: "replace", at: { block: b, from: 0, to: 4 }, text: "B2" }] }), "tx5 overwrites tx2");
      eq(refused(d.undo({ ctx: ctx("person", 6), tx: 2 }), "Conflict", "dependent").reason, "dependent", "dependent");
      const p = ok<any>(d.propose({ ctx: ctx("agent", 7), at: { block: b, from: 0, to: 2 }, text: "Beta" }), "propose");
      const acc = ok<any>(d.accept({ ctx: ctx("reviewer", 8), proposal: p.proposal }), "accept");
      const u = ok<any>(d.undo({ ctx: ctx("reviewer", 9), tx: acc.tx }), "undo accept");
      eq(blockText(d, b), "B2", "text restored");
      eq(u.changes.review, [{ proposal: p.proposal, from: { status: "accepted", stale: false }, to: { status: "pending", stale: false } }], "proposal reopened");
      ok(d.undo({ ctx: ctx("agent", 10), tx: p.tx }), "undo propose");
      eq(ok<any>(d.proposals({}), "props").proposals.map((x: any) => x.status), ["withdrawn"], "withdrawn");
      refused(d.undo({ ctx: ctx("person", 11), tx: 0 }), "InvalidRequest", "undo import");
    },
  },
  {
    id: "W13", section: "§5 writes", title: "limits: batch size, text length",
    run: async (api) => {
      const d = await openMarkdown(api, "a\n");
      const id = ok<any>(d.view({}), "view").blocks[0].id;
      const e = { op: "replace", at: { block: id, from: 0, to: 0 }, text: "" };
      refused(d.apply({ ctx: ctx("person", 1), edits: Array(L.maxEdits + 1).fill(e) }), "BatchLimitExceeded", "501 edits");
      refused(d.apply({ ctx: ctx("person", 1), edits: [{ ...e, text: "x".repeat(L.maxTextChars + 1) }] }), "TextTooLong", "long text");
      refused(d.propose({ ctx: ctx("agent", 1), at: { block: id, from: 0, to: 1 }, text: "b", reason: "r".repeat(L.maxReasonChars + 1) }), "InvalidRequest", "long reason");
      ok(d.apply({ ctx: ctx("person", 1), edits: [{ ...e, text: "x".repeat(L.maxTextChars) }] }), "text at the limit");
    },
  },
];
