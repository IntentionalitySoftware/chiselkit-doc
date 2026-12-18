// envelope (p3 §2, §10): malformed calls resolve to typed failures; every outcome of the run validates.
import { readFileSync } from "node:fs";
import { DIST, Failures, METHODS, ctx, docId, withWorkerd, observed } from "../lib3.ts";
import { envelopeProblems } from "../envelope.ts";
import { HOSTC, L1 } from "./common.ts";
import { sampleInput } from "./tenancy.ts";

export async function envelope(): Promise<Failures> {
  const f = new Failures();
  let contract: any = null;
  try { contract = JSON.parse(readFileSync(DIST + "contract.json", "utf8")); } catch { f.push("dist/contract.json is readable"); }
  await withWorkerd("envelope", { host: HOSTC }, async (b) => {
    const d = docId("envelope");
    f.check((await b.call("open", ctx(d), { format: "docx", bytes: L1() })).ok, "open the envelope document");
    const ghost = docId("ghost");
    const deep: any = {}; let cur = deep; for (let i = 0; i < 2000; i++) { cur.x = {}; cur = cur.x; }
    for (const m of METHODS) {
      const argsList: unknown[][] = [
        [], [null, null], [ctx(d)], [ctx(d), null], [ctx(d), "input"], [ctx(d), [1, 2]], [ctx(d), 7], [ctx(d), { [m + "Unknown"]: 1 }],
        [ctx(d), { ...sampleInput(m), extra: true }], [ctx(d), Object.fromEntries(Object.keys(sampleInput(m)).map((k) => [k, { nested: [null] }]))],
        [ctx(d), { at: -1 }], [ctx(d), { at: { $number: "NaN" } }], [ctx(d), { requestId: { $number: "Infinity" } }], [ctx(d), deep],
        [ctx(ghost), sampleInput(m)], [ctx(d), sampleInput(m), "a third argument"], ["ctx", {}], [ctx(d, "person", "editor", { issuedAt: { $now: 1e12 } }), {}],
      ];
      for (const args of argsList) {
        const r = await b.raw(m, args);
        const p = envelopeProblems(m, r.raw, contract);
        f.check(p.length === 0, m + "(" + JSON.stringify(args).slice(0, 80) + ") resolves to a contract outcome", p.slice(0, 2));
      }
    }
  });
  // Every outcome any candidate step saw.
  const byMethod = new Map<string, number>();
  let bad = 0;
  for (const o of observed) {
    if (!METHODS.includes(o.method as any)) continue;
    byMethod.set(o.method, (byMethod.get(o.method) ?? 0) + 1);
    const p = envelopeProblems(o.method, o.raw, contract);
    if (p.length && bad++ < 30) f.push("observed " + p[0]);
  }
  if (bad > 30) f.push("… " + (bad - 30) + " more observed outcomes outside the contract");
  f.check(observed.length > 0, "the run observed outcomes");
  for (const m of METHODS) f.check((byMethod.get(m) ?? 0) > 0, "the run exercised " + m);
  return f;
}
