// P3b validator case (docs/contracts/p3b.md §5): every output of the run against the file it came from. Node only.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { check, fail, sha, type Case } from "../../gate/lib.ts";
import { validatorPath } from "../../gate2/lib2.ts";
import { dir, outputs } from "./common.ts";

export const validatorCase: Case = {
  id: "V", section: "validation", title: "no new Open XML SDK errors on any output (by error ID and part) versus its source",
  run: async () => {
    const validator = validatorPath();
    check(existsSync(validator), "validator missing: run scripts/fetch-validator.sh");
    check(outputs.size > 0, "no outputs to validate (run the clause cases first)");
    const tmp = new URL("out/files/", dir);
    rmSync(tmp, { recursive: true, force: true });
    mkdirSync(tmp, { recursive: true });
    const path = (n: string) => new URL(n + ".docx", tmp).pathname;
    const sourceOf = new Map<string, string>();
    const names = new Set<string>();
    for (const [name, o] of outputs) {
      const s = "source-" + sha(o.source).slice(0, 16);
      sourceOf.set(name, s);
      if (!names.has(s)) writeFileSync(path(s), o.source);
      names.add(s);
      writeFileSync(path(name), o.bytes);
      names.add(name);
    }
    const by = new Map<string, Record<string, number>>();
    const all = [...names];
    for (let i = 0; i < all.length; i += 60) {
      const r = spawnSync(validator.pathname, ["--format", "Microsoft365", "--json", ...all.slice(i, i + 60).map(path)], { encoding: "utf8", maxBuffer: 512 << 20 });
      check(r.stdout, "validator produced no output: " + (r.stderr ?? "").slice(0, 300));
      for (const f of JSON.parse(r.stdout).files) {
        check(f.opened, "validator could not open " + f.file);
        const e: Record<string, number> = {};
        for (const x of f.errors ?? []) { const k = x.id + " @ " + (x.partUri ?? x.part ?? "?"); e[k] = (e[k] ?? 0) + 1; }
        by.set(f.file, e);
      }
    }
    const problems: string[] = [];
    for (const [name, s] of sourceOf) {
      const got = by.get(path(name)) ?? fail("no validator result for " + name), base = by.get(path(s)) ?? fail("no validator result for " + s);
      for (const [k, n] of Object.entries(got)) if (n > (base[k] ?? 0)) problems.push(name + ": " + k + " ×" + n + " (source ×" + (base[k] ?? 0) + ")");
    }
    if (problems.length) fail(problems.length + " new validator errors:\n  " + problems.slice(0, 30).join("\n  "));
    console.log("      validated " + outputs.size + " outputs against " + new Set(sourceOf.values()).size + " source files");
  },
};
