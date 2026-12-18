# P2b gate amendments

Changes to `gate2b/` after the lock, each with its reason and the new lock label.
No fixture or expected outcome (`fixtures.json`, `expected.json`) has changed.

## 2b-A1 · two harness defects found against the first candidate (re-lock `p2b-lock-2`)

* **formatKept compared revision state.** The gate2b copy of formatKept also required
  unchanged-prefix characters to keep their insert/delete state. A new proposal turns the
  replaced text into a `w:del`, so a proposal at the start of a paragraph (S-K4: "The fee is
  a fixed", S-U02: "Make up to the volume…") failed although nothing else changed. Now
  run properties only, as in gate2; the XML of every other revision is still checked byte
  for byte by revisionsKept.
* **Core decision after the resolver joins paragraphs.** T assumed Doc's proposal is
  always decidable in the core after the mark revision is resolved elsewhere. In U14,
  rejecting the inserted mark joins paragraph 0 with paragraph 1, which holds a revision
  around a comment reference object, so the joined paragraph is (correctly, §8.5) locked
  and its revisions are not offered as proposals. When the joined paragraph shows a lock
  feature (independent `lockFeatures`), T now requires the core to report it locked and
  checks the decision through docxkeun instead (same expected views).

## 2b-A2 · platform-aware validator path (re-lock `p2b-lock-3`)

V2 hardcoded the osx-arm64 validator build. It now uses `validatorPath()` from
`gate2/lib2.ts` (gate2 amendment A1). No case logic, fixture or expected outcome changed.
