# ChiselKit Doc

You ask an agent to change the payment term in a Word services agreement from 30 days to
45. Usually you get back a rewritten file, where fonts, comments and fields drift and nobody
can see what changed, or a chat message telling you what to retype yourself.

What you actually want is the file you sent, with one redline: `30` struck through, `45`
inserted, authored by the agent, ready for Accept or Reject in Word. ChiselKit
Doc is a headless TypeScript engine that does that for Word and Markdown documents. Here it
is on the repo's own test agreement, [`gate/corpus/T1.docx`](gate/corpus/T1.docx):

```ts
import { readFileSync, writeFileSync } from "node:fs";
import { openDoc } from "./src/index.ts";

const ctx = (id: string, kind: "person" | "agent", time: string) => ({ actor: { id, kind, name: id }, time });
const bytes = new Uint8Array(readFileSync("gate/corpus/T1.docx"));

const opened = await openDoc({ ctx: ctx("importer", "person", "2026-12-20T10:00:00Z"), idSeed: "demo", source: { kind: "docx", bytes } });
if (!opened.ok) throw new Error(opened.code);
const doc = opened.value;

const found = doc.find({ text: "30", under: "Payment" });
if (!found.ok) throw new Error(found.code);
const [hit] = found.value.matches;
console.log(hit.quote.before + "[" + hit.text + "]" + hit.quote.after);

const proposed = doc.propose({ ctx: ctx("agent", "agent", "2026-12-20T10:01:00Z"), at: hit.handle, text: "45", reason: "Match the agreed billing window" });
if (!proposed.ok) throw new Error(proposed.code);

const fixed = doc.apply({ ctx: ctx("dana", "person", "2026-12-20T10:02:00Z"), edits: [{ op: "replace", at: { match: "invoce" }, text: "invoice" }] });
if (!fixed.ok) throw new Error(fixed.code);

const pending = doc.proposals({ status: "pending" });
if (!pending.ok) throw new Error(pending.code);
for (const p of pending.value.proposals) console.log(p.author + ": " + p.oldText + " → " + p.newText + " (" + p.reason + ")");

const tracked = await doc.exportDocx({ mode: "tracked" });
if (!tracked.ok) throw new Error(tracked.code);
writeFileSync("payment-redline.docx", tracked.value.bytes);
console.log("wrote payment-redline.docx:", Object.values(tracked.value.revisions).flat().length, "Word revisions");
```

Saved as `payment-redline.ts` in the repo root and run with `node payment-redline.ts`, it prints:

```text
s issued on delivery. Payment is due in [30] days.
agent: 30 → 45 (Match the agreed billing window)
wrote payment-redline.docx: 3 Word revisions
```

In `payment-redline.docx` the "30" is struck and "45" inserted as one tracked change
(the source file splits "30" across two runs, so Word sees two deletions and one insertion).
The typo fix "invoce" → "invoice" is already plain text. When this same redline was
resolved in desktop Word, Accept All left "45 days", Reject All left "30 days", and the typo
fix stayed in both. Those Word files are in [`gate/corpus/word/`](gate/corpus/word/). The gate
checks that Doc's export carries the same revisions and that an independent resolver
accepts and rejects it to Word's results.

## Agents propose, people decide

A Word file opens in **review mode** unless you ask for something else. In review mode the
engine itself, not a prompt, keeps an agent's changes visible:

* An `agent` or `system` actor can only `propose`, and withdraw its own proposal with `undo`.
  Its `apply`, `accept`, `reject`, `revertTo` and any other `undo` are refused with
  `ReviewRequired`, and nothing changes.
* A `person` can do everything, including direct edits.
* The mode is fixed at open, recorded in the log and snapshots, and enforced on replay.
  `describe()` and `capabilities()` report it.
* `openDoc({ …, mode: "edit" })` turns this off for workflows that do not need a redline. An
  agent cannot open a Word file that way. Blank and Markdown documents default to `"edit"`.

**What this trusts.** The core believes the `ctx.actor` it is given, so set it from your own
authentication and never let an agent fill in `ctx`, a log or a snapshot, or hold the
`DocCore` object. The Worker also holds PIN guests and link visitors to the agent rules. See
[docs/contracts/p3b.md](docs/contracts/p3b.md) §2.

The two kinds of write differ in what Word shows:

* **`propose`** records a pending proposal with author, reason and time. Of the changes made
  in Doc, **only pending proposals become redlines** (`w:del` / `w:ins`) in a tracked export.
  An accepted proposal is written as plain accepted text; a rejected one leaves no trace.
* **`apply`** (replace, format, insert, remove, split, join, move and retype blocks) changes
  the accepted document directly. A tracked export writes text edits, formatting and
  inserted or removed paragraphs as ordinary content, with no redline and nothing in the
  export that flags them, exactly like the typo fix above. Changes Word cannot hold this
  way, such as moves and block type changes, are refused at export instead.

