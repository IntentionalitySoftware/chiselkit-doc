// Prints the import capability report (p2 §2) of every P2 corpus file as JSON and a Markdown table.
//   node scripts/capability-report.ts [--json=path]
import { readFileSync, writeFileSync } from "node:fs";
import * as api from "../src/index.ts";

const dir = new URL("../gate2/corpus/", import.meta.url);
const manifest = JSON.parse(readFileSync(new URL("manifest.json", dir), "utf8")).files;
const ctx = { actor: { id: "system:import", kind: "system" as const, name: "Importer" }, time: "2026-12-18T00:00:00Z" };
const out: Record<string, unknown> = {};
const rows: string[] = ["| File | Textblocks (editable / locked) | Preserved blocks | Preserved inline | Parts | Imported proposals | Preserved revisions | Notes · comments | Clean export |", "|---|---|---|---|---|---|---|---|---|"];
const kinds = (regs: any[], re: RegExp) => regs.filter((r) => re.test(r.kind)).map((r) => r.kind.replace(re, "") + " " + r.count).join(", ") || "–";
for (const m of manifest) {
  const o: any = await api.openDoc({ ctx, idSeed: "cap", source: { kind: "docx", bytes: new Uint8Array(readFileSync(new URL(m.file, dir))) } });
  if (!o.ok) { rows.push("| " + m.file + " | refused " + o.code + " | | | | | | | |"); continue; }
  const c: any = o.value.capabilities({}).value;
  out[m.id] = { file: m.file, ...c };
  const clean: any = await o.value.exportDocx({ mode: "clean" });
  const b = c.blocks;
  const pres = Object.entries(c.revisions.preserved).map(([k, n]) => k.replace("w:", "") + " " + n).join(", ") || "–";
  rows.push("| " + m.id + " " + m.file.replace(/^[A-Z]\d+-|\.docx$/g, "") + " | " + b.textblocks + " (" + b.editable + " / " + b.locked + (b.locked ? ": " + kinds(c.regions, /^locked:/) : "") + ") | " + kinds(c.regions, /^opaque:/) + " | " + kinds(c.regions, /^inline:/) + " | " + kinds(c.regions, /^part:/) + " | " + c.revisions.proposals + " (" + c.revisions.revisionIds.length + " IDs) | " + pres + " | " + c.notes.footnotes + " fn, " + c.notes.endnotes + " en · " + c.comments.count + " comments | " + (clean.ok ? "ok" : clean.details?.reason ?? clean.code) + " |");
}
const json = process.argv.find((a) => a.startsWith("--json="));
if (json) writeFileSync(json.slice(7), JSON.stringify(out, null, 1) + "\n");
console.log(rows.join("\n"));
