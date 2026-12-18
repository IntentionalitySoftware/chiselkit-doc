// build, deploy and contract (p3 §1, §10, §11).
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { DIST, ROOT, OUT, Failures, METHODS, WRITES, KEYED, RETRYABLE, LIMITS, CORE_LIMIT_KEYS, HOST_CODES, CORE_CODES, withWorkerd, ctx, docId, reference } from "../lib3.ts";
import { configProblems, surfaceProblems } from "../../scripts/check-doc-deploy.ts";
import { validate, openObjects } from "../schema.ts";

export const DIST_FILES = ["doc.mjs", "wrangler.json", "contract.ts", "contract.json"];

export async function build(): Promise<Failures> {
  const f = new Failures();
  const r = spawnSync("npm", ["run", "build:worker"], { cwd: ROOT, encoding: "utf8", timeout: 300_000 });
  if (!f.check(r.status === 0, "npm run build:worker exits 0", (r.stdout + r.stderr).slice(-1500))) return f;
  for (const file of DIST_FILES) f.check(existsSync(DIST + file), "dist/" + file + " written");
  if (!existsSync(DIST + "doc.mjs")) return f;
  const src = readFileSync(DIST + "doc.mjs", "utf8");
  const specifiers = new Set<string>();
  for (const m of src.matchAll(/(?:^|[;\n}])\s*import\s*(?:[\w*{}\s,$]+from\s*)?["']([^"']+)["']/g)) specifiers.add(m[1]);
  for (const m of src.matchAll(/\bimport\s*\(\s*["']([^"']+)["']\s*\)/g)) specifiers.add(m[1]);
  for (const m of src.matchAll(/(?:^|[;\n}])\s*export\s*[\w*{}\s,$]*from\s*["']([^"']+)["']/g)) specifiers.add(m[1]);
  f.eq([...specifiers].sort(), ["cloudflare:workers"], "doc.mjs imports only cloudflare:workers");
  f.check(!/\brequire\s*\(\s*["'][^"']+["']\s*\)/.test(src), "doc.mjs has no require() of a module");
  return f;
}

