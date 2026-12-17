# chiselkit-doc (Phase 1: TypeScript domain core)

Host-independent review engine for Word and Markdown documents: ProseMirror model and
transforms, stable block IDs, agent reads with range handles, atomic intent edits,
proposals that export as native Word revisions, provenance, and deterministic replay.

* Contract: [docs/contracts/p1.md](docs/contracts/p1.md)
* Deviation register: [docs/deviations.md](docs/deviations.md)
* Gate: `scripts/gate.sh` (locked expectations in `gate/`, see p1 §13)

Node ≥ 24 runs the TypeScript sources directly; Bun runs them as well.
