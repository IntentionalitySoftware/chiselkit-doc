# Capability and loss matrix (P2)

What ChiselKit Doc edits, preserves and refuses when it opens a Word file or Markdown, and
what each refusal looks like. Contract: `docs/contracts/p2.md` (DOCX exchange) on top of
`docs/contracts/p1.md`. Evidence: `gate2/` (25-file corpus, 117 cases) and the P1 gate.

**Rule of thumb.** Doc edits the text of ordinary paragraphs, headings and simple table
cells, and proposes tracked replacements there. Everything else in the file is carried
through untouched: every ZIP entry except `word/document.xml` is byte-identical, and in
`word/document.xml` only the edited paragraphs change. When an action would lose
something, Doc refuses it with a typed error instead of writing a weaker file.

Call `capabilities()` on an opened document to get this report for that file: block
counts, regions (`editable` or `preserved`, with up to 20 block IDs each), imported
proposals, preserved revisions by element, note and comment counts.

## DOCX: content

| Content | Read as | Direct edit | Tracked proposal | Export | Refusal |
|---|---|---|---|---|---|
| Body paragraphs, headings (style or outline level), list items | `paragraph`, `heading` (editable) | yes: text, bold, italic, underline, strike; split, join, insert, remove | yes, by range or match | tracked and clean | — |
| Run formatting of edited text | marks; run properties kept in XML | new text takes the run properties of the replaced text's first character; unchanged text keeps its runs | same | — | — |
| Paragraph / heading type or level change | — | applies in the model | — | refused | `ExportUnsupported` `blockType` |
| Simple tables (no merged cells, no row/cell revisions) | `tableCell` (editable) | cell text; insert/remove paragraphs inside a cell | yes | yes | structure changes, new tables: `ExportUnsupported` `table` |
| Merged, nested or revised-row tables | `opaque:table` | no (not in `find`) | no | kept byte for byte | removing: `UnsupportedRange` |
| Block content controls, text boxes and other block objects | `opaque:<kind>` | no | no | kept | removing: `UnsupportedRange` |
| Fields (PAGE, NUMPAGES, REF, PAGEREF, SEQ, TOC, …) | `inline:field` | text around them | proposals around them | kept in place | range covering one: `UnsupportedRange` |
| Footnote / endnote references | `inline:note`; note text in `part:footnotes` / `part:endnotes` | text around them | around them | references and note parts kept | range covering one: `UnsupportedRange` |
| Inline images, drawings, objects, math, symbols, inline content controls, page/column breaks | `inline:image`, `inline:drawing`, `inline:object`, `inline:math`, `inline:symbol`, `inline:contentControl`, `inline:break` | text around them | around them | kept | covering one: `UnsupportedRange`; adding one: `ExportUnsupported` `leaf` |
| Existing hyperlinks | `link` mark | link text | yes | kept | new or changed links: `ExportUnsupported` `link` |
| Comments | anchors kept in the XML; `part:comments` | text in commented paragraphs, including inside the range | yes | comments part byte-identical, every range start/end and reference kept | removing or joining away a paragraph that holds a comment anchor: `ExportUnsupported` `annotation`; comment text is not editable |
| A field that spans paragraphs | `locked:openField` | no | no | kept | `UnsupportedRange` |
| Bookmarks, proofing marks, rsids, section properties, page setup | not modelled | — | — | kept (bookmarks measured unchanged in all 126 gate outputs) | — |
| Headers, footers (also ones no section uses) | `part:header`, `part:footer` | no | no | byte-identical | — |
| Code blocks (from Markdown) | — | — | — | refused | `ExportUnsupported` `codeBlock` |

## DOCX: tracked changes made by others

| Revision in the file | Read as | What Doc can do | Export |
|---|---|---|---|
| Text insertions / deletions (`w:ins` / `w:del` around runs of text) in an ordinary paragraph | imported proposal (author, date, Word IDs) | accept, reject or leave open | tracked: open ones byte-identical, decided ones resolved by their own Word IDs only; clean: accepted content |
| Inserted / deleted paragraph marks | paragraph `locked:paragraphMarkRevision` | nothing in that paragraph (`UnsupportedRange`) | tracked: kept verbatim; clean: `ExportUnsupported` `preservedRevisions` |
| Moves (`w:moveFrom` / `w:moveTo`) | `locked:moveRevision` | none | as above |
| Formatting changes (`w:rPrChange`, `w:pPrChange`) | `locked:formatRevision` | none | as above |
| Revisions around fields, notes or objects | `locked:revisionObject` | none | as above |
| Nested revisions | `locked:nestedRevision` | none | as above |
| Table row / cell / property revisions | table becomes `opaque:table` | none | as above |
| Revisions inside content controls or text boxes | inside the preserved block | none | as above |

