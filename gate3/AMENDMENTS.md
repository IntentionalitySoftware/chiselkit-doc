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
