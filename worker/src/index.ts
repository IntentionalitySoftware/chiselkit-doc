// The chiselkit-doc Worker (docs/contracts/p3.md): the `Docs` entrypoint, reached only over a Service
// Binding, checks the caller's context and input, then hands each call to its document's object.
import { WorkerEntrypoint } from "cloudflare:workers";
import type { DocsContract, Outcome } from "../dist/contract.ts";
import { METHODS, LIMITS, DEFS } from "./contract.ts";
import { fail, unavailable, jsonBytes, type Out, type Ctx } from "./host.ts";
export { DocumentObject } from "./object.ts";

const WRITES = new Set(Object.keys(METHODS).filter((m) => METHODS[m].write));
const KINDS = new Set(["person", "agent", "grant", "visitor", "system"]);
const ROLES = new Set(["viewer", "participant", "editor", "manager", "system"]);
const CONTROL = /[\u0000-\u001f\u007f]/;
const isPlain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Uint8Array) && Object.getPrototypeOf(v) === Object.prototype;
const name = (v: unknown) => typeof v === "string" && v.length >= 1 && v.length <= 256 && !CONTROL.test(v);
const defined = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

/** The context check of p3 §3 (shape, version, freshness). */
function contextProblem(c: unknown, field?: string): Out | null {
  const bad = (reason: string, what: string) => fail("InvalidContext", (field ? field + ": " : "") + what, field ? { reason, field } : { reason });
  if (!isPlain(c)) return bad("shape", "the context must be an object");
  const keys = Object.keys(c).sort().join();
  if (keys !== "actor,canvas,document,issuedAt,organization,role,version") return bad("shape", "the context must have exactly version, issuedAt, organization, canvas, document, actor and role");
  if (c.version !== 1) return bad("version", "context version must be 1");
  if (!Number.isSafeInteger(c.issuedAt)) return bad("shape", "issuedAt must be integer Unix milliseconds");
  if (!name(c.organization) || !name(c.canvas)) return bad("shape", "organization and canvas must be 1–256 characters without control characters");
  if (typeof c.document !== "string" || !/^doc_[0-9a-f]{32}$/.test(c.document)) return bad("shape", "document must be doc_ and 32 lowercase hex digits");
  const a = c.actor;
  if (!isPlain(a) || Object.keys(a).sort().join() !== "id,kind,label" || !KINDS.has(a.kind as string) || !name(a.id) || !name(a.label)) return bad("shape", "actor must be exactly { kind, id, label }");
  if (!ROLES.has(c.role as string)) return bad("shape", "unknown role");
  const now = Date.now();
  if ((c.issuedAt as number) < now - LIMITS.contextMaxAgeMs) return bad("stale", "the context is older than contextMaxAgeMs");
  if ((c.issuedAt as number) > now + LIMITS.contextMaxFutureMs) return bad("future", "the context is issued in the future");
  return null;
}

/** Top-level input fields against the method's input schema (p3 §2); inner fields are the core's. */
function inputProblem(method: string, input: Record<string, unknown>): string | null {
  const s = METHODS[method].input;
  for (const k of s.required ?? []) if (!(k in input)) return "missing " + k;
  for (const [k, v] of Object.entries(input)) {
    const p = s.properties?.[k];
    if (!p) return "unknown field " + k;
    if (!fieldOk(v, p)) return k + " has the wrong type";
  }
  return null;
}
function fieldOk(v: unknown, p: Record<string, any>): boolean {
  if (p.$ref) return p.$ref === "#/$defs/CallerContext" ? true : p.$ref === "#/$defs/Json" ? true : fieldOk(v, DEFS[p.$ref.slice(8)]);
  if (p.enum) return p.enum.includes(v);
  switch (p.type) {
    case "string": return typeof v === "string";
    case "integer": return Number.isInteger(v) && (p.minimum === undefined || (v as number) >= p.minimum) && (p.maximum === undefined || (v as number) <= p.maximum);
    case "boolean": return typeof v === "boolean";
    case "bytes": return v instanceof Uint8Array;
    case "array": return Array.isArray(v);
    default: return true;
  }
}

/** Sum of a ZIP's declared uncompressed entry sizes (central directory), or null when unreadable. */
function expandedSize(b: Uint8Array): number | null {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) {
    if (dv.getUint32(i, true) !== 0x06054b50) continue;
    const count = dv.getUint16(i + 10, true);
    let p = dv.getUint32(i + 16, true), total = 0;
    for (let k = 0; k < count; k++) {
      if (p + 46 > b.length || dv.getUint32(p, true) !== 0x02014b50) return null;
      total += dv.getUint32(p + 24, true);
      p += 46 + dv.getUint16(p + 28, true) + dv.getUint16(p + 30, true) + dv.getUint16(p + 32, true);
    }
    return total;
  }
  return null;
}

