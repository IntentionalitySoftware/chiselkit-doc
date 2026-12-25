# Capability and loss matrix (P2, P2b, P3b)

What ChiselKit Doc edits, preserves and refuses when it opens a Word file or Markdown, and
what each refusal looks like. Contract: `docs/contracts/p2.md` (DOCX exchange) on top of
`docs/contracts/p1.md`. Evidence: `gate2/` (25-file corpus, 117 cases), `gate2b/` (tracked paragraph marks, 41
cases; contract §8), `gate3b/` (review mode and whole clauses; `docs/contracts/p3b.md`) and the P1 gate.

**Review mode.** A Word file opens in `"review"` by default: agents can only propose, so "Direct edit"
below means a person's edit, or anyone's in a document opened in `"edit"` (p3b §1).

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
| Body paragraphs, headings (style or outline level), list items | `paragraph`, `heading` (editable) | yes: text, bold, italic, underline, strike; split, join, insert, remove | yes: text by range or match; whole paragraphs inserted or struck (p3b §3) | tracked and clean | a clause Word cannot track safely: `UnsupportedRange` with a reason (p3b §4) |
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
| Inserted / deleted paragraph marks (`w:ins`/`w:del` in `w:pPr/w:rPr`) | editable paragraph; the mark under `revisions.preserved` | edit and propose its text; its text revisions are imported proposals. The mark itself is not decided in Doc; joining, splitting or removing the paragraph is `UnsupportedRange` (`paragraphMarkRevision`) | tracked: mark kept byte for byte and still decidable in Word on its own; clean: `ExportUnsupported` `preservedRevisions` |
| A whole clause Doc wrote and nobody changed since | one imported proposal with `clause` | accept, reject or leave open | tracked: open ones byte-identical; clean: accepted content |
| Moves (`w:moveFrom` / `w:moveTo`, also on a paragraph mark) | `locked:moveRevision` | none | tracked: kept verbatim; clean: `ExportUnsupported` `preservedRevisions` |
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
* A whole-clause proposal is `w:ins` or `w:del` on every run and paragraph mark of its
  paragraphs (p3b §4). Accept and reject leave the neighbours unchanged and no empty
  paragraph, checked by the gate's resolver, docxkeun and the core after re-import. Not opened in
  desktop Word. LibreOffice 24.2 (reported, not gated) was compared with docxkeun on Accept All and
  Reject All of the gate's 221 exports: 376 of 442 give the same paragraphs, styles and list labels.
  56 of the rest are U02 and U06, whose untouched source files already differ. In 7 only blank
  paragraphs differ, 1 is how a field is displayed, and in 2 (K4) a heading becomes body text when a
  clause is tracked next to a paragraph mark another reviewer deleted.
* Not supported: tracked moves, tracked formatting, comment editing.

## Typed refusals

| Action | Code | `details` |
|---|---|---|
| An agent's direct edit or decision in review mode | `ReviewRequired` | `mode`, `reason` (`proposalOnly`, `humanDecision`, `mode`), `op`, `actor` |
| Propose a clause Word cannot track safely | `UnsupportedRange` | `block`, `reason` (p3b §4) |
| Edit or propose in a locked paragraph | `UnsupportedRange` | `block`, `reason` (lock reason) |
| Join, split or remove a paragraph whose mark is a tracked change (either side of a join) | `UnsupportedRange` | `block`, `reason: "paragraphMarkRevision"` |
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
* Since P2b, a tracked paragraph mark no longer locks its paragraph. What stays locked
  has a move, a format change, a revision around an object, a nested revision or a field
  spanning paragraphs: U02 now locks 3 of 171 paragraphs (was 94), U06 2 of 78 (was 39),
  K4 none (was 1). P2b gate `M-*` checks every lock against an independent count of
  those features.
* Doc does not accept or reject another reviewer's tracked paragraph mark (it would join
  or split paragraphs across the mark). Users resolve those in Word; Doc keeps them
  verbatim and they stay independently decidable there (v1 known gap).
* After `restoreDoc` from a snapshot, the `preservedRevisions` refusal's `blocks` name
  stale block IDs, and `capabilities()` omits header/footer parts that no section uses
  (D-10, D-11).
