// P3 gate harness (docs/contracts/p3.md §15). Runs copies of worker/dist (or the gate's stub) in
// local workerd behind the gate's caller Worker, the only service with a socket, which calls the
// `Docs` entrypoint over a Service Binding. Node only (spawns workerd); the reference core is
// src/ imported in this process.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, openSync, closeSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { sha256 } from "@noble/hashes/sha2.js";

export const GATE = fileURLToPath(new URL("./", import.meta.url));
export const ROOT = fileURLToPath(new URL("../", import.meta.url));
export const DIST = process.env.P3_DIST ?? ROOT + "worker/dist/";  // P3_DIST: dry runs against the stub only
export const STUB = GATE + "stub/";
export const OUT = GATE + "out/";
export const WORKERD = ROOT + "node_modules/.bin/workerd";
export const CALLER_DATE = "2026-12-01";

export const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
export const sha = (b: Uint8Array | string) => hex(sha256(typeof b === "string" ? new TextEncoder().encode(b) : b));
export const corpus = (name: string) => new Uint8Array(readFileSync(GATE + "corpus/" + name));
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function canon(v: unknown): string {
  if (v === undefined) return "undefined";
  if (v instanceof Uint8Array) return JSON.stringify({ bytes: hex(sha256(v)), length: v.length });
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return "[" + v.map(canon).join(",") + "]";
  const o = v as Record<string, unknown>;
  return "{" + Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => JSON.stringify(k) + ":" + canon(o[k])).join(",") + "}";
}
export const short = (v: unknown, n = 300) => { const s = typeof v === "string" ? v : canon(v); return s.length <= n ? s : s.slice(0, n) + "… (" + s.length + " chars)"; };

/** Collected failures of one step. */
export class Failures extends Array<string> {
  check(cond: unknown, label: string, detail?: unknown): boolean {
    if (!cond) this.push(label + (detail === undefined ? "" : ": " + short(detail, 600)));
    return !!cond;
  }
  eq(got: unknown, want: unknown, label: string): boolean {
    const g = canon(got), w = canon(want);
    if (g !== w) this.push(label + "\n      want " + short(w, 500) + "\n      got  " + short(g, 500));
    return g === w;
  }
}

// ---------------------------------------------------------------- the contract under test

export const METHODS = ["create", "open", "describe", "find", "read", "view", "proposals", "capabilities", "head", "changesSince",
  "lastEdited", "traceInstance", "verifyIntegrity", "export", "apply", "propose", "accept", "reject", "undo", "revertTo", "fork",
  "destroy", "migrate"] as const;
export const WRITES = ["create", "open", "apply", "propose", "accept", "reject", "undo", "revertTo", "fork", "destroy", "migrate"];
export const KEYED = ["apply", "propose", "accept", "reject", "undo", "revertTo", "fork"];
export const RETRYABLE = ["EngineUnavailable", "EngineMismatch", "MigrationFailed"];
export const CORE_LIMIT_KEYS = ["maxEdits", "maxTextChars", "maxReasonChars", "minDescribeBudget", "maxDescribeBudget", "defaultDescribeBudget",
  "maxFindResults", "maxReadBlocks", "minDiffLimit", "maxDiffLimit", "defaultDiffLimit", "maxPreviousEdits", "maxChangesSinceTx", "maxChangesBytes", "handleMaxAge"];
export const LIMITS = {
  contextMaxAgeMs: 30000, contextMaxFutureMs: 5000, maxRequestId: 9007199254740991, maxRequestBytes: 1048576,
  maxImportBytes: 16777216, maxMarkdownImportBytes: 4194304, maxImportExpandedBytes: 67108864, maxBlocks: 2500, maxResultBytes: 25165824, partBytes: 1000000,
  snapshotEvery: 64, snapshotJournalBytes: 4194304, snapshotReplayBytes: 33554432, historyWindow: 256,
};
export const HOST_CODES = ["InvalidContext", "TenantMismatch", "RoleForbidden", "DocumentNotFound", "DocumentExists", "Deleted",
  "RequestTooLarge", "RequestMismatch", "ResultTooLarge", "DocumentTooLarge", "EngineMismatch", "MigrationFailed", "EngineUnavailable"];
