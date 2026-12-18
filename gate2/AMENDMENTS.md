# P2 gate amendments

Changes to `gate2/` after the lock, each with its reason and the new lock label.
The gate2 files are unchanged since `p2-lock-1`.

## 2b-1 · R3 superseded by contract amendment §8 (18 Dec 2026)

R3 asserts that editing K4's paragraph with a deleted paragraph mark is
`UnsupportedRange`. David approved Phase 2b, which makes such paragraphs editable
(`docs/contracts/p2.md` §8), so R3's expectation is reversed by contract, not by a
candidate result. R3 is not edited and the lock is not re-labelled: `scripts/gate.sh` runs
gate2 with `--skip=R3`. Its replacements are gate2b T-K4 (the edit now succeeds, with the
mark revision kept byte for byte) and J6/J7 (paragraphs with a tracked move or format change
stay `UnsupportedRange`).
