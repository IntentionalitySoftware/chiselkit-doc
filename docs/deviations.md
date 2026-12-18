# Deviation register (P1)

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