export async function deploy(): Promise<Failures> {
  const f = new Failures();
  const r = spawnSync(process.execPath, ["scripts/check-doc-deploy.ts", "worker/dist"], { cwd: ROOT, encoding: "utf8", timeout: 300_000 });
  f.check(r.status === 0, "node scripts/check-doc-deploy.ts worker/dist passes", (r.stdout + r.stderr).slice(-1500));
  let w: any = {};
  try { w = JSON.parse(readFileSync(DIST + "wrangler.json", "utf8")); } catch (e) { f.push("dist/wrangler.json is not JSON"); }
  f.eq(configProblems(w), [], "the release rules on dist/wrangler.json");
  await withWorkerd("deploy", {}, async (b) => {
    const p = await b.probe();
    f.eq(p.exports, ["Docs", "DocumentObject", "default"], "doc.mjs exports exactly default, Docs and DocumentObject");
    f.check(p.docsIsEntrypoint && p.objectIsDurableObject, "Docs is a WorkerEntrypoint and DocumentObject a DurableObject", p);
    f.eq(p.defaultKeys, ["fetch"], "the default export is a handler with only fetch");
    f.eq(surfaceProblems(p), [], "the RPC surface allow-list");
    for (const [method, path] of [["GET", "/"], ["GET", "/docs/" + docId("x")], ["POST", "/"], ["PUT", "/head"], ["DELETE", "/x"], ["PATCH", "/apply"], ["OPTIONS", "/"], ["HEAD", "/"]]) {
      const fe = await b.fetchDefault(method, path);
      f.check(fe.status === 404, "default fetch " + method + " " + path + " answers 404", fe);
    }
    const h = await b.call("head", ctx(docId("deploy")), {});
    f.check(h.resolved && h.code === "DocumentNotFound", "the entrypoint answers over the Service Binding", h.describe());
  });
  const api: any = await reference();
  let rel = "";
  try { rel = readFileSync(ROOT + "worker/RELEASES.md", "utf8"); } catch { f.push("worker/RELEASES.md is missing"); }
  if (rel) {
    const heads = [...rel.matchAll(/^## (.+)$/gm)].map((m) => m[1].trim());
    f.check(heads[0] === api.RELEASE, "RELEASES.md's newest section is the core RELEASE " + api.RELEASE, heads);
    const sections = rel.split(/^## /m).slice(1);
    for (const s of sections) f.check(/^Values: (unchanged|changed)\s*$/m.test(s), "RELEASES.md section " + s.split("\n")[0] + " has a Values line");
    f.check(/forward-only/i.test(rel) && /rollback/i.test(rel), "RELEASES.md states the forward-only journal and rollback rules");
  }
  return f;
}

export async function contract(): Promise<Failures> {
  const f = new Failures();
  const api: any = await reference();
  let cj: any, cts = "";
  try { cj = JSON.parse(readFileSync(DIST + "contract.json", "utf8")); cts = readFileSync(DIST + "contract.ts", "utf8"); } catch { f.push("dist/contract.json and contract.ts readable"); return f; }
  const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" }).stdout.trim();
  f.eq(cts.split("\n")[0], "// Generated from chiselkit-doc at commit " + head + ". Do not edit.", "contract.ts first line names HEAD");
  f.eq(cj.commit, head, "contract.json is stamped with HEAD");
  f.eq(cj.version, 1, "contract.json version");
  f.eq(cj.engine, api.RELEASE, "engine is the core RELEASE");
  f.eq(Object.keys(cj).sort(), ["$defs", "commit", "context", "engine", "errors", "limits", "methods", "version"].sort(), "contract.json keys");
  f.check(!/^\s*import\b|\brequire\(|^\s*(export\s+)?(const\s+)?enum\b|^\s*(export\s+)?(declare\s+)?namespace\b/m.test(cts), "contract.ts has no imports, enums or namespaces");
  const dir = OUT + "contract/";
  mkdirSync(dir, { recursive: true });
  copyFileSync(DIST + "contract.ts", dir + "contract.ts");
  writeFileSync(dir + "use.ts", `import type { CallerContext, Outcome, ErrorCode, DocsContract, HeadValue, ApplyInput } from "./contract.ts";
import { METHODS, WRITE_METHODS, KEYED_METHODS, ERROR_CODES, RETRYABLE, LIMITS, ENGINE, CONTRACT_COMMIT } from "./contract.ts";
const c: CallerContext = { version: 1, issuedAt: 0, organization: "o", canvas: "c", document: "doc_0", actor: { kind: "agent", id: "a", label: "A" }, role: "editor" };
const o: Outcome<HeadValue> = { ok: false, code: "Deleted" as ErrorCode, message: "x" };
const i: ApplyInput = { requestId: 1, edits: [] };
declare const d: DocsContract;
const p: Promise<Outcome<HeadValue>> = d.head(c, {});
export const all = [c, o, i, p, METHODS, WRITE_METHODS, KEYED_METHODS, ERROR_CODES, RETRYABLE, LIMITS, ENGINE, CONTRACT_COMMIT];
`);
  writeFileSync(dir + "tsconfig.json", JSON.stringify({ compilerOptions: { target: "es2022", module: "esnext", moduleResolution: "bundler", strict: true, noEmit: true, allowImportingTsExtensions: true, erasableSyntaxOnly: true, verbatimModuleSyntax: true, lib: ["es2022"], types: [] }, files: ["contract.ts", "use.ts"] }));
  const tsc = spawnSync(ROOT + "node_modules/.bin/tsc", ["-p", dir + "tsconfig.json"], { encoding: "utf8", timeout: 120_000 });
  f.check(tsc.status === 0, "contract.ts compiles under tsc --strict on its own", (tsc.stdout + tsc.stderr).slice(0, 1500));
  let mod: any = null;
  try { mod = await import(dir + "contract.ts"); } catch (e) { f.push("contract.ts loads as erasable TypeScript in Node: " + String(e).slice(0, 300)); }
  if (mod) {
    f.eq(mod.CONTRACT_COMMIT, cj.commit, "CONTRACT_COMMIT");
    f.eq(mod.ENGINE, cj.engine, "ENGINE");
    f.eq([...mod.METHODS], Object.keys(cj.methods), "METHODS equals contract.json");
    f.eq([...mod.WRITE_METHODS], Object.keys(cj.methods).filter((m) => cj.methods[m].write), "WRITE_METHODS equals contract.json");
    f.eq([...mod.KEYED_METHODS], Object.keys(cj.methods).filter((m) => cj.methods[m].keyed), "KEYED_METHODS equals contract.json");
    f.eq([...mod.ERROR_CODES], Object.keys(cj.errors), "ERROR_CODES equals contract.json");
    f.eq([...mod.RETRYABLE], Object.keys(cj.errors).filter((c) => cj.errors[c].retryable), "RETRYABLE equals contract.json");
    f.eq(mod.LIMITS, cj.limits, "LIMITS equals contract.json");
  }
  const ms = cj.methods ?? {};
  f.eq(Object.keys(ms).sort(), [...METHODS].sort(), "exactly the 23 methods");
  f.eq(Object.keys(ms).filter((m) => ms[m].write).sort(), [...WRITES].sort(), "write methods");
  f.eq(Object.keys(ms).filter((m) => ms[m].keyed).sort(), [...KEYED].sort(), "keyed methods");
  f.eq(Object.keys(cj.errors ?? {}).filter((c) => cj.errors[c].retryable).sort(), [...RETRYABLE].sort(), "retryable codes");
  const codes = Object.keys(cj.errors ?? {});
  f.eq([...HOST_CODES, ...CORE_CODES].filter((c) => !codes.includes(c)), [], "every Worker and core code is a contract code");
  f.eq(codes.filter((c) => ![...HOST_CODES, ...CORE_CODES].includes(c)), [], "no other codes");
  for (const c of ["EngineError", "ReplayMismatch"]) f.check(!codes.includes(c), c + " never reaches a caller");
  for (const c of codes) f.check(typeof cj.errors[c].description === "string" && cj.errors[c].description.length > 0, "code " + c + " has a description");
  const core = api.LIMITS;
  const want: Record<string, number> = { ...LIMITS };
  for (const k of CORE_LIMIT_KEYS) want[k] = core[k];
  f.eq(cj.limits, want, "LIMITS is p3 §12's table");
  for (const m of Object.keys(ms)) {
    const x = ms[m];
    f.eq(Object.keys(x).sort(), ["errors", "input", "keyed", "output", "write"], m + ": method entry keys");
    f.eq(openObjects(x.output, cj.$defs), [], m + ": output schema closes every object");
    f.eq(openObjects(x.input, cj.$defs), [], m + ": input schema closes every object");
    for (const c of ["InvalidContext", "InvalidRequest", "EngineUnavailable", "RequestTooLarge"]) f.check(x.errors?.includes(c), m + " lists " + c);
    if (m !== "create" && m !== "open" && m !== "destroy") f.check(x.errors?.includes("DocumentNotFound"), m + " lists DocumentNotFound");
    if (x.write) f.check(x.errors?.includes("RoleForbidden"), m + " lists RoleForbidden");
    for (const c of x.errors ?? []) f.check(codes.includes(c), m + ": error " + c + " is a contract code");
  }
  f.eq(openObjects(cj.context, cj.$defs), [], "context schema closes every object");
  const now = Date.now();
  const good = { version: 1, issuedAt: now, organization: "o", canvas: "c", document: "doc_" + "a".repeat(32), actor: { kind: "agent", id: "a", label: "A" }, role: "editor" };
  f.eq(validate(good, cj.context, cj.$defs), [], "context schema accepts a context");
  for (const [label, bad] of [["extra key", { ...good, x: 1 }], ["document", { ...good, document: "doc_A" }], ["role", { ...good, role: "owner" }], ["kind", { ...good, actor: { ...good.actor, kind: "bot" } }], ["version", { ...good, version: 2 }]] as [string, unknown][])
    f.check(validate(bad, cj.context, cj.$defs).length > 0, "context schema refuses " + label);
  f.check(gzipSync(readFileSync(DIST + "doc.mjs"), { level: 9 }).length > 0, "doc.mjs gzips");
  return f;
}
