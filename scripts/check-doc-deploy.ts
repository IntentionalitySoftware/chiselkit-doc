// P3 release check (docs/contracts/p3.md §11): the chiselkit-doc Worker deploys with no public
// route and exposes no RPC method outside its allow-list.
//   node scripts/check-doc-deploy.ts worker/dist        wrangler.json rules, then the RPC allow-list in workerd
//   node scripts/check-doc-deploy.ts --config <file>    wrangler.json rules only
//   node scripts/check-doc-deploy.ts --self-test        refuses the mutants
import { spawn } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const NAME = "chiselkit-doc", STAGING = "chiselkit-staging-doc", MAIN = "doc.mjs", CLASS = "DocumentObject", BINDING = "DOCUMENTS";
const MAX_SAMPLING = 0.1;
const ROUTE_KEYS = new Set(["route", "routes", "custom_domain", "custom_domains"]);
export const DOCS_ALLOW = ["accept", "apply", "capabilities", "changesSince", "create", "describe", "destroy", "export", "fetch", "find", "fork", "head",
  "lastEdited", "migrate", "open", "propose", "proposals", "read", "reject", "revertTo", "traceInstance", "undo", "verifyIntegrity", "view"];
export const OBJECT_ALLOW = ["call", "forkImage", "forkTarget", "markTombstone", "tombstonePin"];
const BINDINGS = JSON.stringify([{ name: BINDING, class_name: CLASS }]);

function* walk(v: unknown, path = "$"): Generator<[string, string, unknown]> {
  if (Array.isArray(v)) { for (let i = 0; i < v.length; i++) yield* walk(v[i], path + "[" + i + "]"); return; }
  if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) { yield [path + "." + k, k, x]; yield* walk(x, path + "." + k); }
}
const rateOk = (x: unknown) => typeof x === "number" && x > 0 && x <= MAX_SAMPLING;

export function configProblems(c: any): string[] {
  const out: string[] = [];
  if (!c || typeof c !== "object" || Array.isArray(c)) return ["the configuration is not a JSON object"];
  for (const [path, key, value] of walk(c)) {
    if (ROUTE_KEYS.has(key)) out.push(path + ": routes and custom domains are forbidden (the only way in is the Service Binding)");
    if (key === "logpush" && value !== false) out.push(path + ": logpush is not allowed");
    if (key === "tail_consumers") out.push(path + ": tail consumers are not allowed");
    if ((key === "name" && value === "HOST") || (["vars", "text_blobs", "data_blobs", "wasm_modules"].includes(key) && value && typeof value === "object" && "HOST" in (value as object)))
      out.push(path + ": HOST is a test-only binding and must not deploy");
  }
  if (c.name !== NAME) out.push(`name is ${JSON.stringify(c.name)}, expected ${NAME}`);
  if (c.main !== MAIN) out.push(`main is ${JSON.stringify(c.main)}, expected ${MAIN}`);
  if (typeof c.compatibility_date !== "string") out.push("compatibility_date is not set");
  const envs = c.env;
  if (!envs || typeof envs !== "object" || Array.isArray(envs) || Object.keys(envs).join() !== "staging") out.push("env must hold exactly one env, staging; got " + JSON.stringify(envs && typeof envs === "object" ? Object.keys(envs) : envs));
  const staging = envs && typeof envs === "object" && envs.staging && typeof envs.staging === "object" ? envs.staging : {};
  if (staging.name !== STAGING) out.push(`env.staging.name is ${JSON.stringify(staging.name)}, expected ${STAGING}`);
  for (const [path, block] of [["$", c], ["$.env.staging", staging]] as const) {
    for (const k of ["workers_dev", "preview_urls"]) if (block[k] !== false) out.push(`${path}.${k} must be exactly false, got ${JSON.stringify(block[k])}`);
    for (const k of ["services", "triggers"]) if (k in block) out.push(`${path}.${k} is not allowed`);
    if (JSON.stringify(block.durable_objects?.bindings) !== BINDINGS) out.push(`${path}.durable_objects.bindings must be exactly ${BINDINGS} (wrangler does not inherit it), got ${JSON.stringify(block.durable_objects?.bindings)}`);
    const obs = block.observability ?? c.observability;
    if (!obs || obs.enabled !== true || !rateOk(obs.head_sampling_rate)) { out.push(`${path}.observability must be enabled with 0 < head_sampling_rate <= ${MAX_SAMPLING}, got ${JSON.stringify(obs)}`); continue; }
    if (obs.logs !== undefined && (!obs.logs || typeof obs.logs !== "object" || ("head_sampling_rate" in obs.logs && !rateOk(obs.logs.head_sampling_rate)))) out.push(`${path}.observability.logs sampling must be above 0 and at most ${MAX_SAMPLING}`);
    if (obs.traces !== undefined && !(obs.traces && obs.traces.enabled === false)) out.push(`${path}.observability.traces must be absent or disabled`);
  }
  const migrations = Array.isArray(c.migrations) ? c.migrations : [];
  if (!migrations.some((m: any) => Array.isArray(m?.new_sqlite_classes) && m.new_sqlite_classes.includes(CLASS))) out.push(`no migration lists ${CLASS} in new_sqlite_classes`);
  if (migrations.some((m: any) => Array.isArray(m?.new_classes) && m.new_classes.includes(CLASS))) out.push(`${CLASS} is in new_classes (key-value storage); it must be a SQLite class`);
  return out;
}

