# Deviation register (P1, P2)

Each entry: fixture or area, expected, actual, user impact, ruling, owner. Entries are
recorded when they are decided, never to make a failing gate case pass.

## D-01 · docxkeun reads the ambient clock when it records a tracked change

* **Area:** tracked DOCX export.
* **Expected (p1 §1):** no output depends on the ambient clock.
* **Actual:** docxkeun 0.4.5 `revisionStamp(author)` defaults its date to `new Date()`
  (`dist/api/revisions.js`); `EditorOptions` has no date or clock option.
* **Ruling (as built):** the core does not record revisions through `DocxEditor`. It writes
  `w:del` / `w:ins` itself (src/docx/export.ts) with `w:date` = the proposal's creation time
  (`ctx.time` of the propose) and IDs above every `w:id` in the package, so docxkeun's
  clock read is never on the export path. docxkeun is used for reading (`openDocx`,
  `DocxEditor` with `trackChanges: false` for styles and list labels). Gate P04 freezes
  different ambient clocks and random streams and finds identical output.
* **Impact:** none on output. Upstream fix would be a `now` option on `EditorOptions`.
* **Owner:** CHIS-180.

## D-02 · transitive runtime licenses outside MIT / Apache-2.0

* **Area:** Markdown (prosemirror-markdown → markdown-it 15.1.0).
* **Expected (Standard §5, CREW):** MIT or Apache-2.0 forkable core code.
* **Actual:** markdown-it depends on `entities` 8.1.0 (**BSD-2-Clause**, used at runtime
  for HTML entity decoding) and `argparse` 3.0.4 (**PSF-2.0**, used only by markdown-it's
  command-line binary; not imported by the library or the core).
* **Ruling:** used unmodified as dependencies, not forked or patched; no rider. Flagged
  for a license ruling (open question in the CHIS-180 report). Replacing markdown-it
  would mean a non-upstream CommonMark parser.
* **Impact:** attribution notice for `entities` in any distribution.
* **Owner:** Captain / David (ruling).

## D-03 · DOCX packaging and XML writing do not use docxkeun's `save()`

* **Area:** `exportDocx` ZIP container and `word/document.xml`.
* **Expected (p1 §9):** unchanged parts byte-identical; identical bytes on every runtime,
  time zone and locale; only the XML of changed paragraphs differs.
* **Actual:** docxkeun 0.4.5 `writeZip` stamps every entry with local-time DOS fields
  from `new Date()` (or `modified`, converted with local getters) and rewrites every
  local header; changed parts are compressed with the platform `CompressionStream`,
  whose output may differ between Node, Bun and workerd. Phase 0 recorded 8/8 no-op
  saves that changed ZIP headers. Its XML serializer also re-emits whole parts.
* **Ruling (as built):** two small core modules, no docxkeun code changed.
  `src/docx/xtree.ts` parses `word/document.xml` with source offsets and re-serializes only
  the elements an edit touched (untouched elements are copied as their original text), and
  the export splices changed paragraphs into the original part text.
  `src/docx/zip.ts` copies every unchanged entry byte for byte (local record and
  central-directory record; only the offset field moves) and writes the changed entry with
  its original name, version fields and DOS timestamp, deflated by fflate 0.8.4 (pure JS,
  MIT, level 6), without a data descriptor and without extra fields. Every export is
  re-imported through docxkeun and compared with the model before it is returned
  (`ExportMismatch`).
* **Impact:** better preservation than `save()`; the changed entry keeps the source
  timestamp rather than the export time.
* **Owner:** CHIS-180.

## D-04 · Markdown export writes inferred DOCX headings without their bold

* **Area:** `exportMarkdown` of DOCX-born content (gate F07).
* **Expected:** p1 §9 lists marks Markdown keeps; it does not say how an inferred heading
  (a numbered, all-bold clause title, p1 §9 import) is written.
* **Actual / ruling:** the bold of an *inferred* heading is the heading's formatting, so
  the heading is written as `# Payment`, not `# **Payment**`. Headings with a style or
  outline level, and Markdown-born headings, keep their strong marks.
* **Impact:** a Markdown round trip of an inferred heading loses the strong mark (the
  heading stays). Related DOCX rule: a new heading in a document whose headings are all
  inferred exports only when its text is bold (it then takes the clause numbering);
  otherwise `ExportUnsupported` reason `blockType`.
