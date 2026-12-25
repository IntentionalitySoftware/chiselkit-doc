# P3b: review mode and tracked whole clauses

Source: David's approval of 24 Dec 2026 (via Noggin and the ChiselKit Doc Captain):
"Trustworthy redlining by default: enforce proposal-only agent editing in review mode so
direct edits cannot silently bypass tracked Word redlines" and "Whole-clause insertions and
deletions as native Word tracked changes (not limited to edits within existing paragraphs),
verified against Open XML validation and your document corpus."

P3b extends P1, P2, P2b and P3; everything in `p1.md`, `p2.md` and `p3.md` still holds except
where §8 says otherwise. Out of scope: deciding other tools' tracked paragraphs, tracked
moves and formatting, comments, tables, PDF, CanvasView, deployment.

## 1. Review mode

* A document has one **mode**, `"review"` or `"edit"`, fixed when it is opened and recorded
  in its log entry for tx 0 and in every snapshot. No call changes it.
* `openDoc({ ctx, idSeed, source, mode? })`. **Default:** a Word source opens in `"review"`;
  a blank or Markdown source opens in `"edit"` (it has no Word export to mislead anyone).
  Either may be asked for. An `agent` cannot open a Word source in `"edit"`
  (`ReviewRequired`, reason `"mode"`).
