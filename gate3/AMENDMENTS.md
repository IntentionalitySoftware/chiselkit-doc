# P3 gate amendments

Changes to `gate3/` after the lock, each with its reason and the new lock label. The
fixtures (`gate3/corpus/*.docx`, `manifest.json`) never change.

## p3-lock-1 · the lock (before any Worker code)

Locked in the commit that adds `docs/contracts/p3.md`, the fixtures, the harness and every
step, before `worker/` exists.

**Pre-lock evidence** (the dry run, `P3_DIST=gate3/stub/ node gate3/run.ts --unlocked
--skip=build`): `controls` passes, so the harness, schema validator, envelope checker,
release-check self-test, workerd staging, Service Binding RPC, bytes, batches, dropped and
detached calls, the default fetch, the probe, HOST, SIGKILL at a fault marker and restarts
with persistent SQLite storage work, and the detectors bite on the stub's rejecting, untyped
and leaking modes. Every candidate step fails against the stub, which has four toy methods
(`head`, `apply`, `open`, `view`) and none of the contract: no context checks, tenancy,
receipts, snapshots, faults, destroy or fork. The output is in the Captain's artifacts,
handoffs/CHIS-186/dry-run-stub.txt.

**Expected candidate failures at lock (p3 §17):** every candidate step, because `worker/`
does not exist (`build` fails: no `build:worker` script; the steps after it are NOT RUN).

## p3-A1 · harness defects found by the first Worker runs, and the memory bound (p3-lock-2)

Each change below is to the gate's inputs or its measurement, never to an expected outcome
of the contract except the memory row, which is stated separately. All were found by running
the steps against `worker/dist` for the first time.

**Defects in the steps (the contract was right, the step was wrong):**

1. *Format marks.* Writes in `tenancy`, `exactly_once`, `durability`, `recycling`,
   `destroy` and `fork` sent `add: ["bold"]` / `["italic"]`. The core's `format`
   edit (P1 contract) takes marks as objects: `{ type: "strong" }`, `{ type: "em" }`,
   `{ type: "underline" }`. The core does not accept the string form, so those writes failed
   and the steps never reached what they test. Changed to the object form.
2. *fork requestIds.* `fork` wrote to the source with `requestId: 1` and `50`, which the
   source had already used earlier in the step, so the receipt check answered the earlier
   receipt (correctly, p3 §8). Changed to 7001 and 7050, unused on the source.
3. *destroy, migrate role.* `destroy` called every method on a destroyed document with the
   editor role; `migrate` needs manager (p3 §7), so it answered `RoleForbidden` before
   `NotFound`. It now sends manager for `migrate` (as the two tenancy cases fixed pre-lock).
4. *recycling, fault counter.* After a `times: 2` view fault the step compared the faulted
   document with a `view`, which consumed the fault's second firing, so the comparison
   failed by construction. The comparison read is now `proposals`.
5. *methods, BOM.* The BOM check compared the BOM upload's digest with the head of a
   different document (another id), which never matches. It now compares with a twin opened
   from the same text under the same id (`Twin.open({kind:"markdown",text:md},"person",bomId)`).
6. *durability, damaged snapshot.* With only one snapshot retained, ignoring the damaged one
   correctly falls back to journal replay; the step accepted only an older snapshot. It now
   accepts an older snapshot or `replay` (both are p3 §6.1's "ignored").
7. *envelope, nesting depth.* The 2000-level nested input overflowed the call stack in
   `caller.mjs` (`RangeError: Maximum call stack size exceeded`) before reaching the Worker:
   all 46 envelope failures. Depth is now 100, still past every schema's depth.
8. *measure, view-too-large input.* 2400 paragraphs of 6000 quote characters made workerd
   OOM (Mark-Compact at 1416 MB) while building the over-limit view to refuse it, an input no
   real caller sends (realism rule). The paragraphs are now `"Line i " + 6000 quotes`, still
   over `maxResultBytes`, and the smaller read finds `"Line 7 "`.

**The memory bound (a correction toward the brief, not a relaxation).** The brief asks for
peak *isolate* memory ≤ 96 MiB, under Cloudflare's 128 MB per-isolate limit; p3-lock-1
mis-stated that as the *whole workerd process* RSS above idle, which also counts memory no
Worker isolate holds. The Captain ruled the correction (CHIS-186, 2026-12-18). Measured: L2 594 MiB, maxImportBytes 2303 MiB.
Attribution with workerd's per-isolate limit (`Worker.limits.memoryMb`): the L2 workload
with both exports completes with the Worker's isolate limited to 64 MiB; the 16 MiB
maxImportBytes document completes at 96 MiB and is terminated at 64 MiB
(`Terminating Worker isolate due to memory pressure … = doc; used = 69107263; limit =
67108864`). So the process figure is dominated by memory outside the Worker's isolate (the
caller Worker, which receives every export, and native buffers), which is not what
Cloudflare's 128 MB per-isolate limit measures. The bound is now: the Worker runs under
`memoryMb = 96` and workerd never terminates it (p3 §12 amended). The process peak is still
recorded as `processPeakAboveIdleMiB` and reported. The harness gains `docMemoryMb` in
`stage()` (default 128), the caller gets the 3584 MiB maximum so it never limits the Worker,
and `controls` gains a check that the limit bites: the stub's new `describe` mode holds
40 MiB inside a 64 MiB isolate and fails holding 200 MiB.

What the isolate limit covers (checked on workerd 1.20261216.1): ArrayBuffer backing stores
held live count in full: Uint8Arrays retained across calls in a 64 MiB isolate run at 60 MiB
and are terminated at 64 MiB (`used = 67568936`). Memory held only *inside* one call is
checked when V8 collects, not at each allocation: 96 MiB allocated and released within a
single call passed a 64 MiB limit, 200 MiB did not. So the bound is on retained memory and
catches large transients, but a short transient inside one call can exceed 96 MiB unseen.

Relocked as p3-lock-2.

## p3-lock-3 · P3b: review mode (docs/contracts/p3b.md §1, §2, §6)

Contract change approved by David on 24 Dec 2026.

* **contract:** `CORE_CODES` gains `ReviewRequired`. The method list is unchanged at 23.
* **tenancy:** a PIN grant may only propose in review, so its direct edit of L1 is refused. The step now
  checks that its proposal is recorded as a person's, and that its direct edit on a document
  opened in `"edit"` commits and is recorded as a person's.
* **fork:** the second write on the target is a person's. As an agent's it was refused by the Worker and
  the core alike, so the step passed without writing anything.
* **logs:** the edits that run into the injected core fault come from a person with the same marker
  ID and label. An agent's would be refused before reaching the fault.
