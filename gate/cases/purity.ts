import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { expected, check, eq, canon, corpus, type Case } from "../lib.ts";
import { runSession } from "../session.ts";
import { runCli } from "./determinism.ts";

const root = new URL("../../", import.meta.url);
const read = (p: string) => readFileSync(new URL(p, root), "utf8");
function tsFiles(rel: string): string[] {
  const dir = new URL(rel, root);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((n) => (statSync(new URL(n, dir)).isDirectory() ? tsFiles(rel + n + "/") : n.endsWith(".ts") ? [rel + n] : []));
}
const files = () => ({ "T1.docx": corpus("T1.docx"), "C2.docx": corpus("C2.docx"), "M2.md": corpus("M2.md") });

function withAmbient<T>(seed: number, epoch: number, f: () => Promise<T>): Promise<T> {
  const RealDate = globalThis.Date, realRandom = Math.random;
  const cr: any = (globalThis as any).crypto;
  const realGRV = cr?.getRandomValues;
  let s = seed;
  const rnd = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
  class FakeDate extends RealDate {
    constructor(...a: any[]) { if (a.length === 0) super(epoch); else super(...(a as [any])); }
    static now() { return epoch; }
  }
  (globalThis as any).Date = FakeDate;
  Math.random = rnd;
  if (cr) Object.defineProperty(cr, "getRandomValues", { value: (b: any) => { for (let i = 0; i < b.length; i++) b[i] = Math.floor(rnd() * 256); return b; }, configurable: true, writable: true });
  return f().finally(() => {
    (globalThis as any).Date = RealDate;
    Math.random = realRandom;
    if (cr) { delete cr.getRandomValues; if (cr.getRandomValues !== realGRV) Object.defineProperty(cr, "getRandomValues", { value: realGRV, configurable: true, writable: true }); }
  });
}

export const cases: Case[] = [
  {
    id: "P01", section: "§1 purity", title: "src/ has no ambient clock, randomness, locale, DOM, storage, network, timers or process access, and imports only the pinned packages",
    run: async () => {
      const fs = tsFiles("src/");
      check(fs.length > 0, "src/ has TypeScript files");
      const bad: string[] = [];
      for (const f of fs) {
        const code = read(f).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'])\/\/.*$/gm, "$1");
        for (const tok of expected.purity.banned) {
          const re = new RegExp((/^[A-Za-z]/.test(tok) ? "(?<![\\w$.])" : "") + tok.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
          if (re.test(code)) bad.push(f + ": " + tok);
        }
        for (const m of code.matchAll(/(?:from|import)\s*["']([^"']+)["']/g)) {
          const spec = m[1];
          if (!spec.startsWith(".") && !expected.deps.allowedImports.includes(spec)) bad.push(f + ": imports " + spec);
        }
      }
      eq(bad, [], "ambient or unpinned use");
    },
  },
  {
    id: "P02", section: "§1 purity", title: "dependencies are exact pins, unpatched, with Phase 0's integrity for docxkeun and ProseMirror",
    run: async () => {
      const pkg = JSON.parse(read("package.json"));
      eq(pkg.dependencies, expected.deps.dependencies, "runtime dependencies");
      check(!existsSync(new URL("patches/", root)) && !JSON.stringify(pkg).includes("patchedDependencies") && !JSON.stringify(pkg).includes("patch-package"), "no patches");
      const lock = JSON.parse(read("package-lock.json")).packages;
      for (const [name, integrity] of Object.entries(expected.deps.phase0Integrity)) eq(lock["node_modules/" + name]?.integrity, integrity, name + " integrity");
      for (const [name, version] of Object.entries(expected.deps.dependencies)) eq(JSON.parse(read("node_modules/" + name + "/package.json")).version, version, name + " installed");
    },
  },
  {
    id: "P03", section: "§1 purity", title: "runtime dependency licenses are MIT or Apache-2.0, or a registered deviation",
    run: async () => {
      const seen = new Map<string, string>();
      const visit = (name: string) => {
        if (seen.has(name)) return;
        const p = JSON.parse(read("node_modules/" + name + "/package.json"));
        seen.set(name, p.license);
        for (const dep of Object.keys(p.dependencies ?? {})) visit(dep);
      };
      for (const dep of Object.keys(expected.deps.dependencies)) visit(dep);
      const reg = read("docs/deviations.md");
      const bad: string[] = [];
      for (const [name, lic] of seen) {
        if (expected.deps.allowedLicenses.includes(lic)) continue;
        const ex = expected.deps.licenseExceptions[name];
        if (!ex || ex.license !== lic || !reg.includes(ex.register)) bad.push(name + " " + lic);
      }
      eq(bad, [], "licenses");
    },
  },
  {
    id: "P04", section: "§1 purity", title: "outputs do not depend on the ambient clock or randomness (frozen 1999 vs 2033, different random streams)",
    run: async (api) => {
      const plain = canon(await runSession(api, files()));
      const a = canon(await withAmbient(7, 915148800000, () => runSession(api, files())));
      const b = canon(await withAmbient(99991, 1999987200000, () => runSession(api, files())));
      check(a === plain && b === plain, "ambient clock or randomness changed the session output");
    },
  },
  {
    id: "P05", section: "§1 purity", title: "outputs do not depend on time zone or locale (separate processes)",
    run: async () => {
      const runs = [
        { TZ: "UTC", LANG: "en_US.UTF-8", LC_ALL: "en_US.UTF-8" },
        { TZ: "Pacific/Chatham", LANG: "de_DE.UTF-8", LC_ALL: "de_DE.UTF-8" },
        { TZ: "America/Chicago", LANG: "tr_TR.UTF-8", LC_ALL: "tr_TR.UTF-8" },
      ].map((env) => runCli(process.execPath, env));
      check(runs[0].length > 1000 && runs.every((r) => r === runs[0]), "time zone or locale changed the session output");
    },
  },
];