`capabilities().revisions` counts every revision element of the body exactly once: in an
imported proposal (`revisionIds`) or under `preserved` by element name.

## DOCX: proposals Doc writes

* A proposal is a `w:del` per replaced run plus at most one `w:ins`, authored by the actor's
  name (or ID) at the proposal's creation time, with Word IDs above every `w:id` in the
  package.
* Word, the core and an independent resolver (docxkeun) all accept/reject them to the
  same text (gate `A-*`). Re-importing an export brings them back as imported proposals
  (gate `C-*`, the second-save loop).
* Not supported: tracked moves, tracked formatting, tracked paragraph insertion or
  deletion, comment editing (out of P2 scope).

## Typed refusals

| Action | Code | `details` |
|---|---|---|
| Edit or propose in a locked paragraph | `UnsupportedRange` | `block`, `reason` (lock reason) |
| Edit or propose over a preserved inline leaf (field, note, image, …) | `UnsupportedRange` | `block`, `from`, `to` |
| Remove, split or join preserved blocks | `UnsupportedRange` | `block` |
| Remove or join away a paragraph holding a comment anchor, then export | `ExportUnsupported` | `reason: "annotation"`, `blocks` |
| Clean export of a file with preserved revisions | `ExportUnsupported` | `reason: "preservedRevisions"`, `blocks` |
| New table, table structure change | `ExportUnsupported` | `reason: "table"` |
| Paragraph type or heading level change | `ExportUnsupported` | `reason: "blockType"` |
| New link, link change, link splits | `ExportUnsupported` | `reason: "link"` |
| New image or object | `ExportUnsupported` | `reason: "leaf"` |
| Moving a paragraph or preserved block | `ExportUnsupported` | `reason: "move"` |
| DOCX export of a Markdown- or blank-born document | `ExportUnsupported` | `reason: "noSource"` |
| Tracked export with stale proposals | `StaleProposals` | `proposals` |
| A file that is not a readable DOCX | `ImportFailed` | — |
| Larger than `maxDocxBytes` or `maxBlocks` | `ImportTooLarge` | `limit`, `max` |

## Known losses (accepted, not refused)

* Removing a paragraph removes its fields; removing one with a footnote reference leaves
  the note's text in the notes part, unreferenced (Word does not show it; the file
  validates).
* Edited paragraphs are rewritten at word granularity: new runs have no `w:rsid*`
  attributes and unchanged runs can be split. Text and run properties are unchanged.
* Imported proposals in paragraphs with a paragraph-mark revision are not offered
  (the whole paragraph is locked). In revision-heavy files this locks many paragraphs:
  U02 locks 94 of 171, U06 39 of 78 (see the table below).

## Markdown

Unchanged from P1: CommonMark subset in and out (headings, paragraphs, emphasis, strong,
code, links, images with URLs, lists, code blocks, blockquotes, rules, hard breaks); raw
HTML kept as `opaque:html` and written back verbatim. Export of content without a
CommonMark form (tables, underline, strike, preserved leaves or blocks, DOCX images) is
`Lossy` with `details.omitted` unless `allowLossy`; open proposals are listed in
`omitted`. `capabilities()` on Markdown or blank documents reports `source` and no
revisions or parts.

## Corpus capability reports

`node scripts/capability-report.ts [--json=path]` (fn = footnote references, en = endnote
references; "Clean export" is what `exportDocx({ mode: "clean" })` returns untouched):

