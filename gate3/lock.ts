// Writes gate3/LOCK.json: the SHA-256 of every gate3 file (p3 §15).  node gate3/lock.ts <label>
import { writeFileSync } from "node:fs";
import { GATE, lockFiles } from "./lib3.ts";
const label = process.argv[2];
if (!label) { console.error("usage: node gate3/lock.ts <label>"); process.exit(2); }
const files = lockFiles();
writeFileSync(GATE + "LOCK.json", JSON.stringify({ lockedAt: label, files }, null, 1) + "\n");
console.log("locked " + Object.keys(files).length + " files as " + label);
