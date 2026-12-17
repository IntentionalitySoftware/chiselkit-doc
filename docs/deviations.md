# Deviation register (P1)

Each entry: fixture or area, expected, actual, user impact, ruling, owner. Entries are
recorded when they are decided, never to make a failing gate case pass.

## D-01 · docxkeun reads the ambient clock when it records a tracked change

* **Area:** tracked DOCX export (`DocxEditor` with `trackChanges: true`).
* **Expected (p1 §1):** no output depends on the ambient clock.
* **Actual:** docxkeun 0.4.5 `revisionStamp(author)` defaults its date to `new Date()`
  (`dist/api/revisions.js`); `EditorOptions` has no date or clock option.
* **Ruling:** use docxkeun unchanged; after each tracked edit the core sets `w:date` on
  exactly the revision elements that edit created to the proposal's creation time
  (`ctx.time` of the propose). The ambient read happens but cannot reach the output;
  gate P04 proves it by freezing different ambient clocks.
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

## D-03 · DOCX packaging does not use docxkeun's `save()`

* **Area:** `exportDocx` ZIP container.
* **Expected (p1 §9):** unchanged parts byte-identical; identical bytes on every runtime,
  time zone and locale.
* **Actual:** docxkeun 0.4.5 `writeZip` stamps every entry with local-time DOS fields
  from `new Date()` (or `modified`, converted with local getters) and rewrites every
  local header; changed parts are compressed with the platform `CompressionStream`,
  whose output may differ between Node, Bun and workerd. Phase 0 recorded 8/8 no-op
  saves that changed ZIP headers.
* **Ruling:** docxkeun edits and serializes the XML parts; a small core module splices
  the package: unchanged entries are copied byte-for-byte (local record and central
  directory record), changed entries keep their original name, flags, timestamp and
  extra fields and are deflated with fflate 0.8.4 (pure JS, MIT). No docxkeun code is
  changed.
* **Impact:** better preservation than `save()`; changed entries keep the source
  timestamp rather than the export time.
* **Owner:** CHIS-180.