export const CORE_CODES = ["InvalidRequest", "InvalidEdit", "BatchLimitExceeded", "TextTooLong", "UnknownBlock", "NoMatch", "AmbiguousMatch",
  "PartialGrapheme", "UnsupportedRange", "HandleExpired", "Conflict", "TxOutOfRange", "ProposalNotFound", "ProposalClosed", "ProposalStale",
  "ProposalOverlap", "StaleProposals", "ExportUnsupported", "ExportMismatch", "Lossy", "ChangesUnavailable", "ImportFailed", "ImportTooLarge",
  "ReviewRequired"];

// ---------------------------------------------------------------- contexts and the clock

export const ORG = "org_gate", CANVAS = "cnv_gate";
export const CLOCK = { start: Date.UTC(2026, 11, 18, 9, 0, 0), step: 1000 };
export const ACTORS: Record<string, { kind: string; id: string; label: string }> = {
  person: { kind: "person", id: "usr_dana", label: "Dana Ortiz" },
  agent: { kind: "agent", id: "agt_review", label: "Review Agent" },
  reviewer: { kind: "person", id: "usr_lee", label: "Lee Park" },
  grant: { kind: "grant", id: "grt_pin", label: "PIN guest" },
  system: { kind: "system", id: "sys_canvas", label: "Canvas" },
};
let docCounter = 0;
export function docId(tag = ""): string {
  docCounter++;
  return "doc_" + sha(GATE + ":" + tag + ":" + docCounter + ":" + process.pid + ":" + Date.now()).slice(0, 32);
}
export type Ctx = { version: 1; issuedAt: number | { $now: number }; organization: string; canvas: string; document: string; actor: { kind: string; id: string; label: string }; role: string };
export function ctx(document: string, who = "person", role = "editor", over: Partial<Ctx> = {}): Ctx {
  return { version: 1, issuedAt: { $now: 0 }, organization: ORG, canvas: CANVAS, document, actor: ACTORS[who], role, ...over };
}
/** The core's ctx for tx `tx` written by `who` (p3 §3, §9 clock). */
export function coreCtx(who: string, tx: number) {
  const a = ACTORS[who];
  const kind = a.kind === "agent" ? "agent" : a.kind === "system" ? "system" : "person";
  return { actor: { id: a.id, kind, name: a.label }, time: new Date(CLOCK.start + tx * CLOCK.step).toISOString().replace(/\.\d{3}Z$/, "Z") };
}

// ---------------------------------------------------------------- staging and workerd

/** docMemoryMb: the Worker's isolate memory limit (workerd Worker.limits.memoryMb; default 128, Cloudflare's). */
export type StageOpts = { dist?: string; host?: unknown; compat?: { date: string; flags: string[] }; docMemoryMb?: number };
export const ISOLATE_MB = 128;

export function wranglerOf(dist = DIST): any {
  try { return JSON.parse(readFileSync(dist + "wrangler.json", "utf8")); } catch { return {}; }
}

