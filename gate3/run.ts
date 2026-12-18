// P3 gate runner (docs/contracts/p3.md §15). Verifies the gate3 lock, runs the controls, then
// every candidate step against copies of worker/dist in local workerd.
//   node gate3/run.ts [--list] [--controls-only] [--only=step,…] [--skip=step,…] [--json=path] [--unlocked]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { GATE, OUT, lockFiles, observed, type Failures } from "./lib3.ts";
import { controls } from "./steps/controls.ts";
import { STEPS } from "./steps/index.ts";

const args = new Map(process.argv.slice(2).map((a) => { const [k, v] = a.replace(/^--/, "").split("="); return [k, v ?? "1"] as [string, string]; }));
if (args.has("list")) {
  console.log("controls      the gate's own tools against known inputs and the stub Worker");
  for (const s of STEPS) console.log(s.name.padEnd(13), s.title);
  process.exit(0);
}
console.log("ChiselKit Doc P3 gate · node " + process.version + " · " + process.platform + " " + process.arch);
let lock: any = null;
try { lock = JSON.parse(readFileSync(GATE + "LOCK.json", "utf8")); } catch { /* reported */ }
const problems: string[] = [];
if (!lock) problems.push("no gate3/LOCK.json");
else {
  const now = lockFiles();
  for (const [f, h] of Object.entries(now)) if (!lock.files[f]) problems.push("unlocked file " + f); else if (lock.files[f] !== h) problems.push("changed since lock: " + f);
  for (const f of Object.keys(lock.files)) if (!(f in now)) problems.push("missing locked file " + f);
}
if (problems.length) {
  console.log("LOCK FAILED\n  " + problems.join("\n  "));
  if (!args.has("unlocked")) process.exit(2);
  console.log("(--unlocked: dry run, results do not count)");
} else console.log("lock ok · " + Object.keys(lock.files).length + " files · locked at " + lock.lockedAt);
mkdirSync(OUT, { recursive: true });

type R = { step: string; pass: boolean; ms: number; failures: string[]; notRun?: boolean };
const results: R[] = [];
const report = (name: string, f: Failures | string[], ms: number, notRun = false) => {
  results.push({ step: name, pass: !notRun && f.length === 0, ms, failures: [...f], notRun });
  if (notRun) { console.log("NOT RUN " + name); return; }
  console.log((f.length ? "FAIL " : "PASS ") + name.padEnd(13) + " (" + (ms / 1000).toFixed(1) + " s)" + (f.length ? " · " + f.length + " failures" : ""));
  for (const x of f.slice(0, 40)) console.log("      " + x.split("\n").join("\n      "));
  if (f.length > 40) console.log("      … " + (f.length - 40) + " more");
};
const timed = async (name: string, run: () => Promise<Failures | string[]>) => {
  const t0 = Date.now();
  let f: string[];
  try { f = [...(await run())]; } catch (e: any) { f = ["threw: " + String(e?.stack ?? e).split("\n").slice(0, 6).join("\n  ")]; }
  report(name, f, Date.now() - t0);
  return f.length === 0;
};

const controlsOk = await timed("controls", controls);
observed.length = 0;
if (!args.has("controls-only")) {
  const only = args.get("only")?.split(","), skip = args.get("skip")?.split(",") ?? [];
  const env: Record<string, any> = { args, observed };
  let built = true;
  for (const s of STEPS) {
    if ((only && !only.includes(s.name)) || skip.includes(s.name)) continue;
    if (!built && s.name !== "build") { report(s.name, [], 0, true); continue; }
    const passed = await timed(s.name, () => s.run(env));
    if (s.name === "build" && !passed) built = false;
  }
}
const failed = results.filter((r) => !r.pass);
console.log("\n" + (results.length - failed.length) + "/" + results.length + " passed" + (failed.length ? " · failed or not run: " + failed.map((r) => r.step).join(" ") : ""));
if (args.get("json")) writeFileSync(args.get("json")!, JSON.stringify({ gate: "P3", node: process.version, platform: process.platform + " " + process.arch, lockedAt: lock?.lockedAt ?? null, controlsOk, results }, null, 1) + "\n");
process.exit(failed.length || problems.length ? 1 : 0);
