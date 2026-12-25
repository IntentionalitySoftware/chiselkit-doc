// Computes gate3b/expected.json from the frozen corpus and gate3b/fixtures.json with the gate's own
// reader, never from the candidate.   node gate3b/build-expected.ts
import { readFileSync, writeFileSync } from "node:fs";
import { digest, doc, locate, outcome, read, window, type Ins, type P, type Strike } from "./lib3b.ts";

const dir = new URL("./", import.meta.url);
const fixtures = JSON.parse(readFileSync(new URL("fixtures.json", dir), "utf8")).files as Record<string, any>;
const manifest = JSON.parse(readFileSync(new URL("../gate2/corpus/manifest.json", dir), "utf8")).files as any[];
const out: Record<string, any> = {};
const problems: string[] = [];
const run = (lits: string[], ps: P[]): Strike => {
  const at = lits.map((l) => locate(ps, l));
  at.forEach((x, i) => { if (i && x !== at[i - 1] + 1) throw new Error("struck paragraphs are not consecutive: " + at); });
  return { from: at[0], to: at[at.length - 1] };
};
const list = (ps: P[], at: number) => ({ paragraphs: ps.length, sha256: digest(ps), window: window(ps, at) });
for (const [id, f] of Object.entries(fixtures)) {
  const file = id === "L1" ? "gate3/corpus/L1-licence-agreement.docx" : "gate2/corpus/" + manifest.find((m) => m.id === id).file;
  const src = read(doc(new Uint8Array(readFileSync(new URL("../" + file, dir)))));
  try {
    const anchor = locate(src, f.insert.after ?? f.insert.before);
    const insert: Ins = { at: f.insert.after ? anchor + 1 : anchor, blocks: f.insert.blocks.map(([text, like]: [string, string | null]) => ({ text, like: like === null ? anchor : locate(src, like) })) };
    const strike = run(f.strike, src);
    const inserted = outcome(src, insert, null), struck = outcome(src, null, strike), both = outcome(src, insert, strike);
    const second = run(f.second, inserted);
    out[id] = {
      file, insert: { ...insert, anchor }, strike, second,
      source: list(src, insert.at), inserted: list(inserted, insert.at), struck: list(struck, strike.from), both: list(both, Math.min(insert.at, strike.from)),
      afterSecond: list(outcome(inserted, null, second), second.from),
    };
  } catch (e) { problems.push(id + ": " + (e as Error).message); }
}
if (problems.length) { console.log("PROBLEMS\n  " + problems.join("\n  ")); process.exit(1); }
writeFileSync(new URL("expected.json", dir), JSON.stringify({ about: "Expected outcomes for the P3b gate, computed by gate3b/build-expected.ts from the frozen corpus and gate3b/fixtures.json with the gate's own reader. 'source' is also what rejecting must give. Never edited to fit a candidate.", files: out }, null, 1) + "\n");
console.log("expected.json: " + Object.keys(out).length + " files");