So a person's direct edit in review mode is not redlined either.

A proposal is one of three things:

```ts
doc.propose({ ctx, at: hit.handle, text: "45", reason });                       // text inside one paragraph
doc.propose({ ctx, insert: { after: blockId, blocks: [{ text: "Notices", like: headingId }, { text: "Notices must be in writing." }] } });
doc.propose({ ctx, strike: { blocks: [headingId, paragraphId] } });             // whole paragraphs
```

A clause insertion or strike is one proposal over whole paragraphs, decided once. It exports as
Word's own tracked paragraphs, text and paragraph marks both, so accepting a strike or
rejecting an insertion leaves no empty paragraph and leaves the neighbours' formatting alone.
`like` names the paragraph whose style, numbering and font the new one copies. Where Word has
no safe way to track the clause (for example a paragraph directly above a table with
different formatting), `propose` answers `UnsupportedRange` with the reason. Moves, formatting
changes and table changes cannot be proposed.

## Word files other people have already edited

* Ordinary tracked insertions and deletions come in as pending proposals with their Word
  author and date (marked `authenticated: false`). You can accept them, reject them or leave
  them open; open ones are written back byte for byte.
* Revisions Doc cannot decide stay in the file verbatim for Word to resolve. Tracked moves,
  formatting changes, revisions around fields, notes or objects, and nested revisions lock
  their paragraph against edits. Revised table rows or cells make the whole table a
  preserved block. A tracked paragraph mark leaves its paragraph editable, but the mark
  itself can only be accepted or rejected in Word. The exception is a clause Doc wrote itself:
  it comes back as one proposal while its text, author and save IDs are unchanged.
* **Clean export has a limit.** If a file holds any preserved revision (one of the above,
  or a tracked change that alters no text),
  `exportDocx({ mode: "clean" })` refuses with `ExportUnsupported` (`reason:
  "preservedRevisions"`), even when nothing was edited and no proposal is pending. That is
  11 of the 25 Word files in [`gate2/corpus/`](gate2/corpus/). Resolve those revisions in
  Word first.
* Call `capabilities()` on an opened document to see what is editable, preserved and
  refused for that file. The full matrix is [docs/capabilities.md](docs/capabilities.md).

Doc refuses with a typed error instead of writing a weaker file in specific cases. An edit
or proposal that covers a field, note reference, image or other preserved content, or
touches a locked paragraph, is `UnsupportedRange`. An export that would need something Doc
cannot write back to Word (new tables or table structure, new or changed links, new images,
block type changes, moves, or a clean copy over preserved revisions) is `ExportUnsupported`.

Some losses are accepted, not refused: removing a whole paragraph removes its fields and can
leave a footnote's text unreferenced, and edited paragraphs lose their `w:rsid*` attributes
(see "Known losses" in [docs/capabilities.md](docs/capabilities.md)).

If nothing changed, a tracked export returns the original bytes (so does a clean export of
a file that had no tracked changes). Otherwise every ZIP entry except `word/document.xml` is
byte-identical, only the changed paragraphs are rewritten, and the result is re-imported and
compared with the model before it is returned.

## What else the core does

* **Reads sized for agents:** `describe` (an outline within a byte budget), `find` (literal
  matches with quotes and short-lived handles) and `read`.
* **No silent overwrites:** a write whose target changed since it was read is a `Conflict`,
  not last-writer-wins.
* **History:** every write is one transaction with an exact ChangeSet; `undo`, `revertTo`,
  `changesSince`.
* **Replay:** `log()` plus `replayDoc` reproduce every digest. The same inputs give the
  same digests, ChangeSets and DOCX bytes in Node and Bun, under any clock, time zone or
  locale.
* **Markdown:** a CommonMark subset in and out; open proposals and content Markdown cannot
  hold are reported rather than dropped silently.

## What you can use today

* **The core**, a TypeScript library run from source by Node ≥ 24 (Bun runs it too). This
  is the part to try. It is not published to npm, and there is no CLI, no review UI and no
  hosted service. The entry points are `openDoc`, `replayDoc` and `restoreDoc` from
  [`src/index.ts`](src/index.ts), specified in [docs/contracts/p1.md](docs/contracts/p1.md);
  Word exchange is specified in [docs/contracts/p2.md](docs/contracts/p2.md), review mode and
  whole clauses in [docs/contracts/p3b.md](docs/contracts/p3b.md).
* **A local, private Worker** in [`worker/`](worker/) that hosts the core as one SQLite
  Cloudflare Durable Object per document ([docs/contracts/p3.md](docs/contracts/p3.md)).
  `npm run build:worker` builds it into `worker/dist/`. It is reachable only through a
  Service Binding (its public `fetch` answers 404), it has been tested in local workerd
  only, and it has never been deployed.
