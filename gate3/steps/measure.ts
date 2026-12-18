// measure (p3 §12): the targets on L1 and L2 in local workerd, and the size limits with their refusals.
import { readFileSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { DIST, OUT, Failures, LIMITS, Workerd, ctx, docId, stage, sampler, type Bridge } from "../lib3.ts";
import { runWorkload } from "../workload.ts";
import { padDocx, plainDocx, blocksMarkdown } from "../construct/sized.ts";
import { Doc, HOSTC, L1, L2, driver, utf8 } from "./common.ts";

const MiB = 1024 * 1024;
const TARGET = { writeP95Ms: 100, coldReadMedianMs: 1000, bundleGzipBytes: 3 * MiB, isolateMemoryMb: 96 };
/** The Worker's isolate ran out of its memory limit (workerd terminates it; p3 §12). */
const terminated = (w: Workerd) => w.logText().split("\n").filter((l) => /Terminating Worker isolate/.test(l) && /= doc;/.test(l));
const pct = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)] : NaN; };
const median = (xs: number[]) => pct(xs, 50);

/** Starts workerd, warms the isolate on an empty document, and returns its idle RSS. */
async function boot(w: Workerd): Promise<{ b: Bridge; idleKiB: number }> {
  const b = await w.start();
  await b.call("head", ctx(docId("warm")), {});
  await new Promise((r) => setTimeout(r, 200));
  return { b, idleKiB: w.rssKiB() };
}

async function workload(f: Failures, name: string, bytes: Uint8Array): Promise<Record<string, unknown>> {
  const dir = stage(OUT + "measure-" + name + "/", { host: HOSTC, docMemoryMb: TARGET.isolateMemoryMb });
  const w = new Workerd(dir);
  let { b, idleKiB } = await boot(w);
  const out: Record<string, unknown> = { fixture: name, uploadBytes: bytes.length };
  try {
    let s = sampler(w.proc!.pid!);
    const t0 = Date.now();
    const d = docId(name);
    const op = await b.call("open", ctx(d), { format: "docx", bytes });
    out.openMs = op.ms;
    f.check(op.ok, name + ": open", op.describe());
    const doc = new Doc(f, b, d, null);
    const times: number[] = [];
    try { await runWorkload(driver(doc, times), 7, 300); } catch (e) { f.push(name + " workload: " + String(e).slice(0, 300)); }
    out.writes = times.length;
    out.writeP50Ms = pct(times, 50); out.writeP95Ms = pct(times, 95); out.writeMaxMs = Math.max(...times);
    for (const mode of ["tracked", "clean"]) {
      const e = await b.call("export", ctx(d), { format: "docx", mode });
      out[mode + "ExportMs"] = e.ms;
      f.check(e.ok || e.code === "StaleProposals" || e.code === "ExportUnsupported", name + ": " + mode + " export answers", e.describe());
    }
    out.workloadSeconds = (Date.now() - t0) / 1000;
    let peakKiB = s.stop() - idleKiB;
    const cold: number[] = [];
    const block = (await b.call("view", ctx(d), {})).value?.blocks?.find((x: any) => Array.isArray(x.content))?.id;
    for (let i = 0; i < 5; i++) {
      await w.stop();
      ({ b, idleKiB } = await boot(w));
      s = sampler(w.proc!.pid!);
      const r = await b.call("read", ctx(d), { block });
      cold.push(r.ms);
      f.check(r.ok, name + ": cold read " + i, r.describe());
      peakKiB = Math.max(peakKiB, s.stop() - idleKiB);
    }
    out.coldReadMs = cold; out.coldReadMedianMs = median(cold);
    out.processPeakAboveIdleMiB = +(peakKiB / 1024).toFixed(1);
    f.check((out.writeP95Ms as number) <= TARGET.writeP95Ms, name + ": warm write p95 " + out.writeP95Ms + " ms ≤ " + TARGET.writeP95Ms + " ms");
    f.check((out.coldReadMedianMs as number) <= TARGET.coldReadMedianMs, name + ": cold first read median " + out.coldReadMedianMs + " ms ≤ " + TARGET.coldReadMedianMs + " ms", cold);
    f.eq(terminated(w), [], name + ": the workload, both exports and the cold reopens ran within a " + TARGET.isolateMemoryMb + " MiB isolate");
  } finally { await w.stop(); }
  return out;
}

