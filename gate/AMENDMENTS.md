# Gate amendments after the lock

Any change to a locked gate file after the lock commit is listed here with its reason,
the cases it affects and the new LOCK.json label. Expected outcomes are never changed to
fit a candidate result.

## A1 · session.ts: "undo revert" named a transaction that does not exist (lock label `amend-1`)

* **Cases:** D01 (also feeds P04, P05, D03, which compare runs of the same session).
* **Defect:** the session commits propose (1), typo (2), insert (3), format (4), propose (5),
  reject (6), accept (7), a refused dependent undo, split (8) and revert (9), then called
  `undo({ tx: 10 })`. Tx 10 never exists, so any contract-conforming core answers
  `TxOutOfRange`, contradicting D01's own expectation that the dependent undo is the only
  refusal. Counting error in the hand-written session, not a candidate result.
* **Change:** `tx: 10` → `tx: 9` (the revert the label names). No expected outcome changed.

## A2 · writes.ts `seededSession`: review and undo coverage depended on the RNG path (lock label `amend-2`)

* **Cases:** W08 ("session covers accept" / "covers undo"); W09 uses the same generator.
* **Defect:** W08 asserts that the 150-write session covers every ChangeSet kind, but the
  generator only made that likely: each review decision was `R.int(2) ? accept : reject`
  on any open proposal (seed 42: 4 decisions, all drawn as reject), and each undo named a
  uniformly random past transaction, which after a few reverts is almost always correctly
  refused as `dependent` (first amendment attempt: 0 of 15 undos applied). Coverage of a
  documented transition must not rest on luck.
* **Change (realistic workflow):** decisions alternate accept and reject, and an accept
  picks among live (non-stale) open proposals when there are any; undos alternate between
  the latest transaction (what people and agents usually undo) and a random earlier one
  (which still exercises `dependent` refusals). Seeds, assertions and expected values are
  unchanged. An intermediate version of this amendment (alternation only, label
  `amend-1`) still left undo coverage to chance and is superseded.
