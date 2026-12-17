import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { check, eq, ok, refused, ctx, corpus, openCorpus, findOne, type Case } from "../lib.ts";
import { runSession, canon } from "../session.ts";

const files = () => ({ "T1.docx": corpus("T1.docx"), "C2.docx": corpus("C2.docx"), "M2.md": corpus("M2.md") });
export const cliPath = fileURLToPath(new URL("../session-cli.ts", import.meta.url));
export const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
export function runCli(cmd: string, env: Record<string, string> = {}) {
  const r = spawnSync(cmd, [cliPath], { cwd: repoRoot, env: { ...process.env, ...env }, encoding: "utf8", maxBuffer: 64 << 20 });
  check(r.status === 0, cmd + " session failed: " + (r.stderr || r.error?.message || "").slice(0, 600));
  return r.stdout.trim();
}
export const nodeBin = () => (process.versions.bun ? "node" : process.execPath);
export const bunBin = () => fileURLToPath(new URL("../../node_modules/.bin/bun", import.meta.url));

export const cases: Case[] = [
  {
    id: "D01", section: "§9 determinism", title: "the same session twice gives identical digests, ChangeSets, DOCX bytes and Markdown",
    run: async (api) => {
      const a = await runSession(api, files());
      const b = await runSession(api, files());
      eq(canon(b), canon(a), "two runs");
      for (const k of ["T1tracked", "T1clean", "T1final", "C2tracked", "C2clean"]) check((a.exports as any)[k] instanceof Uint8Array, "export " + k);
      eq((a.refusals as any[]).map((r) => r[2]), ["Conflict"], "the only refusal is the dependent undo");
      eq(a.replayDigest, (a.heads as any).T1.at(-1), "replay reproduces the final digest");
    },
  },
  {
    id: "D02", section: "§9 determinism", title: "replay from the log reproduces every digest; a tampered entry is a ReplayMismatch at its tx",
    run: async (api) => {
      const source = { kind: "docx", bytes: corpus("T1.docx") };
      const d = await openCorpus(api, "T1");
      const heads = [ok<any>(d.head(), "head").digest];
      const w = (o: any) => { ok(o, "write"); heads.push(ok<any>(d.head(), "head").digest); };
      w(d.propose({ ctx: ctx("agent", 1), at: findOne(d, "30", "Payment").handle, text: "45" }));
      w(d.apply({ ctx: ctx("person", 2), edits: [{ op: "replace", at: { match: "invoce" }, text: "invoice" }] }));
      w(d.apply({ ctx: ctx("person", 3), edits: [{ op: "splitBlock", block: findOne(d, "Send any").block, offset: 4 }] }));
      w(d.accept({ ctx: ctx("reviewer", 4), proposal: ok<any>(d.proposals({}), "p").proposals[0].id }));
      w(d.revertTo({ ctx: ctx("reviewer", 5), tx: 2 }));
      const log = ok<any>(d.log(), "log").entries;
      eq(log.map((e: any) => e.digest), heads, "log digests are the head digests");
      const r = ok<any>(await api.replayDoc({ source, log }), "replay");
      eq(ok<any>(r.head(), "head"), ok<any>(d.head(), "head"), "replayed head");
      eq(ok<any>(r.view({}), "view"), ok<any>(d.view({}), "view"), "replayed view");
      eq(ok<any>(r.proposals({}), "p"), ok<any>(d.proposals({}), "p"), "replayed proposals");
      eq(ok<any>(await r.exportDocx({ mode: "tracked" }), "x").bytes, ok<any>(await d.exportDocx({ mode: "tracked" }), "x").bytes, "replayed export bytes");
      const bad = JSON.parse(JSON.stringify(log));
      bad[3].input.edits[0].offset = 5;
      eq(refused(await api.replayDoc({ source, log: bad }), "ReplayMismatch", "tampered").tx, 3, "mismatch at tx 3");
    },
  },
  {
    id: "D03", section: "§9 determinism", title: "Node and Bun produce the identical session summary",
    run: async () => {
      const n = runCli(nodeBin());
      const b = runCli(bunBin());
      check(n.length > 1000, "node summary present");
      check(b === n, "Bun summary differs from Node at char " + [...n].findIndex((ch, i) => b[i] !== ch));
    },
  },
];
