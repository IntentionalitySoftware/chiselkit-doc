// The outcome envelope (p3 §2) checked against the generated contract (p3 §10).
import { validate } from "./schema.ts";
import type { Raw } from "./lib3.ts";
import { decode } from "./lib3.ts";

export function envelopeProblems(method: string, raw: Raw, contract: any | null): string[] {
  if (raw.settled !== "resolved") return [method + ": the call rejected instead of resolving: " + String(raw.error ?? "").slice(0, 200)];
  const o = decode(raw.outcome);
  if (!o || typeof o !== "object" || Array.isArray(o)) return [method + ": not an object outcome"];
  const keys = Object.keys(o).sort().join(",");
  const out: string[] = [];
  if (o.ok === true) {
    if (keys !== "ok,value") out.push(method + ": a success must have exactly ok and value, got " + keys);
    const m = contract?.methods?.[method];
    if (contract && !m) out.push(method + ": not a contract method");
    if (m) for (const e of validate(o.value, m.output, contract.$defs).slice(0, 3)) out.push(method + " value: " + e);
  } else if (o.ok === false) {
    if (!["code,message,ok", "code,details,message,ok"].includes(keys)) out.push(method + ": a failure must have ok, code, message and optionally details, got " + keys);
    if (typeof o.message !== "string" || !o.message.length || o.message.length > 1000) out.push(method + ": message must be 1–1000 characters");
    if ("details" in o && (!o.details || typeof o.details !== "object" || Array.isArray(o.details))) out.push(method + ": details must be a plain object");
    if (typeof o.code !== "string") out.push(method + ": code must be a string");
    const m = contract?.methods?.[method];
    if (m && !m.errors.includes(o.code)) out.push(method + ": code " + o.code + " is not in the method's errors");
    if (contract && !contract.errors?.[o.code]) out.push(method + ": code " + o.code + " is not a contract error code");
    if (o.code === "EngineUnavailable" && o.details?.retryable !== true) out.push(method + ": EngineUnavailable without details.retryable true");
  } else out.push(method + ": ok is neither true nor false");
  return out;
}

/** Controls: the checker refuses known bad outcomes. */
export function selfTest(): string[] {
  const contract = { $defs: {}, errors: { InvalidRequest: {}, EngineUnavailable: {} }, methods: { head: { output: { type: "object", properties: { tx: { type: "integer" } }, required: ["tx"], additionalProperties: false }, errors: ["InvalidRequest", "EngineUnavailable"] } } };
  const r = (outcome: unknown): Raw => ({ settled: "resolved", outcome });
  const good: Raw[] = [r({ ok: true, value: { tx: 1 } }), r({ ok: false, code: "InvalidRequest", message: "no" }), r({ ok: false, code: "EngineUnavailable", message: "x", details: { retryable: true } })];
  const bad: Raw[] = [{ settled: "rejected", error: "boom" }, r({ error: "untyped" }), r({ ok: true, value: { tx: "1" } }), r({ ok: true, value: { tx: 1, extra: 1 } }), r({ ok: true, value: { tx: 1 }, more: 1 }),
    r({ ok: false, code: "Conflict", message: "x" }), r({ ok: false, code: "InvalidRequest", message: "" }), r({ ok: false, code: "InvalidRequest", message: "x".repeat(1001) }),
    r({ ok: false, code: "InvalidRequest", message: "x", details: [1] }), r({ ok: false, code: "EngineUnavailable", message: "x" }), r({ ok: "yes" })];
  const f: string[] = [];
  good.forEach((g, i) => { const p = envelopeProblems("head", g, contract); if (p.length) f.push("envelope control: good outcome " + i + " refused: " + p[0]); });
  bad.forEach((b, i) => { if (!envelopeProblems("head", b, contract).length) f.push("envelope control: bad outcome " + i + " accepted"); });
  return f;
}