export function surfaceProblems(p: any): string[] {
  const out: string[] = [];
  if (!p || typeof p !== "object") return ["no probe report"];
  if (!Array.isArray(p.exports) || JSON.stringify([...p.exports].sort()) !== JSON.stringify(["Docs", "DocumentObject", "default"])) out.push("exports are " + JSON.stringify(p.exports) + ", expected DocumentObject, Docs, default");
  if (p.defaultFetch !== "function" || JSON.stringify(p.defaultKeys) !== JSON.stringify(["fetch"])) out.push("the default export must be exactly { fetch }");
  if (p.docsIsEntrypoint !== true) out.push("Docs is not a WorkerEntrypoint");
  if (p.objectIsDurableObject !== true) out.push("DocumentObject is not a DurableObject");
  for (const [name, list, allow] of [["Docs", p.docsMethods, DOCS_ALLOW], ["DocumentObject", p.objectMethods, OBJECT_ALLOW]] as const) {
    const extra = (Array.isArray(list) ? list : []).filter((m: string) => !allow.includes(m));
    if (!Array.isArray(list)) out.push(name + ": no method list");
    else if (extra.length) out.push(name + " exposes RPC methods outside the allow-list: " + extra.join(", ") + " (make them module functions or #private)");
  }
  return out;
}

const PROBE = `import * as production from "./doc.mjs";
import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
function methods(cls, stop) {
  const names = new Set();
  for (let proto = cls?.prototype; proto && proto !== stop?.prototype && proto !== Object.prototype; proto = Object.getPrototypeOf(proto))
    for (const name of Object.getOwnPropertyNames(proto)) {
      if (name === "constructor") continue;
      const d = Object.getOwnPropertyDescriptor(proto, name);
      if (typeof d.value === "function" || d.get || d.set) names.add(name);
    }
  return [...names].sort();
}
export default { async fetch() {
  const { Docs, DocumentObject } = production;
  return Response.json({ exports: Object.keys(production).sort(), defaultFetch: typeof production.default?.fetch,
    defaultKeys: production.default && typeof production.default === "object" ? Object.keys(production.default).sort() : null,
    docsIsEntrypoint: typeof Docs === "function" && Docs.prototype instanceof WorkerEntrypoint,
    objectIsDurableObject: typeof DocumentObject === "function" && DocumentObject.prototype instanceof DurableObject,
    docsMethods: methods(Docs, WorkerEntrypoint), objectMethods: methods(DocumentObject, DurableObject) });
} };
`;

