// recycling (p3 §9): faults answer EngineUnavailable and touch only their own document.
import { Failures, docId, withWorkerd } from "../lib3.ts";
import { Doc, HOSTC, L1, loads } from "./common.ts";

export async function recycling(): Promise<Failures> {
  const f = new Failures();
  const ids = { core: docId("fault-core"), overload: docId("fault-overload"), abort: docId("fault-abort"), bystander: docId("bystander") };
  const host = { ...HOSTC, faults: [
    { document: ids.core, method: "apply", at: "core" },
    { document: ids.overload, method: "apply", at: "overload" },
    { document: ids.abort, method: "propose", at: "abort" },
    { document: ids.core, method: "view", at: "core", times: 2 },
  ] };
  await withWorkerd("recycling", { host }, async (b, w) => {
    const docs: Record<string, Doc> = {};
    for (const [k, d] of Object.entries(ids)) docs[k] = await Doc.open(f, b, d, { docx: L1() });
    const by = docs.bystander;
    await by.w("apply", { edits: [{ op: "format", at: { match: "Canal Wharf" }, add: [{ type: "strong" }] }] }, "person", "bystander write");
    const inputs: Record<string, [string, Record<string, unknown>]> = {
      core: ["apply", { requestId: 1, edits: [{ op: "replace", at: { match: "Kingsway Distribution" }, text: "Kingsway Logistics" }] }],
      overload: ["apply", { requestId: 1, edits: [{ op: "replace", at: { match: "Consumer Prices" }, text: "Retail Prices" }] }],
      abort: ["propose", { requestId: 1, at: { match: "Hannah Brierley" }, text: "Hannah Brierley-Shaw" }],
    };
    for (const k of ["core", "overload", "abort"]) {
      const doc = docs[k];
      const [m, input] = inputs[k];
      const before = (await doc.head()).tx;
      const from = w.logSize();
      const r = await b.call(m, doc.ctx(), input);
      f.check(r.code === "EngineUnavailable" && r.details?.retryable === true, "a " + k + " fault answers EngineUnavailable (retryable)", r.describe());
      f.eq((await doc.head()).tx, before, "a " + k + " fault committed nothing");
      // The bystander keeps answering from its own state without reloading.
      await by.r("view", {}, "bystander view after a " + k + " fault");
      await by.w("apply", { edits: [{ op: "format", at: { match: k === "core" ? "Tom Ashworth" : k === "overload" ? "United Kingdom" : "Chief Operating" }, add: [{ type: "em" }] }] }, "person", "bystander write after a " + k + " fault");
      f.eq(loads(w, by.d, from), [], "the bystander was not reloaded after a " + k + " fault");
      for (const [o, other] of Object.entries(docs)) if (o !== k && o !== "bystander") f.eq(loads(w, other.d, from), [], "document " + o + " was not reloaded after a " + k + " fault");
      // The faulted document reloads on its next call, then commits normally; the retry applies once.
      const again = await doc.w(m, input, k === "abort" ? "agent" : "person", "the retry after a " + k + " fault");
      f.check(again.ok, "the retry after a " + k + " fault succeeds", again.describe());
      if (k !== "overload") f.check(loads(w, doc.d, from).length === 1, "the " + k + "-faulted document reloaded once", loads(w, doc.d, from));
      f.eq((await doc.head()).tx, before + 1, "the faulted write applied once");
      f.eq((await b.call(m, doc.ctx(), input)).json, again.json, "a further retry returns the receipt");
      await doc.r("proposals", {}, "the faulted document's proposals");
    }
    // A read fault twice in a row, then the read answers.
    const c = docs.core;
    for (let i = 0; i < 2; i++) {
      const r = await b.call("view", c.ctx(), {});
      f.check(r.code === "EngineUnavailable", "a faulted read " + (i + 1) + " answers EngineUnavailable", r.describe());
    }
    await c.r("view", {}, "the read after its faults");
    await by.r("export", { format: "docx", mode: "tracked" }, "bystander export at the end");
  });
  return f;
}
