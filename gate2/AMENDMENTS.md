# P2 gate amendments

Changes to `gate2/` after the lock, each with its reason and the new lock label.
Re-locked as `p2-lock-2` for amendment A1. No expected outcome has changed.

## 2b-1 · R3 superseded by contract amendment §8 (18 Dec 2026)

R3 asserts that editing K4's paragraph with a deleted paragraph mark is
`UnsupportedRange`. David approved Phase 2b, which makes such paragraphs editable
(`docs/contracts/p2.md` §8), so R3's expectation is reversed by contract, not by a
candidate result. R3 is not edited and the lock is not re-labelled: `scripts/gate.sh` runs
gate2 with `--skip=R3`. Its replacements are gate2b T-K4 (the edit now succeeds, with the
mark revision kept byte for byte) and J6/J7 (paragraphs with a tracked move or format change
stay `UnsupportedRange`).

## A1 · platform-aware validator path (re-lock `p2-lock-2`, 18 Dec 2026)

Found by the Captain on splunk (Linux x64): case V hardcoded the osx-arm64 build and
reported "validator missing". `gate2/lib2.ts` gains `validatorPath()`
(`gate2/tools/ooxml-validate-<os>-<arch>/ooxml-validate`, as installed by
`scripts/fetch-validator.sh`, which now pins the SHA-256 of the osx-arm64, osx-x64,
linux-x64 and linux-arm64 assets of ooxml-validate v0.1.0 from the release's `.sha256`
files). `gate2/cases/refusals.ts` uses it. Same validator release; no case logic, fixture or
expected outcome changed.