| File | Textblocks (editable / locked) | Preserved blocks | Preserved inline | Parts | Imported proposals | Preserved revisions | Notes · comments | Clean export |
|---|---|---|---|---|---|---|---|---|
| K1 services-agreement | 15 (15 / 0) | – | note 1 | comments 1, footer 1, footnotes 1, header 1 | 2 (3 IDs) | – | 1 fn, 0 en · 1 comments | ok |
| K2 nda-table-revision | 17 (17 / 0) | – | field 1 | footer 1, header 1 | 1 (2 IDs) | – | 0 fn, 0 en · 0 comments | ok |
| K3 quarterly-report | 24 (24 / 0) | – | field 1, image 1, note 1 | endnotes 1, footer 1, header 2 | 0 (0 IDs) | – | 0 fn, 1 en · 0 comments | ok |
| K4 consulting-comment-range | 9 (8 / 1: paragraphMarkRevision 1) | – | – | comments 1 | 1 (2 IDs) | del 1 | 0 fn, 0 en · 1 comments | preservedRevisions |
| K5 memo-links-bookmarks | 11 (11 / 0) | – | break 1, field 1 | – | 0 (0 IDs) | – | 0 fn, 0 en · 0 comments | ok |
| K6 amendment-moves-format | 9 (6 / 3: formatRevision 1, moveRevision 2) | – | – | – | 0 (0 IDs) | moveFrom 1, moveTo 1, rPrChange 1 | 0 fn, 0 en · 0 comments | preservedRevisions |
| U01 complicated-report | 113 (113 / 0) | contentControl 5, table 1 | contentControl 2, field 1, math 1, note 2, object 1 | comments 1, endnotes 1, footer 3, footnotes 1, header 3 | 1 (1 IDs) | del 7 | 1 fn, 1 en · 1 comments | preservedRevisions |
| U02 lab-procedure-revisions | 171 (77 / 94: moveRevision 1, paragraphMarkRevision 93) | table 4 | – | endnotes 1, footer 1, footnotes 1, header 3 | 2 (2 IDs) | ins 137, del 110, moveTo 15, moveFrom 15, tblGridChange 1, tblPrExChange 1, trPrChange 1, tcPrChange 3, pPrChange 1 | 0 fn, 0 en · 0 comments | preservedRevisions |
| U03 schedule-toc | 30 (28 / 2: openField 1, paragraphMarkRevision 1) | – | break 1, field 5 | endnotes 1, footer 4, footnotes 1, header 4 | 0 (0 IDs) | del 1 | 0 fn, 0 en · 0 comments | preservedRevisions |
| U04 spanish-multi-author | 2 (1 / 1: paragraphMarkRevision 1) | – | – | endnotes 1, footnotes 1 | 8 (12 IDs) | del 2 | 0 fn, 0 en · 0 comments | preservedRevisions |
| U05 french-multi-author | 4 (2 / 2: paragraphMarkRevision 2) | – | – | endnotes 1, footnotes 1 | 5 (6 IDs) | ins 16 | 0 fn, 0 en · 0 comments | preservedRevisions |
| U06 arabic-rtl-revisions | 78 (39 / 39: paragraphMarkRevision 39) | table 3 | – | endnotes 1, footer 2, footnotes 1, header 2 | 10 (31 IDs) | del 270, ins 411 | 0 fn, 0 en · 0 comments | preservedRevisions |
| U07 team-operating-agreement | 64 (64 / 0) | – | field 1 | endnotes 1, footer 1, footnotes 1, header 1 | 0 (0 IDs) | – | 0 fn, 0 en · 0 comments | ok |
| U08 dispute-resolution | 36 (36 / 0) | – | field 17 | endnotes 1, footnotes 1, header 1 | 0 (0 IDs) | – | 0 fn, 0 en · 0 comments | ok |
| U09 letter-template | 34 (34 / 0) | – | field 1 | endnotes 1, footnotes 1, header 2 | 0 (0 IDs) | – | 0 fn, 0 en · 0 comments | ok |
| U10 footnote-deletion | 2 (1 / 1: revisionObject 1) | – | note 1 | endnotes 1, footnotes 1 | 0 (0 IDs) | del 1 | 1 fn, 0 en · 0 comments | preservedRevisions |
| U11 content-controls | 1 (1 / 0) | contentControl 4 | contentControl 1 | – | 0 (0 IDs) | – | 0 fn, 0 en · 0 comments | ok |
| U12 contoso-letter | 25 (25 / 0) | – | – | – | 1 (1 IDs) | – | 0 fn, 0 en · 0 comments | ok |
| U13 two-authors-table | 18 (14 / 4: paragraphMarkRevision 4) | – | – | – | 1 (1 IDs) | del 4, ins 4 | 0 fn, 0 en · 0 comments | preservedRevisions |
| U14 comments-revisions | 9 (4 / 5: paragraphMarkRevision 5) | – | – | comments 1 | 0 (0 IDs) | ins 10, del 1 | 0 fn, 0 en · 20 comments | preservedRevisions |
| U15 comments-notes-headers | 3 (3 / 0) | – | note 2, object 1 | comments 1, endnotes 1, footer 1, footnotes 1, header 1 | 0 (0 IDs) | – | 1 fn, 1 en · 7 comments | ok |
| U16 comments-rich | 14 (14 / 0) | – | – | comments 1 | 0 (0 IDs) | – | 0 fn, 0 en · 4 comments | ok |
| U17 first-page-headers | 10 (10 / 0) | – | break 4 | endnotes 1, footnotes 1, header 2 | 0 (0 IDs) | – | 0 fn, 0 en · 0 comments | ok |
| U18 hyperlinks | 2 (2 / 0) | – | – | – | 0 (0 IDs) | – | 0 fn, 0 en · 0 comments | ok |
| U19 image | 2 (2 / 0) | – | image 1 | – | 0 (0 IDs) | – | 0 fn, 0 en · 0 comments | ok |

Out of scope in P2: Worker/Durable Object host, CanvasView, PDF, tracked moves, tracked
formatting, comment editing.
