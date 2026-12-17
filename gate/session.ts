// A deterministic session over the frozen corpus. Runtime-neutral: no node:* imports, so the
// same file runs in Node, Bun and workerd. Returns a summary of digests, ChangeSet hashes,
// exported DOCX hashes and Markdown.
import { sha256 } from "@noble/hashes/sha2.js";

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
export function canon(v: unknown): string {
  if (v === undefined) return "undefined";
  if (v instanceof Uint8Array) return JSON.stringify({ bytes: hex(sha256(v)) });
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return "[" + v.map(canon).join(",") + "]";
  const o = v as Record<string, unknown>;
  return "{" + Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => JSON.stringify(k) + ":" + canon(o[k])).join(",") + "}";
}
const h = (v: unknown) => hex(sha256(new TextEncoder().encode(canon(v))));
const actors: Record<string, any> = {
  importer: { id: "system:import", kind: "system", name: "Importer" },
  agent: { id: "agent:northbank", kind: "agent", name: "Northbank Review" },
  person: { id: "person:dana", kind: "person", name: "Dana Ortiz" },
  reviewer: { id: "person:lee", kind: "person", name: "Lee Park" },
};
const t = (s: number) => "2026-12-15T12:" + String(Math.floor(s / 60)).padStart(2, "0") + ":" + String(s % 60).padStart(2, "0") + "Z";
const c = (who: string, s: number) => ({ actor: actors[who], time: t(s) });

export async function runSession(api: any, files: Record<string, Uint8Array>): Promise<Record<string, unknown>> {
  const out: Record<string, any> = { heads: {}, changes: {}, exports: {}, markdown: {}, refusals: [] };
  const must = (o: any, label: string) => { if (!o || !o.ok) throw new Error(label + ": " + (o ? o.code + " " + o.message : "no outcome")); return o.value; };
  const write = (name: string, o: any, label: string) => {
    if (!o.ok) { out.refusals.push([name, label, o.code]); return null; }
    (out.changes[name] ??= []).push(h(o.value.changes));
    return o.value;
  };

  const d = must(await api.openDoc({ ctx: c("importer", 0), idSeed: "session-T1", source: { kind: "docx", bytes: files["T1.docx"] } }), "open T1");
  const m = must(d.find({ text: "30", under: "Payment" }), "find").matches[0];
  const p1 = write("T1", d.propose({ ctx: c("agent", 1), at: m.handle, text: "45", reason: "Match the agreed billing window" }), "propose");
  write("T1", d.apply({ ctx: c("person", 2), edits: [{ op: "replace", at: { match: "invoce" }, text: "invoice" }] }), "typo");
  const ins = write("T1", d.apply({ ctx: c("person", 3), edits: [{ op: "insertBlock", after: m.block, block: { type: "paragraph", text: "Late fees apply after 60 days." } }] }), "insert");
  write("T1", d.apply({ ctx: c("person", 4), edits: [{ op: "format", at: { match: "Late fees" }, add: [{ type: "strong" }] }] }), "format");
  const p2 = write("T1", d.propose({ ctx: c("agent", 5), at: { match: "delivery" }, text: "acceptance" }), "propose 2");
  write("T1", d.reject({ ctx: c("reviewer", 6), proposal: p2.proposal, reason: "Keep delivery" }), "reject");
  out.exports.T1tracked = must(await d.exportDocx({ mode: "tracked" }), "tracked").bytes;
  out.exports.T1clean = must(await d.exportDocx({ mode: "clean" }), "clean").bytes;
  write("T1", d.accept({ ctx: c("reviewer", 7), proposal: p1.proposal }), "accept");
  write("T1", d.undo({ ctx: c("person", 8), tx: ins.tx }), "undo insert (dependent)");
  write("T1", d.apply({ ctx: c("person", 9), edits: [{ op: "splitBlock", block: m.block, offset: 33 }] }), "split");
  write("T1", d.revertTo({ ctx: c("reviewer", 10), tx: 2 }), "revert");
  write("T1", d.undo({ ctx: c("reviewer", 11), tx: 10 }), "undo revert");
  out.exports.T1final = must(await d.exportDocx({ mode: "tracked" }), "final").bytes;
  out.markdown.T1 = must(d.exportMarkdown({ allowLossy: true }), "md").markdown;
  out.heads.T1 = must(d.log(), "log").entries.map((e: any) => e.digest);
  out.view = h(must(d.view({}), "view"));
  out.describe = h(must(d.describe({ budget: 2000 }), "describe"));
  const replay = must(await api.replayDoc({ source: { kind: "docx", bytes: files["T1.docx"] }, log: must(d.log(), "log").entries }), "replay");
  out.replayDigest = must(replay.head(), "head").digest;

  const c2 = must(await api.openDoc({ ctx: c("importer", 0), idSeed: "session-C2", source: { kind: "docx", bytes: files["C2.docx"] } }), "open C2");
  const imp = must(c2.proposals({}), "props").proposals[0];
  write("C2", c2.apply({ ctx: c("person", 1), edits: [{ op: "replace", at: { match: "invoce" }, text: "invoice" }] }), "typo");
  write("C2", c2.propose({ ctx: c("agent", 2), at: { match: "30" }, text: "45" }), "propose");
  out.exports.C2tracked = must(await c2.exportDocx({ mode: "tracked" }), "C2 tracked").bytes;
  write("C2", c2.accept({ ctx: c("reviewer", 3), proposal: imp.id }), "accept imported");
  out.exports.C2clean = must(await c2.exportDocx({ mode: "clean" }), "C2 clean").bytes;
  out.heads.C2 = must(c2.log(), "log").entries.map((e: any) => e.digest);

  const md = must(await api.openDoc({ ctx: c("importer", 0), idSeed: "session-M2", source: { kind: "markdown", text: new TextDecoder().decode(files["M2.md"]) } }), "open M2");
  const blocks = must(md.view({}), "view").blocks;
  const para = blocks.filter((b: any) => b.type === "paragraph");
  write("M2", md.apply({ ctx: c("person", 1), edits: [{ op: "splitBlock", block: para[1].id, offset: 6 }] }), "split");
  write("M2", md.apply({ ctx: c("person", 2), edits: [{ op: "joinBlocks", block: para[1].id }] }), "join");
  write("M2", md.apply({ ctx: c("person", 3), edits: [{ op: "setBlock", block: blocks[0].id, level: 2 }, { op: "replace", at: { block: para[0].id, from: 0, to: 7 }, text: [{ text: "Sign off", marks: [{ type: "em" }] }] }] }), "retype");
  write("M2", md.apply({ ctx: c("person", 4), edits: [{ op: "insertBlock", before: blocks[0].id, block: { type: "paragraph", text: "Owner: Caf\u00e9 \u{1F44D}\u{1F3FD}" } }] }), "insert unicode");
  out.markdown.M2 = must(md.exportMarkdown({}), "md").markdown;
  out.heads.M2 = must(md.log(), "log").entries.map((e: any) => e.digest);
  return out;
}
