// P3b gate runner. Verifies the gate3b lock, then runs every case against src/index.ts.
//   node gate3b/run.ts [--list] [--only=ID,ID] [--skip=ID,ID] [--json=path] [--keep=dir]
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { sha256 } from "@noble/hashes/sha2.js";
import { GateFailure, hex, type Case } from "../gate/lib.ts";
import { cases as mode } from "./cases/mode.ts";
import { cases as clauses, sweepCount } from "./cases/clauses.ts";
import { cases as lifecycle } from "./cases/lifecycle.ts";
import { outputs } from "./cases/common.ts";
import { validatorCase } from "./cases/validate.ts";

const bun = !!(process.versions as any).bun;
const all: Case[] = [...mode, ...lifecycle, ...clauses, validatorCase];
if (!bun) all.push((await import("./cases/worker.ts")).workerCase);
const args = new Map(process.argv.slice(2).map((a) => { const [k, v] = a.replace(/^--/, "").split("="); return [k, v ?? "1"] as [string, string]; }));
if (args.has("list")) { for (const c of all) console.log(c.id.padEnd(6), c.section.padEnd(13), c.title); process.exit(0); }

const gateDir = new URL("./", import.meta.url);
const runtime = (process.versions as any).bun ? "bun " + (process.versions as any).bun : "node " + process.version;
console.log("ChiselKit Doc P3b gate · " + runtime + " · " + process.platform + " " + process.arch);

const unlocked = (rel: string) => rel === "LOCK.json" || rel === "AMENDMENTS.md" || rel.startsWith("out/") || rel.startsWith("tools/");
function list(rel: string): string[] {
  return readdirSync(new URL(rel || "./", gateDir)).sort().flatMap((n) => (statSync(new URL(rel + n, gateDir)).isDirectory() ? list(rel + n + "/") : [rel + n]));
}
let lock: any = null;
try { lock = JSON.parse(readFileSync(new URL("LOCK.json", gateDir), "utf8")); } catch { /* reported below */ }
const problems: string[] = [];
if (!lock) problems.push("no gate3b/LOCK.json");
else {
  const present = list("").filter((f) => !unlocked(f));
  for (const f of present) {
    const want = lock.files[f];
    const got = hex(sha256(new Uint8Array(readFileSync(new URL(f, gateDir)))));
    if (!want) problems.push("unlocked file " + f);
    else if (want !== got) problems.push("changed since lock: " + f);
  }
  for (const f of Object.keys(lock.files)) if (!present.includes(f)) problems.push("missing locked file " + f);
}
if (problems.length) {
  console.log("LOCK FAILED\n  " + problems.join("\n  "));
  if (!args.has("unlocked")) process.exit(2);
  console.log("(--unlocked: dry run, results do not count)");
} else console.log("lock ok · " + Object.keys(lock.files).length + " files · locked at " + lock.lockedAt);

let api: any = null, apiError = "";
try { api = await import("../src/index.ts"); } catch (e: any) { apiError = String(e?.message ?? e).split("\n")[0]; }

const only = args.get("only")?.split(","), skip = args.get("skip")?.split(",") ?? [];
const chosen = all.filter((c) => (!only || only.includes(c.id)) && !skip.includes(c.id));
const results: { id: string; section: string; title: string; pass: boolean; ms: number; error?: string }[] = [];
for (const c of chosen) {
  const t0 = performance.now();
  let error: string | undefined;
  if (!api) error = "core not importable: " + apiError;
  else {
    try { await c.run(api); }
    catch (e: any) { error = (e instanceof GateFailure ? "" : "threw ") + String(e?.stack && !(e instanceof GateFailure) ? e.stack.split("\n").slice(0, 4).join("\n      ") : e?.message ?? e); }
  }
  const ms = Math.round(performance.now() - t0);
  results.push({ id: c.id, section: c.section, title: c.title, pass: !error, ms, error });
  console.log((error ? "FAIL " : "PASS ") + c.id.padEnd(6) + " " + c.section.padEnd(13) + " " + c.title + " (" + ms + " ms)" + (error ? "\n      " + error.split("\n").join("\n      ") : ""));
}
if (sweepCount.inserted) console.log("\nsweep: " + sweepCount.inserted + " insertions and " + sweepCount.struck + " strikes written, " + sweepCount.refused + " refused by reason");
const failed = results.filter((r) => !r.pass);
console.log("\n" + (results.length - failed.length) + "/" + results.length + " passed" + (failed.length ? " · failed: " + failed.map((r) => r.id).join(" ") : ""));
if (args.get("keep")) {
  const k = args.get("keep")!;
  mkdirSync(k, { recursive: true });
  for (const [name, o] of outputs) writeFileSync(k + "/" + name + ".docx", o.bytes);
}
if (args.get("json")) writeFileSync(args.get("json")!, JSON.stringify({ gate: "P3b", runtime, lockedAt: lock?.lockedAt ?? null, results }, null, 1) + "\n");
process.exit(failed.length || problems.length ? 1 : 0);