* `describe()` and `capabilities()` report `mode`.
* **In review mode agents propose and people decide.** The core checks the write's
  `ctx.actor.kind` before it looks at anything else in the call:

  | Write | `person` | `agent`, `system` |
  | --- | --- | --- |
  | `propose` | yes | yes |
  | `undo` of a `propose` the same actor made (withdraws it) | yes | yes |
  | `apply` (every edit, alone or in a batch) | yes | `ReviewRequired`, reason `"proposalOnly"` |
  | `accept`, `reject` (own, another actor's or imported proposals) | yes | `ReviewRequired`, reason `"humanDecision"` |
  | `undo` of anything else, `revertTo` | yes | `ReviewRequired`, reason `"humanDecision"` |

  `details` is `{ mode, reason, op, actor }` with `actor` the kind. A refused write changes
  nothing. "Same actor" is the same `id` and `kind`. (An `undo` of a tx that does not exist is
  `TxOutOfRange` for everyone.)
* In `"edit"` mode nothing changes from P1.
* A person's direct edit in review mode stays a direct edit: it exports as plain content.
* **Replay and restore.** Replaying a log enforces the mode it records, so a log holding a
  write the mode forbids is `ReplayMismatch`. A log or snapshot written by `chiselkit-doc/p1`
  has no mode and keeps P1's behaviour (`"edit"`); one written by this release or later
  without a valid mode is refused (`ReplayMismatch`, `InvalidRequest`).

## 2. Trust boundary

The mode is enforced against the actor the core is given. It cannot tell who is calling.

* **Raw core.** Whoever holds a `DocCore` supplies `ctx`, logs and snapshots and can call any
  method, so in-process code is trusted. A host must set `ctx.actor` from its own
  authentication and must not hand an agent the core, `ctx`, a log or a snapshot to fill in.
* **Worker.** The caller sends an input and a `CallerContext`; `mode` is accepted only by
  `open`, unknown input fields are refused, and logs, snapshots and core arguments are not
  reachable. The `CallerContext` itself is asserted by the bound caller (p3 §3), which must
  not let an agent choose `actor`.
* **Unidentified callers.** The Worker records `grant` and `visitor` actors as `person` (p3 §3),
  but in review mode it holds them to the agent rules, and they cannot open a Word source in
  `"edit"`: a PIN or a link does not show that a person is deciding. `details.actor` is
  `"grant"` or `"visitor"`.
* A proposal's Word author is the actor's label, which the host supplies.

## 3. Proposing whole clauses

`propose` takes exactly one of three targets:

* `{ at, text }`: a text change inside one paragraph (p1 §6, unchanged).
* `{ insert: { after | before: blockId, blocks: { text, like? }[] } }`: 1–500 new paragraphs
  between two existing siblings. Each is **formatted like** an existing paragraph or
  heading, `like` (default: the anchor): its type, level, style, list numbering and paragraph
  properties, the font properties of its first character, and bold, italic, underline or
  strike only when all of its text has them. `text` is plain. `InvalidEdit` answers a line
  break (reason `"newline"`: use one entry per paragraph), blank text (`"blank"`) and characters
  Word cannot hold (`"schema"`). A list label is `null` until the file is imported again, and
  a numbered bold clause title counts as a heading by the same rule as on import (p1 §3).
* `{ strike: { blocks: blockId[] } }`: 1–500 existing paragraphs or headings, consecutive siblings
  in document order (`InvalidEdit` reason `"notContiguous"`).

More than 500 is `BatchLimitExceeded`.

`reason`, `baseTx`, `diffLimit`, retry (`duplicate: true`) and the value are as in p1 §6. One
proposal covers the whole clause and is decided once.

**The proposal.** A clause proposal has every p1 §6 field plus `clause`:
`{ op: "insert", side: "after" | "before", blocks: BlockSpec[] }` or
`{ op: "strike", blocks: string[] }`. `block` is the anchor or the first struck block, `from` and
`to` are 0, and `oldText` / `newText` hold the struck / inserted paragraphs joined by `"\n"`. Text
proposals have no `clause` field.

**Lifecycle.**

* A pending insertion is not in accepted content; a pending strike is.
* `accept` inserts the paragraphs (new block IDs) or removes the struck ones, as one
  transaction; `reject` changes no content; `undo`, `revertTo`, `trace`, `proposals`,
  ChangeSets, replay and snapshots work as for text proposals.
* **Overlap.** `ProposalOverlap` for a text proposal in a struck paragraph, a strike over an
  open proposal, two insertions at the same place, or an insertion between two struck paragraphs.
  Striking a clause and inserting its replacement beside it is two proposals and is allowed.
* **Anchors.** An insertion keeps its place when its anchor's text changes, when the
  anchor is split and when it is removed (it re-anchors to the nearest remaining sibling);
  it goes `stale` when its place vanishes (its two sides are joined, its container is
  removed, or the anchor moves). A strike goes `stale` when a struck paragraph's text,
  formatting or position changes, one is removed, or a block lands between them.

## 4. Native Word form

A tracked export writes a pending clause as Word's own tracked paragraphs, not as
emptied or run-only ones. Each inserted paragraph has its text in `w:ins` and `w:ins` on
its **paragraph mark** (`w:pPr/w:rPr`); each struck paragraph has its runs in `w:del` and `w:del`
on its mark. All carry the proposal's author and creation time and fresh IDs.

Removing a paragraph mark joins the paragraph to the one after it, which keeps its own
properties. So accepting a strike or rejecting an insertion leaves the neighbours exactly
as they were, and leaves no empty paragraph, **provided a paragraph follows in the same
container**. At the end of the body or of a table cell, or before a table or preserved block,
nothing follows to join. There Doc does what Word does when you press Enter at the end
of a document: the *previous* paragraph's mark carries the revision and the clause's
last paragraph keeps an ordinary mark. The surviving mark then belongs to the clause, so
this form is used only when the previous paragraph and the clause's last paragraph have the
same paragraph properties.

**Refused, never approximated.** For Word sources `propose` answers `UnsupportedRange` with
`details: { block, reason }`:

| `reason` | When |
| --- | --- |
| `clauseBoundary` | no paragraph follows, and the previous one is missing, preserved, formatted differently, or its mark already carries another open clause; or the insertion is directly in front of a clause struck at the end of its container (insert after it instead) |
| `notParagraph` | the target is a table, preserved block or container; `like` is not an editable paragraph or heading |
| `annotation` | a struck paragraph holds a comment anchor |
| `sectionBreak` | a struck paragraph (or the previous one, in the end-of-container form) ends a section |
| `bookmark` | a bookmark or permission range starts or ends inside the struck paragraphs but not both |
| `paragraphMarkRevision` | a struck paragraph's mark, or the mark before an insertion, carries another reviewer's tracked change |
| `template` | `like` has no source formatting to copy (a paragraph a person inserted directly) |
| a lock reason | the paragraph is locked (p1 §3) |

Struck paragraphs holding a field, note reference, image or other preserved content are
`UnsupportedRange` as for text proposals. Striking every paragraph a container needs is
`InvalidEdit` reason `"lastChild"`. If later edits make a pending clause impossible to write,
tracked export is `ExportUnsupported` reason `clauseBoundary`.

## 5. Export and re-import

* p2 §3.1–3.8 hold: only `word/document.xml` changes, and in it only the clause's paragraphs
  (plus the previous paragraph's mark in the end-of-container form); notes, comments,
  other reviewers' revisions, relationships and package parts are untouched; the SDK
  validator reports nothing the source did not; a clean export holds accepted content only.
* **Second save.** Re-importing a Doc export gives its clause proposals back as imported
  proposals (`source: "import"`, `authenticated: false`) with the same paragraphs in the same
  place, decidable in the core by their own Word IDs; open ones are written back byte for byte. While one is
  open, splitting, joining or removing a paragraph whose mark it holds is `UnsupportedRange` reason
  `paragraphMarkRevision`.
* **Only Doc's own clauses.** A whole-paragraph revision written by another tool keeps p2 §8's
  behaviour. Doc recognizes its own by a checksum of the clause (kind, author, date,
  text) in the paragraphs' revision-save attribute (`w:rsidR` when inserted, `w:rsidDel` when
  struck) plus the exact form of §4. If either was changed by another tool the paragraphs
  fall back to p2 §8; nothing is lost or guessed. The checksum is not a signature.

## 6. Worker

`open` takes `mode?`; a repeated `open` with another mode is `DocumentExists`. A fork has its
source's mode. `propose` takes `insert` or `strike` instead of `at` and `text`. `ReviewRequired` is
in the contract of `open`, `apply`, `accept`, `reject`, `undo` and `revertTo`. A receipt is still
answered first (p3 §5); it commits nothing. No method is added.

## 7. Release

`RELEASE = "chiselkit-doc/p3b"`, `Values: unchanged`: this engine replays `chiselkit-doc/p1` rows to
the same digests. The id changes because an engine that does not know the mode would replay
a review document without enforcing it; with a new id it answers `EngineMismatch` instead.

## 8. What this changes in earlier contracts

* p1 §2, §5, §6: `mode`, the review table and `ReviewRequired`; p1 §10 gains that code. p1 §6's "each
  decides exactly one proposal, whatever its author" holds for people.
* p1 §11, p3 §13: the release id. p3 §3–§5: the inputs above; `grant` and `visitor` in review mode.
* p2 §7, first bullet: whole inserted and deleted paragraphs, for Doc's own clauses.

## 9. Gate

`node gate3b/run.ts` (`--list` for cases), run by `scripts/gate.sh` in Node and, without the
validator and Worker cases, in Bun. `gate3b/` was locked (`p3b-lock-1`) before any core change.
Expected paragraphs come from `gate3b/build-expected.ts`: the frozen corpus read by the gate's
independent reader and spliced from `gate3b/fixtures.json`, never from the candidate. Outcomes are
resolved three ways: a small resolver in the gate that implements ECMA-376 §17.13.5 paragraph-mark
joining and reports a removed mark with nothing to join; docxkeun's reviser; and the core after
re-import. LibreOffice is reported, not gated. Desktop Word is not run by the gate.