async function limits(f: Failures): Promise<Record<string, unknown>> {
  const dir = stage(OUT + "measure-limits/", { host: HOSTC, docMemoryMb: TARGET.isolateMemoryMb });
  const w = new Workerd(dir);
  let { b, idleKiB } = await boot(w);
  const out: Record<string, unknown> = {};
  const small = docId("small");
  const alive = async (label: string) => { const r = await b.call("view", ctx(small), {}); f.check(r.ok, "the small document keeps answering after " + label, r.describe()); };
  const refused = (r: any, code: string, limit: string, label: string) => f.check(r.code === code && r.details?.limit === limit && r.details?.max === (LIMITS as any)[limit], label + " answers " + code + " (" + limit + ")", r.describe());
  try {
    f.check((await b.call("open", ctx(small), { format: "docx", bytes: L1() })).ok, "the small document opens");
    // maxImportBytes: exactly at the limit opens, edits, exports and cold-opens within the peak bound.
    const big = padDocx(L1(), LIMITS.maxImportBytes);
    let s = sampler(w.proc!.pid!);
    const d = docId("max-bytes");
    const o = await b.call("open", ctx(d), { format: "docx", bytes: big });
    f.check(o.ok, "a DOCX of exactly maxImportBytes opens", o.describe());
    out.maxImportOpenMs = o.ms;
    const a = await b.call("apply", ctx(d), { requestId: 1, edits: [{ op: "replace", at: { match: "Canal Wharf" }, text: "Canal Quay" }] });
    f.check(a.ok, "and edits", a.describe());
    out.maxImportWriteMs = a.ms;
    for (const mode of ["tracked", "clean"]) { const e = await b.call("export", ctx(d), { format: "docx", mode }); f.check(e.ok || e.code === "StaleProposals", "and exports " + mode, e.describe()); out["maxImport" + mode + "ExportMs"] = e.ms; }
    let peak = s.stop() - idleKiB;
    await w.stop();
    ({ b, idleKiB } = await boot(w));
    s = sampler(w.proc!.pid!);
    const cr = await b.call("view", ctx(d), {});
    f.check(cr.ok, "and cold-opens", cr.describe());
    out.maxImportColdMs = cr.ms;
    peak = Math.max(peak, s.stop() - idleKiB);
    out.maxImportProcessPeakMiB = +(peak / 1024).toFixed(1);
    f.eq(terminated(w), [], "the maxImportBytes document ran within a " + TARGET.isolateMemoryMb + " MiB isolate");
    await alive("the maxImportBytes document");
    refused(await b.call("open", ctx(docId("over")), { format: "docx", bytes: padDocx(L1(), LIMITS.maxImportBytes + 1) }), "ImportTooLarge", "maxImportBytes", "one byte more");
    refused(await b.call("open", ctx(docId("expanded")), { format: "docx", bytes: plainDocx(3, (i) => "p" + i, { "customXml/zeros.bin": new Uint8Array(LIMITS.maxImportExpandedBytes + 1) }) }), "ImportTooLarge", "maxImportExpandedBytes", "a DOCX that expands past maxImportExpandedBytes");
    const mdMax = "x".repeat(LIMITS.maxMarkdownImportBytes - 1) + "\n";
    f.check((await b.call("open", ctx(docId("md-max")), { format: "markdown", bytes: utf8(mdMax) })).ok, "Markdown of exactly maxMarkdownImportBytes opens");
    refused(await b.call("open", ctx(docId("md-over")), { format: "markdown", bytes: utf8(mdMax + "x") }), "ImportTooLarge", "maxMarkdownImportBytes", "one Markdown byte more");
    await alive("the import refusals");
    // maxBlocks.
    s = sampler(w.proc!.pid!);
    const nb = docId("max-blocks");
    const mb = await b.call("open", ctx(nb), { format: "markdown", bytes: utf8(blocksMarkdown(LIMITS.maxBlocks)) });
    f.check(mb.ok, "a document of exactly maxBlocks blocks opens", mb.describe());
    out.maxBlocksOpenMs = mb.ms;
    const first = (await b.call("read", ctx(nb), { from: (await b.call("view", ctx(nb), {})).value?.blocks?.[0]?.id, count: 1 })).value?.blocks?.[0]?.id;
    const ed = await b.call("apply", ctx(nb), { requestId: 1, edits: [{ op: "replace", at: { match: "Paragraph 1250 of" }, text: "Paragraph 1250 (revised) of" }] });
    f.check(ed.ok, "and edits", ed.describe());
    out.maxBlocksWriteMs = ed.ms;
    const grow = await b.call("apply", ctx(nb), { requestId: 2, edits: [{ op: "insertBlock", after: first, block: { type: "paragraph", text: "One more." } }] });
    refused(grow, "DocumentTooLarge", "maxBlocks", "a write past maxBlocks");
    f.check((await b.call("head", ctx(nb), {})).value?.tx === 1, "the refused growth committed nothing");
    const after = await b.call("apply", ctx(nb), { requestId: 3, edits: [{ op: "replace", at: { match: "Paragraph 2 of" }, text: "Paragraph two of" }] });
    f.check(after.ok, "the document keeps taking writes after DocumentTooLarge", after.describe());
    const mbx = await b.call("export", ctx(nb), { format: "markdown" });
    f.check(mbx.ok, "and exports", mbx.describe());
    peak = s.stop() - idleKiB;
    await w.stop();
    ({ b, idleKiB } = await boot(w));
    s = sampler(w.proc!.pid!);
    const cb = await b.call("view", ctx(nb), {});
    f.check(cb.ok, "and cold-opens", cb.describe());
    out.maxBlocksColdMs = cb.ms;
    peak = Math.max(peak, s.stop() - idleKiB);
    out.maxBlocksProcessPeakMiB = +(peak / 1024).toFixed(1);
    f.eq(terminated(w), [], "the maxBlocks document ran within a " + TARGET.isolateMemoryMb + " MiB isolate");
    refused(await b.call("open", ctx(docId("blocks-over")), { format: "markdown", bytes: utf8(blocksMarkdown(LIMITS.maxBlocks + 1)) }), "ImportTooLarge", "maxBlocks", "one block more");
    refused(await b.call("open", ctx(docId("docx-blocks-over")), { format: "docx", bytes: plainDocx(LIMITS.maxBlocks + 1, (i) => "Line " + i) }), "ImportTooLarge", "maxBlocks", "a DOCX of one block more");
    await alive("the block refusals");
    // maxRequestBytes and maxResultBytes.
    const req = await b.call("apply", ctx(small), { requestId: 50, edits: Array.from({ length: 11 }, () => ({ op: "replace", at: { match: "Canal Wharf" }, text: "w".repeat(99_000) })) });
    refused(req, "RequestTooLarge", "maxRequestBytes", "an input over maxRequestBytes");
    const q = docId("quotes");
    f.check((await b.call("open", ctx(q), { format: "docx", bytes: plainDocx(2400, (i) => "Line " + i + " " + '"'.repeat(6000)) })).ok, "a document whose view is over maxResultBytes opens");
    refused(await b.call("view", ctx(q), {}), "ResultTooLarge", "maxResultBytes", "a view over maxResultBytes");
    f.check((await b.call("read", ctx(q), { from: (await b.call("find", ctx(q), { text: "Line 7 ", limit: 1 })).value?.matches?.[0]?.block, count: 10 })).ok, "a smaller read of it answers");
    await alive("ResultTooLarge");
    out.isolateTerminations = terminated(w).length;
  } finally { await w.stop(); }
  return out;
}

export async function measure(): Promise<Failures> {
  const f = new Failures();
  const gz = gzipSync(readFileSync(DIST + "doc.mjs"), { level: 9 }).length;
  f.check(gz <= TARGET.bundleGzipBytes, "gzip -9 of doc.mjs is " + gz + " bytes ≤ 3 MiB");
  const result: Record<string, unknown> = { targets: TARGET, bundleBytes: readFileSync(DIST + "doc.mjs").length, bundleGzipBytes: gz, platform: process.platform + " " + process.arch };
  result.L1 = await workload(f, "L1", L1());
  result.L2 = await workload(f, "L2", L2());
  result.limits = await limits(f);
  writeFileSync(OUT + "measure.json", JSON.stringify(result, null, 1) + "\n");
  console.log("      measure: " + JSON.stringify(result));
  return f;
}
