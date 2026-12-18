// npm run build:worker (docs/contracts/p3.md §1, §10): writes the self-contained worker/dist/.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL("./", import.meta.url));
const root = fileURLToPath(new URL("../", import.meta.url));
const dist = here + "dist/";
const { METHODS, ERRORS, LIMITS, DEFS, CONTEXT } = await import(here + "src/contract.ts");
const { RELEASE } = await import(root + "src/limits.ts");
const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });

// ---- contract.json
const contract = {
  version: 1, commit, engine: RELEASE, $defs: DEFS, context: CONTEXT,
  methods: Object.fromEntries(Object.entries(METHODS).map(([m, x]) => [m, { write: x.write, keyed: x.keyed, input: x.input, output: x.output, errors: x.errors }])),
  errors: ERRORS, limits: LIMITS,
};
writeFileSync(dist + "contract.json", JSON.stringify(contract, null, 1) + "\n");

// ---- contract.ts: erasable TypeScript types and constants generated from the schemas
const cap = (s) => s[0].toUpperCase() + s.slice(1);
function ts(s, indent = "") {
  if (s.$ref) return s.$ref.slice("#/$defs/".length);
  if (s.anyOf) return s.anyOf.map((x) => ts(x, indent)).join(" | ");
  if ("const" in s) return JSON.stringify(s.const);
  if (s.enum) return s.enum.map((x) => JSON.stringify(x)).join(" | ");
  const types = Array.isArray(s.type) ? s.type : [s.type];
  return types.map((t) => {
    switch (t) {
      case "string": return "string";
      case "integer": case "number": return "number";
      case "boolean": return "boolean";
      case "null": return "null";
      case "bytes": return "Uint8Array";
      case "array": return "Array<" + ts(s.items, indent) + ">";
      case "object": {
        const props = Object.entries(s.properties ?? {});
        const req = new Set(s.required ?? []);
        const lines = props.map(([k, v]) => indent + "  " + JSON.stringify(k) + (req.has(k) ? "" : "?") + ": " + ts(v, indent + "  ") + ";");
        if (s.additionalProperties && typeof s.additionalProperties === "object") lines.push(indent + "  [key: string]: " + ts(s.additionalProperties, indent + "  ") + ";");
        return lines.length ? "{\n" + lines.join("\n") + "\n" + indent + "}" : "Record<string, never>";
      }
      default: throw new Error("schema type " + t);
    }
  }).join(" | ");
}
const out = ["// Generated from chiselkit-doc at commit " + commit + ". Do not edit.",
  "// The ChiselKit Doc service contract (docs/contracts/p3.md §10): reach `Docs` over a Service Binding.", ""];
for (const [name, s] of Object.entries(DEFS)) out.push("export type " + name + " = " + ts(s) + ";", "");
out.push("export type ErrorCode = " + Object.keys(ERRORS).map((c) => JSON.stringify(c)).join(" | ") + ";", "");
out.push("export type Outcome<T> = { ok: true; value: T } | { ok: false; code: ErrorCode; message: string; details?: Record<string, unknown> };", "");
for (const [m, x] of Object.entries(METHODS)) {
  out.push("export type " + cap(m) + "Input = " + ts(x.input) + ";");
  out.push("export type " + cap(m) + "Value = " + ts(x.output) + ";", "");
}
out.push("export interface DocsContract {");
for (const m of Object.keys(METHODS)) out.push("  " + m + "(ctx: CallerContext, input: " + cap(m) + "Input): Promise<Outcome<" + cap(m) + "Value>>;");
out.push("}", "");
out.push("export const CONTRACT_COMMIT = " + JSON.stringify(commit) + ";");
out.push("export const ENGINE = " + JSON.stringify(RELEASE) + ";");
out.push("export const METHODS = " + JSON.stringify(Object.keys(METHODS)) + " as const;");
out.push("export const WRITE_METHODS = " + JSON.stringify(Object.keys(METHODS).filter((m) => METHODS[m].write)) + " as const;");
out.push("export const KEYED_METHODS = " + JSON.stringify(Object.keys(METHODS).filter((m) => METHODS[m].keyed)) + " as const;");
out.push("export const ERROR_CODES = " + JSON.stringify(Object.keys(ERRORS)) + " as const;");
out.push("export const RETRYABLE = " + JSON.stringify(Object.keys(ERRORS).filter((c) => ERRORS[c].retryable)) + " as const;");
out.push("export const LIMITS = " + JSON.stringify(LIMITS, null, 1).replace(/\n/g, "\n") + " as const;", "");
writeFileSync(dist + "contract.ts", out.join("\n"));

// ---- wrangler.json: exactly what would deploy
writeFileSync(dist + "wrangler.json", readFileSync(here + "wrangler.template.json", "utf8"));

// ---- typecheck the Worker against the generated contract, then bundle
const tsc = spawnSync(root + "node_modules/.bin/tsc", ["-p", here + "tsconfig.json"], { encoding: "utf8" });
if (tsc.status !== 0) { process.stderr.write(tsc.stdout + tsc.stderr); process.exit(1); }
const esb = spawnSync(root + "node_modules/.bin/esbuild", [here + "src/index.ts", "--bundle", "--format=esm", "--platform=browser", "--target=es2022",
  "--external:cloudflare:workers", "--outfile=" + dist + "doc.mjs", "--log-level=warning", "--legal-comments=none", "--minify-whitespace"], { encoding: "utf8" });
if (esb.status !== 0) { process.stderr.write(esb.stdout + esb.stderr); process.exit(1); }
console.log("built worker/dist (commit " + commit.slice(0, 12) + ", " + readFileSync(dist + "doc.mjs").length + " bytes)");
