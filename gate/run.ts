// P1 gate runner. Verifies the lock, then runs every case against src/index.ts.
//   node gate/run.ts [--list] [--only=ID,ID] [--skip=ID,ID] [--json=path]
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { sha256 } from "@noble/hashes/sha2.js";
import { GateFailure, hex, type Case } from "./lib.ts";
import { cases as purity } from "./cases/purity.ts";
import { cases as model } from "./cases/model.ts";
import { cases as reads } from "./cases/reads.ts";
import { cases as writes } from "./cases/writes.ts";
import { cases as review } from "./cases/review.ts";
import { cases as provenance } from "./cases/provenance.ts";
import { cases as formats } from "./cases/formats.ts";
import { cases as determinism } from "./cases/determinism.ts";

const all: Case[] = [...purity, ...model, ...reads, ...writes, ...review, ...provenance, ...formats, ...determinism];
const args = new Map(process.argv.slice(2).map((a) => { const [k, v] = a.replace(/^--/, "").split("="); return [k, v ?? "1"] as [string, string]; }));
if (args.has("list")) { for (const c of all) console.log(c.id.padEnd(5), c.section.padEnd(16), c.title); process.exit(0); }

const gateDir = new URL("./", import.meta.url);
const runtime = (process.versions as any).bun ? "bun " + (process.versions as any).bun : "node " + process.version;
console.log("ChiselKit Doc P1 gate · " + runtime + " · " + process.platform + " " + process.arch);

// ---- lock ------------------------------------------------------------------------------------
const lock = JSON.parse(readFileSync(new URL("LOCK.json", gateDir), "utf8"));
const unlocked = (rel: string) => rel === "LOCK.json" || rel === "AMENDMENTS.md" || rel.startsWith("out/") || rel.startsWith("workerd/");
function list(rel: string): string[] {
  return readdirSync(new URL(rel || "./", gateDir)).sort().flatMap((n) => (statSync(new URL(rel + n, gateDir)).isDirectory() ? list(rel + n + "/") : [rel + n]));
}
const problems: string[] = [];
const present = list("").filter((f) => !unlocked(f));
for (const f of present) {
  const want = lock.files[f];
  const got = hex(sha256(new Uint8Array(readFileSync(new URL(f, gateDir)))));
  if (!want) problems.push("unlocked file " + f);
  else if (want !== got) problems.push("changed since lock: " + f);
}
for (const f of Object.keys(lock.files)) if (!present.includes(f)) problems.push("missing locked file " + f);
if (problems.length) { console.log("LOCK FAILED\n  " + problems.join("\n  ")); process.exit(2); }
console.log("lock ok · " + Object.keys(lock.files).length + " files · locked at " + lock.lockedAt);

// ---- candidate --------------------------------------------------------------------------------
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
  console.log((error ? "FAIL " : "PASS ") + c.id.padEnd(5) + " " + c.section.padEnd(16) + " " + c.title + " (" + ms + " ms)" + (error ? "\n      " + error.split("\n").join("\n      ") : ""));
}
const failed = results.filter((r) => !r.pass);
console.log("\n" + results.length + " cases · " + (results.length - failed.length) + " passed · " + failed.length + " failed" + (skip.length ? " · skipped " + skip.join(",") : ""));
if (failed.length) console.log("failed: " + failed.map((r) => r.id).join(" "));
if (args.has("json")) writeFileSync(args.get("json")!, JSON.stringify({ runtime, lock: lock.lockedAt, results }, null, 2));
process.exit(failed.length ? 1 : 0);