* **Limits:** proposals are plain text inside one paragraph, or up to 500 whole paragraphs
  inserted or struck. There is no PDF export, no comment editing, and no tracked moves or
  formatting changes. Whole-clause redlines are checked with the Open XML SDK validator, a
  resolver in the gate and docxkeun; they have not been opened in desktop Word.
  The core accepts DOCX files up to 50 MB and 50,000 blocks; the Worker caps them at
  16 MiB and 2,500 blocks.

## Try it

```sh
git clone https://github.com/IntentionalitySoftware/chiselkit-doc.git
cd chiselkit-doc
npm ci
node scripts/capability-report.ts
```

The capability report opens each of the 25 Word files in [`gate2/corpus/`](gate2/corpus/)
and prints what Doc can edit, what it preserves and whether a clean export is allowed. Then
run the example above.

Pass the document as a plain `Uint8Array` copy, as the example does. Passing a Node
`Buffer` from `readFileSync` directly currently makes a second export of the same document
fail with `EngineError`.

## Verify it

```sh
scripts/fetch-validator.sh   # once: the pinned Open XML SDK validator the Word gates use
scripts/gate.sh
```

[`scripts/gate.sh`](scripts/gate.sh) runs the typecheck, the core gate in Node and Bun,
the Word exchange gates (package validation, accept/reject round trips, refusals), the review
mode and whole-clause gate, a workerd smoke test (report only) and the Worker gate in local
workerd. `node gate/run.ts --list`
prints each core case and the guarantee it checks. Each gate's own files are locked by
SHA-256 in its `LOCK.json` (for example [`gate/LOCK.json`](gate/LOCK.json)); later gate
changes are recorded in its `AMENDMENTS.md`, and deliberate departures from a contract in
[docs/deviations.md](docs/deviations.md).

## Documentation

* [docs/contracts/p1.md](docs/contracts/p1.md): the core API and its guarantees
* [docs/contracts/p2.md](docs/contracts/p2.md): Word exchange
* [docs/contracts/p3.md](docs/contracts/p3.md): the private Worker
* [docs/contracts/p3b.md](docs/contracts/p3b.md): review mode and tracked whole clauses
* [docs/capabilities.md](docs/capabilities.md): what is edited, preserved and refused
* [docs/deviations.md](docs/deviations.md): the deviation register
* [worker/RELEASES.md](worker/RELEASES.md): engine releases and journal compatibility

## License

ChiselKit Doc is licensed under the [MIT License](LICENSE), copyright (c) 2026
Intentionality Software. Third-party material keeps its own copyright and license:

* [NOTICE](NOTICE) carries the third-party notices for markdown-it's dependencies
  (`entities`, BSD-2-Clause; `argparse`, PSF-2.0).
* The Word files in `gate/corpus/` are copies of, or built from,
  [python-docx](https://github.com/python-openxml/python-docx) test documents, copyright (c)
  2013 Steve Canny, under [python-docx's MIT license](gate2/corpus/licenses/python-docx-MIT.txt).
* The Word test corpus in `gate2/corpus/` is unmodified files from MIT-licensed projects plus
  CC0 constructions; see [gate2/corpus/NOTICE.md](gate2/corpus/NOTICE.md), with per-file
  sources in [`manifest.json`](gate2/corpus/manifest.json) and license texts in
  [`licenses/`](gate2/corpus/licenses/). The files in `gate3/corpus/` are CC0 constructions
  ([`manifest.json`](gate3/corpus/manifest.json)).

---

## ChiselKit

ChiselKit is a family of headless, deterministic document and tool engines built for both AI agents and people:

- [ChiselKit Brain](https://github.com/IntentionalitySoftware/chiselkit-brain) — Optional TypeScript runtime for journals, snapshots, undo, and external jobs.
- [ChiselKit Calendar](https://github.com/IntentionalitySoftware/chiselkit-calendar) — Headless RFC 5545 calendar, recurrence, time-zone, and slot-finding engine.
- [ChiselKit Deck](https://github.com/IntentionalitySoftware/chiselkit-deck) — Early prototypes for measured-fit slide layouts and editable PPTX/PDF export.
- [ChiselKit Diagram](https://github.com/IntentionalitySoftware/chiselkit-diagram) — Feasibility research and plan for semantic graph editing and layout.
- [ChiselKit Doc](https://github.com/IntentionalitySoftware/chiselkit-doc) — Headless Word and Markdown review engine with proposals and replay.
- [ChiselKit Ledger](https://github.com/IntentionalitySoftware/chiselkit-ledger) — Phase 0 contract and verified fixtures for double-entry accounting.
- [ChiselKit Plan](https://github.com/IntentionalitySoftware/chiselkit-plan) — Stage 0 specification and verified reference for project scheduling.
- [ChiselKit Sheet](https://github.com/IntentionalitySoftware/chiselkit-sheet) — Headless Rust/WASM spreadsheet engine compatible with Excel formulas.
- [ChiselKit Video](https://github.com/IntentionalitySoftware/chiselkit-video) — Headless timeline editor prototype with deterministic render planning.