* A tracked insertion or deletion that changes no text (for example an inserted comment
  reference) is kept verbatim under `revisions.preserved`, not offered as a proposal.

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
| K4 consulting-comment-range | 9 (9 / 0) | – | – | comments 1 | 1 (2 IDs) | del 1 | 0 fn, 0 en · 1 comments | preservedRevisions |
| K5 memo-links-bookmarks | 11 (11 / 0) | – | break 1, field 1 | – | 0 (0 IDs) | – | 0 fn, 0 en · 0 comments | ok |
| K6 amendment-moves-format | 9 (6 / 3: formatRevision 1, moveRevision 2) | – | – | – | 0 (0 IDs) | moveFrom 1, moveTo 1, rPrChange 1 | 0 fn, 0 en · 0 comments | preservedRevisions |
| U01 complicated-report | 113 (113 / 0) | contentControl 5, table 1 | contentControl 2, field 1, math 1, note 2, object 1 | comments 1, endnotes 1, footer 3, footnotes 1, header 3 | 1 (1 IDs) | del 7 | 1 fn, 1 en · 1 comments | preservedRevisions |
| U02 lab-procedure-revisions | 171 (168 / 3: formatRevision 1, moveRevision 2) | table 4 | – | endnotes 1, footer 1, footnotes 1, header 3 | 7 (8 IDs) | ins 132, del 109, moveTo 15, moveFrom 15, tblGridChange 1, tblPrExChange 1, trPrChange 1, tcPrChange 3, pPrChange 1 | 0 fn, 0 en · 0 comments | preservedRevisions |
| U03 schedule-toc | 30 (29 / 1: openField 1) | – | break 1, field 5 | endnotes 1, footer 4, footnotes 1, header 4 | 0 (0 IDs) | del 1 | 0 fn, 0 en · 0 comments | preservedRevisions |
| U04 spanish-multi-author | 2 (2 / 0) | – | – | endnotes 1, footnotes 1 | 9 (13 IDs) | del 1 | 0 fn, 0 en · 0 comments | preservedRevisions |
| U05 french-multi-author | 4 (4 / 0) | – | – | endnotes 1, footnotes 1 | 19 (20 IDs) | ins 2 | 0 fn, 0 en · 0 comments | preservedRevisions |
| U06 arabic-rtl-revisions | 78 (76 / 2: revisionObject 2) | table 3 | – | endnotes 1, footer 2, footnotes 1, header 2 | 54 (452 IDs) | del 36, ins 224 | 0 fn, 0 en · 0 comments | preservedRevisions |
| U07 team-operating-agreement | 64 (64 / 0) | – | field 1 | endnotes 1, footer 1, footnotes 1, header 1 | 0 (0 IDs) | – | 0 fn, 0 en · 0 comments | ok |
| U08 dispute-resolution | 36 (36 / 0) | – | field 17 | endnotes 1, footnotes 1, header 1 | 0 (0 IDs) | – | 0 fn, 0 en · 0 comments | ok |
| U09 letter-template | 34 (34 / 0) | – | field 1 | endnotes 1, footnotes 1, header 2 | 0 (0 IDs) | – | 0 fn, 0 en · 0 comments | ok |
| U10 footnote-deletion | 2 (1 / 1: revisionObject 1) | – | note 1 | endnotes 1, footnotes 1 | 0 (0 IDs) | del 1 | 1 fn, 0 en · 0 comments | preservedRevisions |
| U11 content-controls | 1 (1 / 0) | contentControl 4 | contentControl 1 | – | 0 (0 IDs) | – | 0 fn, 0 en · 0 comments | ok |
| U12 contoso-letter | 25 (25 / 0) | – | – | – | 1 (1 IDs) | – | 0 fn, 0 en · 0 comments | ok |
| U13 two-authors-table | 18 (18 / 0) | – | – | – | 5 (5 IDs) | del 2, ins 2 | 0 fn, 0 en · 0 comments | preservedRevisions |
| U14 comments-revisions | 9 (6 / 3: revisionObject 3) | – | – | comments 1 | 2 (2 IDs) | ins 9 | 0 fn, 0 en · 20 comments | preservedRevisions |
| U15 comments-notes-headers | 3 (3 / 0) | – | note 2, object 1 | comments 1, endnotes 1, footer 1, footnotes 1, header 1 | 0 (0 IDs) | – | 1 fn, 1 en · 7 comments | ok |
| U16 comments-rich | 14 (14 / 0) | – | – | comments 1 | 0 (0 IDs) | – | 0 fn, 0 en · 4 comments | ok |
| U17 first-page-headers | 10 (10 / 0) | – | break 4 | endnotes 1, footnotes 1, header 2 | 0 (0 IDs) | – | 0 fn, 0 en · 0 comments | ok |
| U18 hyperlinks | 2 (2 / 0) | – | – | – | 0 (0 IDs) | – | 0 fn, 0 en · 0 comments | ok |
| U19 image | 2 (2 / 0) | – | image 1 | – | 0 (0 IDs) | – | 0 fn, 0 en · 0 comments | ok |

Out of scope in P2/P2b/P3b: Worker/Durable Object host, CanvasView, PDF, tracked moves, tracked
formatting, comment editing, joining or splitting across a tracked paragraph mark.
