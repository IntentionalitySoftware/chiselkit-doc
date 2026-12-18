// workerd smoke (check and report only): bundles src/ with the gate session, runs it in workerd
// and compares the summary with Node's. Never fails the gate; prints what happened.
//   node scripts/workerd-smoke.ts
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runSession, canon } from "../gate/session.ts";
import * as api from "../src/index.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const out = root + "gate/out/workerd/";
mkdirSync(out, { recursive: true });
const corpus = (n: string) => new Uint8Array(readFileSync(root + "gate/corpus/" + n));
const names = ["T1.docx", "C2.docx", "M2.md"];
const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");

writeFileSync(out + "entry.ts", `
import { runSession, canon } from "../../session.ts";
import * as api from "../../../src/index.ts";
const raw: Record<string, string> = ${JSON.stringify(Object.fromEntries(names.map((n) => [n, b64(corpus(n))])))};
const dec = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
export default {
  async fetch() {
    const files: Record<string, Uint8Array> = {};
    for (const [k, v] of Object.entries(raw)) files[k] = dec(v);
    try {
      return new Response(canon(await runSession(api, files)));
    } catch (e: any) {
      return new Response("ERROR " + (e?.stack ?? e), { status: 500 });
    }
  },
};
`);

const t0 = Date.now();
const build = spawnSync(root + "node_modules/.bin/esbuild", [out + "entry.ts", "--bundle", "--format=esm", "--platform=browser", "--target=es2022", "--outfile=" + out + "worker.js", "--log-level=warning"], { encoding: "utf8" });
if (build.status !== 0) { console.log("workerd smoke: bundle failed\n" + build.stderr); process.exit(0); }
const size = readFileSync(out + "worker.js").length;
const port = 18787;
writeFileSync(out + "config.capnp", `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [ (name = "main", worker = .smoke) ],
  sockets = [ (name = "http", address = "127.0.0.1:${port}", http = (), service = "main") ],
);
const smoke :Workerd.Worker = (
  modules = [ (name = "worker.js", esModule = embed "worker.js") ],
  compatibilityDate = "2026-12-01",
);
`);

const node = canon(await runSession(api, Object.fromEntries(names.map((n) => [n, corpus(n)]))));
const proc = spawn(root + "node_modules/.bin/workerd", ["serve", out + "config.capnp", "--verbose"], { stdio: ["ignore", "pipe", "pipe"] });
let log = "";
proc.stdout.on("data", (d) => (log += d));
proc.stderr.on("data", (d) => (log += d));
let body = "", status = 0;
for (let i = 0; i < 60 && !body; i++) {
  await new Promise((r) => setTimeout(r, 500));
  try {
    const r = await fetch("http://127.0.0.1:" + port + "/");
    status = r.status;
    body = await r.text();
  } catch {}
}
proc.kill();
const ms = Date.now() - t0;
if (!body) console.log("workerd smoke: no response (" + ms + " ms)\n" + log.slice(-2000));
else if (status !== 200) console.log("workerd smoke: worker error (" + ms + " ms)\n" + body.slice(0, 2000));
else console.log("workerd smoke: bundle " + size + " bytes · summary " + (body === node ? "IDENTICAL to Node" : "DIFFERS from Node") + " (" + ms + " ms)");
if (body && status === 200 && body !== node) writeFileSync(out + "summary.json", body);
