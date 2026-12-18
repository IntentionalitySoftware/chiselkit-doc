import type { Failures } from "../lib3.ts";
import { build, deploy, contract } from "./build.ts";
import { tenancy } from "./tenancy.ts";
import { methods } from "./methods.ts";
import { exactlyOnce } from "./exactly_once.ts";
import { durability } from "./durability.ts";
import { recycling } from "./recycling.ts";
import { destroy } from "./destroy.ts";
import { fork } from "./fork.ts";
import { logs } from "./logs.ts";
import { measure } from "./measure.ts";
import { envelope } from "./envelope.ts";

export type Step = { name: string; title: string; run: (env: Record<string, any>) => Promise<Failures | string[]> };
export const STEPS: Step[] = [
  { name: "build", title: "npm run build:worker writes the dist files of §1; doc.mjs imports only cloudflare:workers", run: build },
  { name: "deploy", title: "release check and RPC allow-list; exports; default fetch 404; RELEASES.md", run: deploy },
  { name: "contract", title: "contract.json = contract.ts, stamped with HEAD; tsc --strict; sets, schemas, codes, limits", run: contract },
  { name: "tenancy", title: "contexts, freshness, tenant pins, roles, unknown documents, nothing stored on refusal", run: tenancy },
  { name: "methods", title: "every method equals the core in Node: acceptance session, 300-write workload, Markdown, blank", run: methods },
  { name: "exactly_once", title: "receipts, duplicates, RequestMismatch, dropped/detached calls, kills, create/open retries, big receipts", run: exactlyOnce },
  { name: "durability", title: "cold opens, snapshot cadence and budgets, damaged snapshots, history after restarts, EngineMismatch, migrate", run: durability },
  { name: "recycling", title: "core faults, overloads and aborts answer EngineUnavailable; other documents untouched", run: recycling },
  { name: "destroy", title: "tombstone and erase; Deleted everywhere; idempotent; kills; nothing left on disk", run: destroy },
  { name: "fork", title: "forks at head and past tx, untouched bytes, no history, exactly once, crossing forks, refusals", run: fork },
  { name: "logs", title: "no user content in the workerd output on any path, with and without HOST", run: logs },
  { name: "measure", title: "§12 targets on L1 and L2 and the size limits; writes gate3/out/measure.json", run: measure },
  { name: "envelope", title: "malformed calls on every method; every outcome of the run validates against the contract", run: envelope },
];