async function serve(env: any, method: string, c: unknown, inputIn: unknown): Promise<Outcome<any>> {
  return (await check(env, method, c, inputIn)) as Outcome<any>;
}
async function check(env: any, method: string, c: unknown, inputIn: unknown): Promise<Out> {
  try {
    const bad = contextProblem(c);
    if (bad) return bad;
    const ctx = c as Ctx;
    if (WRITES.has(method) && ctx.role === "viewer") return fail("RoleForbidden", "a viewer cannot " + method);
    if (method === "migrate" && ctx.role !== "manager" && ctx.role !== "system") return fail("RoleForbidden", "migrate needs the manager or system role");
    if (!isPlain(inputIn)) return fail("InvalidRequest", "the input must be an object");
    const input = defined(inputIn);
    if (method !== "open" && jsonBytes(input) > LIMITS.maxRequestBytes) return fail("RequestTooLarge", "the input is over maxRequestBytes", { limit: "maxRequestBytes", max: LIMITS.maxRequestBytes });
    const problem = inputProblem(method, input);
    if (problem) return fail("InvalidRequest", method + ": " + problem);
    if (method === "fork") {
      const tb = contextProblem(input.target, "target");
      if (tb) return tb;
      const t = input.target as Ctx;
      if (t.role === "viewer") return fail("RoleForbidden", "a viewer cannot be the fork's target");
      if (t.document === ctx.document) return fail("InvalidRequest", "the target must be another document");
    }
    if (method === "open") {
      const bytes = input.bytes as Uint8Array;
      if (input.format === "docx") {
        if (bytes.length > LIMITS.maxImportBytes) return fail("ImportTooLarge", "the upload is over maxImportBytes", { limit: "maxImportBytes", max: LIMITS.maxImportBytes });
        const expanded = expandedSize(bytes);
        if (expanded !== null && expanded > LIMITS.maxImportExpandedBytes) return fail("ImportTooLarge", "the upload expands past maxImportExpandedBytes", { limit: "maxImportExpandedBytes", max: LIMITS.maxImportExpandedBytes });
      } else if (bytes.length > LIMITS.maxMarkdownImportBytes) return fail("ImportTooLarge", "the upload is over maxMarkdownImportBytes", { limit: "maxMarkdownImportBytes", max: LIMITS.maxMarkdownImportBytes });
    }
    const ns = env.DOCUMENTS;
    const out = await ns.get(ns.idFromName(ctx.document)).call(method, ctx, input);
    if (!out || typeof out !== "object" || typeof out.ok !== "boolean") return unavailable();
    return out;
  } catch {
    return unavailable();
  }
}

export class Docs extends WorkerEntrypoint {
  create(c: unknown, input: unknown) { return serve(this.env, "create", c, input); }
  open(c: unknown, input: unknown) { return serve(this.env, "open", c, input); }
  describe(c: unknown, input: unknown) { return serve(this.env, "describe", c, input); }
  find(c: unknown, input: unknown) { return serve(this.env, "find", c, input); }
  read(c: unknown, input: unknown) { return serve(this.env, "read", c, input); }
  view(c: unknown, input: unknown) { return serve(this.env, "view", c, input); }
  proposals(c: unknown, input: unknown) { return serve(this.env, "proposals", c, input); }
  capabilities(c: unknown, input: unknown) { return serve(this.env, "capabilities", c, input); }
  head(c: unknown, input: unknown) { return serve(this.env, "head", c, input); }
  changesSince(c: unknown, input: unknown) { return serve(this.env, "changesSince", c, input); }
  lastEdited(c: unknown, input: unknown) { return serve(this.env, "lastEdited", c, input); }
  traceInstance(c: unknown, input: unknown) { return serve(this.env, "traceInstance", c, input); }
  verifyIntegrity(c: unknown, input: unknown) { return serve(this.env, "verifyIntegrity", c, input); }
  export(c: unknown, input: unknown) { return serve(this.env, "export", c, input); }
  apply(c: unknown, input: unknown) { return serve(this.env, "apply", c, input); }
  propose(c: unknown, input: unknown) { return serve(this.env, "propose", c, input); }
  accept(c: unknown, input: unknown) { return serve(this.env, "accept", c, input); }
  reject(c: unknown, input: unknown) { return serve(this.env, "reject", c, input); }
  undo(c: unknown, input: unknown) { return serve(this.env, "undo", c, input); }
  revertTo(c: unknown, input: unknown) { return serve(this.env, "revertTo", c, input); }
  fork(c: unknown, input: unknown) { return serve(this.env, "fork", c, input); }
  destroy(c: unknown, input: unknown) { return serve(this.env, "destroy", c, input); }
  migrate(c: unknown, input: unknown) { return serve(this.env, "migrate", c, input); }
}

// The entrypoint satisfies the generated contract (p3 §10); checked by tsc, erased by the bundler.
function satisfies(d: Docs): DocsContract { return d; }
void satisfies;

export default {
  async fetch(): Promise<Response> { return new Response("not found", { status: 404 }); },
};
