// Writes <gate>/LOCK.json: SHA-256 of every gate file except LOCK.json, AMENDMENTS.md, out/, workerd/ and tools/.
//   node scripts/lock.ts <lockedAt-label> [gate|gate2]
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { sha256 } from "@noble/hashes/sha2.js";
const gate = new URL("../" + (process.argv[3] ?? "gate") + "/", import.meta.url);
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const skip = (r: string) => r === "LOCK.json" || r === "AMENDMENTS.md" || r.startsWith("out/") || r.startsWith("workerd/") || r.startsWith("tools/");
const list = (rel: string): string[] => readdirSync(new URL(rel || "./", gate)).sort().flatMap((n) => (statSync(new URL(rel + n, gate)).isDirectory() ? list(rel + n + "/") : [rel + n]));
const files: Record<string, string> = {};
for (const f of list("").filter((f) => !skip(f))) files[f] = hex(sha256(new Uint8Array(readFileSync(new URL(f, gate)))));
writeFileSync(new URL("LOCK.json", gate), JSON.stringify({ lockedAt: process.argv[2] ?? "unlabelled", files }, null, 2) + "\n");
console.log(Object.keys(files).length + " files locked");