/** Copies the modules and the gate's caller and probe into `dir`; writes config.capnp. */
export function stage(dir: string, opts: StageOpts = {}): string {
  const dist = opts.dist ?? DIST;
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir + "state", { recursive: true });
  const modules = readdirSync(dist).filter((n) => n.endsWith(".mjs") || n.endsWith(".wasm")).sort();
  if (!modules.includes("doc.mjs")) throw new Error("no doc.mjs in " + dist);
  for (const m of modules) copyFileSync(dist + m, dir + m);
  for (const f of ["caller.mjs", "probe.mjs"]) copyFileSync(GATE + f, dir + f);
  const w = wranglerOf(dist);
  const date = opts.compat?.date ?? w.compatibility_date ?? CALLER_DATE;
  const flags = (opts.compat?.flags ?? w.compatibility_flags ?? []).map((f: string) => JSON.stringify(f)).join(", ");
  const mods = (main: string) => [main, ...modules.filter((m) => m !== main)].map((n) => `(name = "${n}", ${n.endsWith(".wasm") ? "wasm" : "esModule"} = embed "${n}")`).join(", ");
  let host = "";
  if (opts.host !== undefined) {
    writeFileSync(dir + "host.json", JSON.stringify(opts.host));
    host = `, (name = "HOST", text = embed "host.json")`;
  }
  writeFileSync(dir + "config.capnp", `using W = import "/workerd/workerd.capnp";
const config :W.Config = (
  sockets = [(name = "http", address = "127.0.0.1:0", http = (), service = "caller")],
  services = [
    (name = "state", disk = (writable = true)),
    (name = "doc", worker = (
      limits = (memoryMb = ${opts.docMemoryMb ?? ISOLATE_MB}),
      compatibilityDate = "${date}",
      compatibilityFlags = [${flags}],
      modules = [${mods("doc.mjs")}],
      bindings = [(name = "DOCUMENTS", durableObjectNamespace = "DocumentObject")${host}],
      durableObjectNamespaces = [(className = "DocumentObject", uniqueKey = "p3-chiselkit-doc", enableSql = true)],
      durableObjectStorage = (localDisk = "state"))),
    (name = "probe", worker = (
      compatibilityDate = "${date}",
      compatibilityFlags = [${flags}],
      modules = [(name = "probe.mjs", esModule = embed "probe.mjs"), ${mods("doc.mjs")}])),
    (name = "caller", worker = (
      limits = (memoryMb = 3584),
      compatibilityDate = "${CALLER_DATE}",
      modules = [(name = "caller.mjs", esModule = embed "caller.mjs")],
      bindings = [(name = "DOCS", service = (name = "doc", entrypoint = "Docs")),
                  (name = "DOCS_FETCH", service = "doc"),
                  (name = "PROBE", service = "probe")]))
  ]
);
`);
  return dir;
}

export type Raw = { settled: "resolved" | "rejected"; outcome?: any; json?: string | null; ms?: number; error?: string };
export class Result {
  readonly method: string; readonly raw: Raw;
  constructor(method: string, raw: Raw) { this.method = method; this.raw = raw; }
  get resolved() { return this.raw.settled === "resolved"; }
  get outcome() { return this.resolved ? decode(this.raw.outcome) : undefined; }
  get json() { return this.raw.json ?? null; }
  get ms() { return this.raw.ms ?? 0; }
  get ok() { return this.outcome?.ok === true; }
  get value() { return this.ok ? this.outcome.value : undefined; }
  get code() { return this.outcome && this.outcome.ok === false ? this.outcome.code : undefined; }
  get details() { return this.outcome?.details; }
  describe() { return this.resolved ? this.method + " → " + short(this.outcome, 400) : this.method + " rejected: " + (this.raw.error ?? "").slice(0, 300); }
}

export function encode(v: unknown): unknown {
  if (v instanceof Uint8Array) return { $bytes: Buffer.from(v).toString("base64") };
  if (v === undefined) return { $undefined: true };
  if (typeof v === "number" && !Number.isFinite(v)) return { $number: String(v) };
  if (Array.isArray(v)) return v.map(encode);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, encode(x)]));
  return v;
}
export function decode(v: any): any {
  if (Array.isArray(v)) return v.map(decode);
  if (v && typeof v === "object") {
    const keys = Object.keys(v);
    if (keys.length === 1 && keys[0] === "$bytes") return new Uint8Array(Buffer.from(v.$bytes, "base64"));
    if (keys.length === 1 && keys[0] === "$undefined") return undefined;
    if (keys.length === 1 && keys[0] === "$number") return Number(v.$number);
    return Object.fromEntries(keys.map((k) => [k, decode(v[k])]));
  }
  return v;
}

/** Every outcome seen in a run, for the envelope and schema checks (p3 §2, §10). */
export const observed: { method: string; raw: Raw; outcome: any }[] = [];

