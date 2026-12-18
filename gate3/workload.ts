// The P3 workload (p3 §11): a deterministic, seeded review session of person and agent writes on
// one document, the way CanvasView's people and agents work (read a paragraph, propose a change,
// decide proposals, fix wording directly, format a term, add a paragraph, undo the latest write).
// Runtime-neutral (no node:* imports). The same sequence drives the core in Node and the Worker
// over RPC: a driver supplies the calls, and every write must succeed.

export type Out = { ok: true; value: any } | { ok: false; code: string; message: string; details?: any };
export type Driver = {
  view(): Promise<Out>;
  read(input: Record<string, unknown>): Promise<Out>;
  write(method: "apply" | "propose" | "accept" | "reject" | "undo", input: Record<string, unknown>, who: Who): Promise<Out>;
};
export type Who = "agent" | "person" | "reviewer";
export type Step = { i: number; method: string; who: Who; input: Record<string, unknown>; ms: number; tx: number };

export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SWAPS: [string, string][] = [["shall", "will"], ["reasonable", "appropriate"], ["promptly", "without delay"], ["written", "formal"], ["Client", "Customer"], ["Supplier", "Provider"],
  ["agreement", "contract"], ["the", "that"], ["any", "each"], ["year", "period"], ["programme", "programme of work"], ["regional", "area"], ["customers", "households"], ["network", "system"]];
const REASONS = ["Align with the tender clarifications", "Plain-language review", "Consistent defined terms", "Legal review comment 14", "House style"];

const usable = (b: any) => (b.type === "paragraph" || b.type === "heading") && !b.attrs?.locked
  && Array.isArray(b.content) && b.content.every((c: any) => typeof c.text === "string" || c.type === "hard_break");
const textOf = (b: any) => b.content.map((c: any) => (typeof c.text === "string" ? c.text : "\n")).join("");

/** Runs \`count\` writes. Returns the steps with their timings (ms at the driver) and committed tx. */
export async function runWorkload(d: Driver, seed: number, count: number, now: () => number = () => 0): Promise<Step[]> {
  const r = rng(seed);
  const pick = <T>(xs: T[]): T => xs[Math.floor(r() * xs.length)];
  const must = (o: Out, what: string) => { if (!o.ok) throw new Error("workload " + what + ": " + o.code + " " + o.message); return o.value; };
  const v = must(await d.view(), "view");
  let blocks: string[] = v.blocks.filter((b: any) => usable(b) && textOf(b).length >= 40).map((b: any) => b.id);
  const top: string[] = v.blocks.filter((b: any) => usable(b) && b.parent === null && textOf(b).length >= 40).map((b: any) => b.id);
  const open: { id: string; block: string }[] = [];
  const steps: Step[] = [];
  let lastTx = 0;
  const word = (text: string) => {
    const words = [...text.matchAll(/[A-Za-z]{4,}/g)];
    const w = pick(words);
    return { from: w.index!, to: w.index! + w[0].length, text: w[0] };
  };
  const target = async (avoidOpen: boolean) => {
    for (let tries = 0; tries < 50; tries++) {
      const id = pick(blocks);
      if (avoidOpen && open.some((p) => p.block === id)) continue;
      const rd = must(await d.read({ block: id }), "read");
      const b = rd.blocks[0];
      if (!b || b.type === "code_block" || (b.content ?? []).some((c: any) => c.type)) continue;
      if (b.proposals.length && avoidOpen) continue;
      const w = word(b.text);
      return { id, text: b.text, w };
    }
    throw new Error("workload: no target");
  };
  const swap = (s: string) => {
    for (const [a, b] of SWAPS) { if (s === a) return b; if (s === b) return a; }
    return s.length > 6 ? s.slice(0, -1) + (s.endsWith("e") ? "a" : "e") : s + "s";
  };
  for (let i = 0; i < count; i++) {
    const k = r();
    let method: Step["method"], who: Who, input: Record<string, unknown>;
    if (k < 0.33 || (k < 0.55 && !open.length)) {
      const t = await target(true);
      method = "propose"; who = "agent";
      input = { at: { block: t.id, from: t.w.from, to: t.w.to, expect: t.w.text }, text: swap(t.w.text), reason: pick(REASONS) };
    } else if (k < 0.55) {
      const p = open.shift()!;
      const pr = must(await d.read({ block: p.block }), "read");
      void pr;
      method = r() < 0.6 ? "accept" : "reject"; who = "reviewer";
      input = { proposal: p.id };
    } else if (k < 0.85) {
      const t = await target(false);
      method = "apply"; who = "person";
      input = { edits: [{ op: "replace", at: { block: t.id, from: t.w.from, to: t.w.to, expect: t.w.text }, text: swap(t.w.text) }] };
    } else if (k < 0.92) {
      const t = await target(false);
      method = "apply"; who = "person";
      input = { edits: [{ op: "format", at: { block: t.id, from: t.w.from, to: t.w.to, expect: t.w.text }, add: [{ type: r() < 0.5 ? "strong" : "em" }] }] };
    } else if (k < 0.97) {
      method = "apply"; who = "person";
      input = { edits: [{ op: "insertBlock", after: pick(top), block: { type: "paragraph", text: "Added in review " + (i + 1) + ": the parties will confirm this point in writing before signature." } }] };
    } else {
      method = "undo"; who = "person";
      input = { tx: lastTx };
    }
    const t0 = now();
    let o = await d.write(method as any, input, who);
    if (!o.ok && method === "accept" && o.code === "ProposalStale") {
      method = "reject";
      input = { proposal: input.proposal };
      o = await d.write("reject", input, who);
    }
    const value = must(o, method + " #" + i);
    const ms = now() - t0;
    lastTx = value.tx;
    if (method === "propose" && !value.duplicate) open.push({ id: value.proposal, block: (input.at as any).block });
    if (method === "undo") {
      // An undone propose withdraws its proposal; an undone decision reopens one we no longer track.
      for (const c of value.changes?.review ?? []) if (c.to.status !== "pending") { const j = open.findIndex((p) => p.id === c.proposal); if (j >= 0) open.splice(j, 1); }
    }
    for (const id of value.created ?? []) if (typeof id === "string" && id.startsWith("b")) { blocks.push(id); }
    for (const c of value.changes?.blocks ?? []) if (c.op === "remove") { blocks = blocks.filter((b) => b !== c.id); }
    steps.push({ i, method, who, input, ms, tx: value.tx });
  }
  return steps;
}
