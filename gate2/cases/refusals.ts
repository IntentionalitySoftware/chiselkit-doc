// P2 typed refusals (docs/contracts/p2.md §3.8–3.9, §7) and the validator check (§3.4).
import { readFileSync, writeFileSync, mkdirSync, existsSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { check, ctx, eq, fail, ok, refused, type Case } from "../../gate/lib.ts";
import { expected, outputs } from "./exchange.ts";

const dir = new URL("../", import.meta.url);
const input = (id: string) => new Uint8Array(readFileSync(new URL("corpus/" + expected[id].file, dir)));
async function open(api: any, id: string) {
  return ok<any>(await api.openDoc({ ctx: ctx("importer"), idSeed: "g2r-" + id, source: { kind: "docx", bytes: input(id) } }), "openDoc " + id);
}
const one = (d: any, text: string) => { const r = ok<any>(d.find({ text }), "find " + text); check(r.total === 1, "find " + JSON.stringify(text) + ": " + r.total + " matches"); return r.matches[0]; };

export const cases: Case[] = [
  {
    id: "R1", section: "refusals", title: "K4 joining away a paragraph holding a comment anchor is ExportUnsupported (annotation)",
    run: async (api) => {
      const d = await open(api, "K4");
      const m = one(d, "The Consultant will review");
      ok(d.apply({ ctx: ctx("person", 1), edits: [{ op: "joinBlocks", block: m.block }] }), "join");
      const det = refused(await d.exportDocx({ mode: "tracked" }), "ExportUnsupported", "export");
      eq(det.reason, "annotation", "refusal reason");
      check(det.blocks?.length > 0, "refusal names the blocks");
    },
  },
  {
    id: "R2", section: "refusals", title: "K1 removing the paragraph holding a comment is ExportUnsupported (annotation)",
    run: async (api) => {
      const d = await open(api, "K1");
      const m = one(d, "Each party shall keep");
      ok(d.apply({ ctx: ctx("person", 1), edits: [{ op: "removeBlock", block: m.block }] }), "remove");
      const det = refused(await d.exportDocx({ mode: "tracked" }), "ExportUnsupported", "export");
      eq(det.reason, "annotation", "refusal reason");
    },
  },
  {
    id: "R3", section: "refusals", title: "K4 editing a paragraph with a deleted paragraph mark is UnsupportedRange",
    run: async (api) => {
      const d = await open(api, "K4");
      const m = one(d, "$18,000");
      refused(d.apply({ ctx: ctx("person", 1), edits: [{ op: "replace", at: m.handle, text: "$20,000" }] }), "UnsupportedRange", "direct edit");
      refused(d.propose({ ctx: ctx("agent", 2), at: m.handle, text: "$20,000" }), "UnsupportedRange", "proposal");
    },
  },
  {
    id: "R4", section: "refusals", title: "K1 a proposal replacing text that holds a footnote reference is UnsupportedRange",
    run: async (api) => {
      const d = await open(api, "K1");
      const m = one(d, "Schedule 1");
      const at = { block: m.block, from: m.from, to: m.to + 1 + " and".length };
      refused(d.propose({ ctx: ctx("agent", 2), at, text: "Schedule 1 and" }), "UnsupportedRange", "proposal over a footnote reference");
    },
  },
];

// ---- V: validator ------------------------------------------------------------------------------
const validator = new URL("tools/ooxml-validate-osx-arm64/ooxml-validate", dir);
type Err = Record<string, number>;
export const validatorCase: Case = {
  id: "V", section: "validation", title: "no new Open XML SDK errors on any output (by error ID and part) versus its source",
  run: async () => {
    check(existsSync(validator), "validator missing: run scripts/fetch-validator.sh");
    check(outputs.size > 0, "no outputs to validate (run the exchange cases first)");
    const tmp = new URL("out/files/", dir);
    rmSync(tmp, { recursive: true, force: true });
    mkdirSync(tmp, { recursive: true });
    const path = (n: string) => new URL(n + ".docx", tmp).pathname;
    const sources = new Map<string, Uint8Array>();
    for (const [name, o] of outputs) {
      writeFileSync(path(name), o.bytes);
      if (o.source.startsWith("corpus:")) sources.set(o.source, input(o.source.slice(7)));
    }
    for (const [name, bytes] of sources) writeFileSync(path(name.replace(":", "-")), bytes);
    const names = [...outputs.keys(), ...[...sources.keys()].map((n) => n.replace(":", "-"))];
    const r = spawnSync(validator.pathname, ["--format", "Microsoft365", "--json", ...names.map(path)], { encoding: "utf8", maxBuffer: 256 << 20 });
    check(r.stdout, "validator produced no output: " + (r.stderr ?? "").slice(0, 300));
    const json = JSON.parse(r.stdout);
    const by = new Map<string, Err>();
    for (const f of json.files) {
      check(f.opened, "validator could not open " + f.file);
      const e: Err = {};
      for (const x of f.errors ?? []) { const k = x.id + " @ " + (x.partUri ?? x.part ?? "?"); e[k] = (e[k] ?? 0) + 1; }
      by.set(f.file, e);
    }
    const problems: string[] = [];
    for (const [name, o] of outputs) {
      const got = by.get(path(name)) ?? fail("no validator result for " + name);
      const base = by.get(path(o.source.replace(":", "-"))) ?? fail("no validator result for " + o.source);
      for (const [k, n] of Object.entries(got)) if (n > (base[k] ?? 0)) problems.push(name + ": " + k + " ×" + n + " (source ×" + (base[k] ?? 0) + ")");
    }
    if (problems.length) fail("new validator errors:\n  " + problems.join("\n  "));
    console.log("      validated " + outputs.size + " outputs against " + sources.size + " corpus files and their first exports");
  },
};