export class Bridge {
  readonly url: string;
  constructor(url: string) { this.url = url; }
  async post(command: unknown, timeoutMs = 600_000): Promise<any> {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const r = await fetch(this.url, { method: "POST", body: JSON.stringify(command), headers: { "content-type": "application/json" }, signal: ac.signal });
      const text = await r.text();
      if (r.status !== 200) throw new Error("caller answered " + r.status + ": " + text.slice(0, 300));
      return JSON.parse(text);
    } finally { clearTimeout(t); }
  }
  private note(r: Result) { observed.push({ method: r.method, raw: r.raw, outcome: r.outcome }); return r; }
  async raw(method: string, args: unknown[]): Promise<Result> { return this.note(new Result(method, await this.post({ op: "call", method, args: encode(args) }))); }
  async call(method: string, c: unknown, input: unknown): Promise<Result> { return this.raw(method, [c, input]); }
  async batch(calls: [string, unknown[]][]): Promise<Result[]> {
    const raws: Raw[] = await this.post({ op: "batch", calls: calls.map(([method, args]) => ({ method, args: encode(args) })) });
    return raws.map((r, i) => this.note(new Result(calls[i][0], r)));
  }
  async drop(method: string, args: unknown[]) { return this.post({ op: "drop", method, args: encode(args) }); }
  async detach(method: string, args: unknown[]) { return this.post({ op: "detach", method, args: encode(args) }); }
  async fetchDefault(method: string, path: string) { return this.post({ op: "fetch", method, path }); }
  async probe() { return this.post({ op: "probe" }); }
}

/** One workerd process serving a staged directory, with persistent Durable Object storage. */
export class Workerd {
  proc?: ChildProcess;
  bridge?: Bridge;
  readonly log: string;
  readonly dir: string;
  constructor(dir: string) { this.dir = dir; this.log = dir + "workerd.log"; }
  async start(timeoutMs = 60_000): Promise<Bridge> {
    const fd = openSync(this.log, "a");
    const proc = spawn(WORKERD, ["serve", "config.capnp", "-d", "state=" + this.dir + "state", "--control-fd", "3"], { cwd: this.dir, stdio: ["ignore", fd, fd, "pipe"] });
    closeSync(fd);
    this.proc = proc;
    const port = await new Promise<number>((resolve, reject) => {
      let buf = "";
      const timer = setTimeout(() => reject(new Error("workerd did not bind: " + this.logText().slice(-1500))), timeoutMs);
      (proc.stdio[3] as any).on("data", (d: Buffer) => {
        buf += d.toString();
        const line = buf.split("\n").find((l) => l.includes('"listen"'));
        if (line) { clearTimeout(timer); resolve(JSON.parse(line).port); }
      });
      proc.on("exit", () => { clearTimeout(timer); reject(new Error("workerd exited: " + this.logText().slice(-1500))); });
    });
    this.bridge = new Bridge("http://127.0.0.1:" + port + "/");
    return this.bridge;
  }
  logText(): string { try { return readFileSync(this.log, "utf8"); } catch { return ""; } }
  logSize(): number { try { return statSync(this.log).size; } catch { return 0; } }
  async stop() {
    const p = this.proc;
    if (!p || p.exitCode !== null || p.signalCode !== null) return;
    const done = new Promise((r) => p.once("exit", r));
    p.kill("SIGTERM");
    const t = setTimeout(() => p.kill("SIGKILL"), 15_000);
    await done;
    clearTimeout(t);
  }
  /** SIGKILL: a crash; nothing is flushed by the process itself. */
  async kill() {
    const p = this.proc;
    if (!p || p.exitCode !== null || p.signalCode !== null) return;
    const done = new Promise((r) => p.once("exit", r));
    p.kill("SIGKILL");
    await done;
  }
  async restart(): Promise<Bridge> { await this.stop(); return this.start(); }
  /** Waits until `marker` appears in the log after byte `from`. */
  async waitLog(marker: string, from: number, timeoutMs = 30_000): Promise<boolean> {
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) {
      if (this.logText().slice(from).includes(marker)) return true;
      await sleep(25);
    }
    return false;
  }
  rssKiB(): number { return this.proc?.pid ? rssOf(this.proc.pid) : 0; }
}