/** Loads dist/doc.mjs in workerd (no bindings, no storage) and returns the probe's report. */
export async function probe(dist: string): Promise<any> {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const dir = mkdtempSync(tmpdir() + "/p3-probe-");
  try {
    copyFileSync(dist + "/doc.mjs", dir + "/doc.mjs");
    writeFileSync(dir + "/probe.mjs", PROBE);
    const w = JSON.parse(readFileSync(dist + "/wrangler.json", "utf8"));
    writeFileSync(dir + "/config.capnp", `using W = import "/workerd/workerd.capnp";
const config :W.Config = (
  sockets = [(name = "http", address = "127.0.0.1:0", http = (), service = "probe")],
  services = [(name = "probe", worker = (compatibilityDate = "${w.compatibility_date}", compatibilityFlags = [${(w.compatibility_flags ?? []).map((f: string) => JSON.stringify(f)).join(", ")}],
    modules = [(name = "probe.mjs", esModule = embed "probe.mjs"), (name = "doc.mjs", esModule = embed "doc.mjs")]))]);
`);
    const proc = spawn(root + "node_modules/.bin/workerd", ["serve", "config.capnp", "--control-fd", "3"], { cwd: dir, stdio: ["ignore", "pipe", "pipe", "pipe"] });
    let log = "";
    proc.stdout!.on("data", (d) => (log += d));
    proc.stderr!.on("data", (d) => (log += d));
    try {
      const port = await new Promise<number>((resolve, reject) => {
        let buf = "";
        const t = setTimeout(() => reject(new Error("workerd did not start: " + log.slice(-800))), 60_000);
        (proc.stdio[3] as any).on("data", (d: Buffer) => { buf += d; const l = buf.split("\n").find((x) => x.includes('"listen"')); if (l) { clearTimeout(t); resolve(JSON.parse(l).port); } });
        proc.on("exit", () => { clearTimeout(t); reject(new Error("workerd exited: " + log.slice(-800))); });
      });
      return await (await fetch("http://127.0.0.1:" + port + "/")).json();
    } finally { proc.kill("SIGKILL"); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export const GOOD = {
  name: NAME, main: MAIN, compatibility_date: "2026-12-01", compatibility_flags: [], workers_dev: false, preview_urls: false,
  durable_objects: { bindings: [{ name: BINDING, class_name: CLASS }] }, migrations: [{ tag: "v1", new_sqlite_classes: [CLASS] }],
  observability: { enabled: true, head_sampling_rate: 0.05 },
  env: { staging: { name: STAGING, workers_dev: false, preview_urls: false, durable_objects: { bindings: [{ name: BINDING, class_name: CLASS }] } } },
};

export function selfTest(): string[] {
  const failures: string[] = [];
  const clone = () => JSON.parse(JSON.stringify(GOOD));
  if (configProblems(GOOD).length) failures.push("the good config is refused: " + configProblems(GOOD).join("; "));
  const mutants: [string, (c: any) => void][] = [
    ["route", (c) => (c.route = "docs.example.com/*")], ["routes", (c) => (c.routes = [{ pattern: "a.example.com", zone_name: "example.com" }])],
    ["custom domain", (c) => (c.routes = [{ pattern: "a.example.com", custom_domain: true }])], ["custom_domains", (c) => (c.custom_domains = ["a.example.com"])],
    ["workers_dev true", (c) => (c.workers_dev = true)], ["workers_dev missing", (c) => delete c.workers_dev], ["preview_urls true", (c) => (c.preview_urls = true)],
    ["preview_urls missing", (c) => delete c.preview_urls], ["staging route", (c) => (c.env.staging.routes = ["x.example.com/*"])],
    ["staging workers_dev", (c) => (c.env.staging.workers_dev = true)], ["staging preview", (c) => delete c.env.staging.preview_urls],
    ["nested route", (c) => (c.observability.route = "x")], ["legacy class", (c) => (c.migrations = [{ tag: "v1", new_classes: [CLASS] }])],
    ["no migration", (c) => delete c.migrations], ["extra DO", (c) => c.durable_objects.bindings.push({ name: "X", class_name: "Other" })],
    ["staging without DO", (c) => delete c.env.staging.durable_objects], ["HOST var", (c) => (c.vars = { HOST: "{}" })],
    ["HOST text blob", (c) => (c.env.staging.text_blobs = { HOST: "host.json" })], ["service binding", (c) => (c.services = [{ binding: "X", service: "y" }])],
    ["cron", (c) => (c.triggers = { crons: ["* * * * *"] })], ["wrong main", (c) => (c.main = "worker.mjs")], ["wrong name", (c) => (c.name = "chiselkit-docs")],
    ["no staging", (c) => delete c.env], ["second env", (c) => (c.env.production = { workers_dev: false, preview_urls: false })],
    ["staging named like production", (c) => (c.env.staging.name = NAME)], ["staging default name", (c) => delete c.env.staging.name],
    ["no observability", (c) => delete c.observability], ["sampling everything", (c) => (c.observability.head_sampling_rate = 1)],
    ["sampling 0.2", (c) => (c.observability.head_sampling_rate = 0.2)], ["sampling nothing", (c) => (c.observability.head_sampling_rate = 0)],
    ["sampling unset", (c) => delete c.observability.head_sampling_rate], ["observability off", (c) => (c.observability.enabled = false)],
    ["staging samples everything", (c) => (c.env.staging.observability = { enabled: true, head_sampling_rate: 1 })],
    ["logs sampled 0.5", (c) => (c.observability.logs = { head_sampling_rate: 0.5 })], ["traces on", (c) => (c.observability.traces = { enabled: true })],
    ["logpush", (c) => (c.logpush = true)], ["tail consumer", (c) => (c.tail_consumers = [{ service: "x" }])], ["no compatibility date", (c) => delete c.compatibility_date],
  ];
  for (const [label, change] of mutants) { const c = clone(); change(c); if (!configProblems(c).length) failures.push("the release check accepted " + label); }
  const goodProbe = { exports: ["DocumentObject", "Docs", "default"], defaultFetch: "function", defaultKeys: ["fetch"], docsIsEntrypoint: true, objectIsDurableObject: true, docsMethods: DOCS_ALLOW.slice(), objectMethods: OBJECT_ALLOW.slice() };
  if (surfaceProblems(goodProbe).length) failures.push("the good surface is refused: " + surfaceProblems(goodProbe).join("; "));
  const probeMutants: [string, (p: any) => void][] = [
    ["a private helper on Docs", (p) => p.docsMethods.push("dispatch")], ["a private helper on the object", (p) => p.objectMethods.push("commit")],
    ["a getter on the object", (p) => p.objectMethods.push("sql")], ["an extra export", (p) => p.exports.push("Router")],
    ["a default router", (p) => p.defaultKeys.push("scheduled")], ["Docs not an entrypoint", (p) => (p.docsIsEntrypoint = false)],
    ["a key-value object", (p) => (p.objectIsDurableObject = false)],
  ];
  for (const [label, change] of probeMutants) { const p = JSON.parse(JSON.stringify(goodProbe)); change(p); if (!surfaceProblems(p).length) failures.push("the surface check accepted " + label); }
  if (!failures.length) console.log(`Doc release check self-test OK (1 good config, ${mutants.length} refused config mutants, ${probeMutants.length} refused surface mutants)`);
  return failures;
}

if (import.meta.url === new URL(process.argv[1], "file:").href) {
  const args = process.argv.slice(2);
  let problems: string[];
  if (args[0] === "--self-test") problems = selfTest();
  else if (args[0] === "--config" && args[1]) problems = configProblems(JSON.parse(readFileSync(args[1], "utf8")));
  else if (args.length === 1) {
    let config: any = null;
    try { config = JSON.parse(readFileSync(args[0] + "/wrangler.json", "utf8")); } catch (e) { problems = ["cannot read " + args[0] + "/wrangler.json: " + e]; }
    problems ??= [...configProblems(config), ...surfaceProblems(await probe(args[0]).catch((e) => ({ error: String(e) })))];
  } else { console.error("usage: node scripts/check-doc-deploy.ts worker/dist | --config <file> | --self-test"); process.exit(2); }
  for (const p of problems) console.log("P3 release check FAIL: " + p);
  if (!problems.length && args[0] !== "--self-test") console.log("P3 release check OK: no route, workers.dev or preview URL; staging and production; sampling <= 0.1; RPC surface within the allow-list");
  process.exit(problems.length ? 1 : 0);
}
