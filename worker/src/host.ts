// Shared Worker helpers: outcomes, the test-only HOST binding (p3 §9), clocks and actors (p3 §3).
import type { Ctx as CoreCtx } from "../../src/index.ts";

export type Out = { ok: true; value: any } | { ok: false; code: string; message: string; details?: Record<string, unknown> };
export const ok = (value: unknown): Out => ({ ok: true, value });
export const fail = (code: string, message: string, details?: Record<string, unknown>): Out => (details ? { ok: false, code, message, details } : { ok: false, code, message });
export const unavailable = (): Out => fail("EngineUnavailable", "the document engine is unavailable; retry the same call", { retryable: true });

export type Ctx = { version: 1; issuedAt: number; organization: string; canvas: string; document: string; actor: { kind: string; id: string; label: string }; role: string };
type Fault = { document: string; method?: string; at: string; times?: number };
type Host = { clock?: { start: number; step: number }; faults?: Fault[] };

let parsedFrom: string | undefined;
let parsed: Host | null = null;
const fired = new Map<number, number>();
export function host(env: any): Host | null {
  const text = env?.HOST;
  if (typeof text !== "string") return null;
  if (text !== parsedFrom) {
    parsedFrom = text;
    try { parsed = JSON.parse(text); } catch { parsed = {}; }
    fired.clear();
  }
  return parsed;
}
/** True when a HOST fault matches this call (and counts it). */
export function fault(env: any, document: string, method: string, at: string): boolean {
  const h = host(env);
  if (!h?.faults) return false;
  for (let i = 0; i < h.faults.length; i++) {
    const f = h.faults[i];
    if (f.document !== document || f.at !== at || (f.method !== undefined && f.method !== method)) continue;
    const n = fired.get(i) ?? 0;
    if (n >= (f.times ?? 1)) continue;
    fired.set(i, n + 1);
    return true;
  }
  return false;
}
export async function hang(env: any, document: string, method: string, at: string) {
  if (fault(env, document, method, at)) {
    console.log("P3 FAULT " + at);
    await new Promise(() => {});
  }
}
export function loaded(env: any, document: string, how: string) {
  if (host(env)) console.log("P3 LOAD " + document + " " + how);
}
const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
/** The time of tx `tx` (HOST's clock in tests, else the Worker's). */
export function timeOf(env: any, tx: number): string {
  const c = host(env)?.clock;
  return c ? iso(c.start + tx * c.step) : iso(Date.now());
}
export function coreCtx(env: any, c: Ctx, tx: number): CoreCtx {
  const kind = c.actor.kind === "agent" ? "agent" : c.actor.kind === "system" ? "system" : "person";
  return { actor: { id: c.actor.id, kind, name: c.actor.label }, time: timeOf(env, tx) };
}
/** Recorded as people, but not known to be one: held to the agent rules in review (p3b §2). */
export const isGuest = (c: Ctx) => c.actor.kind === "grant" || c.actor.kind === "visitor";
export const sameTenant = (a: { organization: string; canvas: string }, b: { organization: string; canvas: string }) => a.organization === b.organization && a.canvas === b.canvas;

export function canonical(v: unknown): string {
  if (v instanceof Uint8Array) return JSON.stringify({ $bytes: v.length });
  if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "null";
  if (Array.isArray(v)) return "[" + v.map(canonical).join(",") + "]";
  const o = v as Record<string, unknown>;
  return "{" + Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => JSON.stringify(k) + ":" + canonical(o[k])).join(",") + "}";
}
/** UTF-8 bytes of a value's JSON, with byte arrays counted as their length (p3 §12). */
export function jsonBytes(v: unknown): number {
  let extra = 0;
  const s = JSON.stringify(v, (_k, x) => { if (x instanceof Uint8Array) { extra += x.length; return ""; } return x; }) ?? "";
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1; else if (c < 0x800) n += 2; else if (c >= 0xd800 && c < 0xdc00) { n += 4; i++; } else n += 3;
  }
  return n + extra;
}
