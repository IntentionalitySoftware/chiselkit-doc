# P3b gate amendments

Changes to `gate3b/` after the lock, each with its reason and the new lock label. The fixtures
and expected outcomes (`fixtures.json`, `expected.json`) come from the frozen corpus and the gate's
own reader, never from the candidate.

## p3b-lock-1 · the lock (before any change to `src/` or `worker/`)

Locked in the commit that adds `docs/contracts/p3b.md` and this gate. Dry run against the
unchanged core (c6aef40): 2 of 83 cases pass. M4 (a person's direct edits, which P3b does not
change) and V (the validator, on M4's output alone) pass; every other case fails.