* **Owner:** CHIS-180.

## D-05 · clean export of a file with preserved revisions is refused (P2)

* **Area:** `exportDocx({ mode: "clean" })` of an imported DOCX.
* **P1 behaviour:** p1 §9 promised "accepted content only, no revisions", but revisions
  the core preserves rather than imports as proposals (paragraph marks, moves, formatting,
  revisions around notes or fields, table revisions) were written through unchanged. The
  P2 dry run showed U10's clean export still holding a `w:del`.
* **Ruling (p2 §3.8):** refused as `ExportUnsupported` `preservedRevisions` with the
  blocks involved, including when nothing was edited. Tracked export is unchanged.
* **Impact:** 11 of 25 corpus files cannot be exported clean until their preserved
  revisions are resolved in Word. Resolving them in Doc would need tracked moves and
  formatting, which are out of P2 scope.
* **Owner:** CHIS-180.

## D-06 · removing a paragraph that holds a comment anchor is refused at export (P2)

* **Area:** `removeBlock` / `joinBlocks` on DOCX paragraphs with comment anchors.
* **P1 behaviour:** comment range marks and references are not modelled; removing such a
  paragraph exported without them, leaving the comment unanchored (P2 dry run, case R2).
  Joining failed late with `ExportMismatch` (R1).
* **Ruling (p2 §3.9):** export refuses with `ExportUnsupported` `annotation` and the
  blocks. Editing text inside commented paragraphs, splitting them and inserting around
  them are unchanged.
* **Owner:** CHIS-180.

## D-07 · the release label stays `chiselkit-doc/p1`

* **Area:** `RELEASE` in `src/limits.ts`, recorded in every log entry and snapshot.
* **Reason:** the locked P1 gate pins it, and replay keeps each entry's recorded release.
  P2 adds `capabilities()` and two export refusals; exports are not log entries, so
  P1 logs replay to the same digests.
* **Ruling:** unchanged in P2; a release bump belongs with a host that stores logs.
* **Owner:** CHIS-180.

## D-08 · gate2 R3 is skipped after contract amendment §8 (P2b)

* **Area:** gate2 case R3 (editing K4's deleted-mark paragraph is `UnsupportedRange`).
* **Ruling:** David approved Phase 2b, which reverses R3 by contract. The case file and the
  `p2-lock-1` lock are unchanged; `scripts/gate.sh` runs gate2 with `--skip=R3`
  (gate2/AMENDMENTS.md 2b-1), and R3 now fails as intended ("expected UnsupportedRange but
  it succeeded"). Replacements: gate2b T-K4, J6, J7.
* **Owner:** CHIS-180.

## D-09 · text-free revisions are no longer imported as proposals (P2b)

* **Area:** DOCX import.
* **P2 behaviour:** a `w:ins`/`w:del` holding no text (U14: an inserted comment reference)
  became a proposal from "" to "", which an agent could reject. Rejecting it would remove
  the comment reference and leave the comment unanchored.
* **Ruling:** such revisions are preserved verbatim and counted under
  `revisions.preserved`. Found while unlocking tracked-mark paragraphs (U14 paragraph 0).
* **Owner:** CHIS-180.

## D-10 · stale block IDs in `preservedRevisions` after a snapshot restore (known, not fixed)

* **Area:** `restoreDoc` → `exportDocx({ mode: "clean" })`.
* **Actual:** the restored core re-converts the source with throwaway block IDs, so the
  refusal's `details.blocks` do not name the document's blocks. The refusal itself (code,
  reason) is correct.
* **Ruling:** recorded for a later phase (Captain, 18 Dec 2026).
* **Owner:** CHIS-180.

## D-11 · `capabilities()` after a snapshot restore omits unused header/footer parts (known, not fixed)

* **Area:** `restoreDoc` → `capabilities()`.
* **Actual:** the restore path does not add header, footer and note parts that no section
  uses (`unusedStoryParts`), so those `part:*` regions are missing. The parts themselves
  are still written back byte for byte.
* **Ruling:** recorded for a later phase (Captain, 18 Dec 2026).
* **Owner:** CHIS-180.