/** Resident set size of a process in KiB (Linux /proc, macOS ps). */
export function rssOf(pid: number): number {
  if (process.platform === "linux") {
    const m = /VmRSS:\s+(\d+)/.exec(readFileSync("/proc/" + pid + "/status", "utf8"));
    return m ? Number(m[1]) : 0;
  }
  const r = spawnSync("ps", ["-o", "rss=", "-p", String(pid)], { encoding: "utf8" });
  return Number(r.stdout.trim()) || 0;
}

/** Samples a process's RSS every `everyMs` until stopped; returns the peak in KiB. */
export function sampler(pid: number, everyMs = 20) {
  let peak = rssOf(pid);
  const timer = setInterval(() => { try { peak = Math.max(peak, rssOf(pid)); } catch { /* exited */ } }, everyMs);
  if (process.platform === "linux") { try { writeFileSync("/proc/" + pid + "/clear_refs", "5"); } catch { /* not permitted */ } }
  return {
    stop(): number {
      clearInterval(timer);
      try {
        peak = Math.max(peak, rssOf(pid));
        if (process.platform === "linux") {
          const m = /VmHWM:\s+(\d+)/.exec(readFileSync("/proc/" + pid + "/status", "utf8"));
          if (m) peak = Math.max(peak, Number(m[1]));
        }
      } catch { /* exited */ }
      return peak;
    },
  };
}

export async function withWorkerd<T>(name: string, opts: StageOpts, f: (b: Bridge, w: Workerd) => Promise<T>): Promise<T> {
  const dir = stage(OUT + name + "/", opts);
  const w = new Workerd(dir);
  const b = await w.start();
  try { return await f(b, w); } finally { await w.stop(); }
}

// ---------------------------------------------------------------- the reference core (Node)

export async function reference() {
  return await import("../src/index.ts");
}

/** A Node core fed the same writes as a Worker document, for differential checks. */
export class Twin {
  core: any;
  who: string[] = [];
  constructor(core: any) { this.core = core; }
  static async open(source: any, who = "person", idSeed: string) {
    const api: any = await reference();
    const o = await api.openDoc({ ctx: coreCtx(who, 0), idSeed, source });
    if (!o.ok) throw new Error("twin open: " + o.code + " " + o.message);
    return new Twin(o.value);
  }
  head(): number { return this.core.head().value.tx; }
  write(method: string, input: Record<string, unknown>, who: string): any {
    const { requestId: _r, ...rest } = input;
    const f = method === "revertTo" ? "revertTo" : method;
    return this.core[f]({ ...rest, ctx: coreCtx(who, this.head() + 1) });
  }
  async read(method: string, input: any): Promise<any> {
    switch (method) {
      case "traceInstance": return this.core.trace(input);
      case "export": {
        const { format, ...rest } = input;
        return format === "markdown" ? this.core.exportMarkdown(rest) : await this.core.exportDocx(rest);
      }
      case "head": return this.core.head();
      default: return this.core[method](input);
    }
  }
}

export function lockFiles(): Record<string, string> {
  const out: Record<string, string> = {};
  const skip = (r: string) => r === "LOCK.json" || r === "AMENDMENTS.md" || r.startsWith("out/");
  const walk = (rel: string) => {
    for (const n of readdirSync(GATE + rel).sort()) {
      const r = rel + n;
      if (statSync(GATE + r).isDirectory()) walk(r + "/");
      else if (!skip(r)) out[r] = hex(sha256(new Uint8Array(readFileSync(GATE + r))));
    }
  };
  walk("");
  for (const ext of ["../scripts/check-doc-deploy.ts"]) out[ext] = hex(sha256(new Uint8Array(readFileSync(GATE + ext))));
  return out;
}
export const exists = existsSync;
