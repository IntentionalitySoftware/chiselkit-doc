# chiselkit-doc engine releases

One section per core `RELEASE` id, newest first (docs/contracts/p3.md §6.5). Every journal row,
snapshot and identity records the release that wrote it.

Rules for every release:

* **Forward-only journal.** A release replays every journal row written by itself and by
  every earlier release, to the digests those rows recorded. A row of a release this engine
  does not know (a later one) answers `EngineMismatch` (`reason: "release"`) and `migrate`
  answers `MigrationFailed`: roll forward to an engine that knows the row instead.
* **Values changed.** When a release changes what the core computes for an existing journal
  (`Values: changed`), the older digests no longer reproduce; a document answers
  `EngineMismatch` (`reason: "digest"`) until a manager or system caller runs `migrate`,
  which replays with this engine, records a migrations row and rewrites the identity and
  snapshots.
* **Rollback.** Rolling the Worker back to an earlier release is safe only while no document
  holds a row written by the later release; after that, roll forward. Snapshots of another
  release are ignored, never trusted.

## chiselkit-doc/p3b

Values: unchanged

Review mode and whole-clause proposals (docs/contracts/p3b.md). Every `chiselkit-doc/p1` row replays
to the digest it recorded. Those documents, and forks of them, record no mode and stay in `"edit"`;
Word files opened by this release default to `"review"`, where agents, PIN guests and visitors can
only propose. The id changes so that an older engine answers `EngineMismatch` (`"release"`) instead of
replaying a review document without its mode. `changesSince` across the upgrade answers
`ChangesUnavailable` (`"release"`): reload.

## chiselkit-doc/p1

Values: unchanged

The P1/P2/P2b core with P3's host hooks (H1–H6) and D-12. The hooks are opt-in arguments;
every value and digest of P1/P2/P2b is unchanged.
