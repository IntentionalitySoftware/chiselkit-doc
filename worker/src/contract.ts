// The one source of the P3 service contract (docs/contracts/p3.md §10): methods, schemas, codes
// and limits. worker/build.mjs writes dist/contract.json and dist/contract.ts from it; the
// Worker validates top-level inputs against it.
import { LIMITS as CORE } from "../../src/limits.ts";

export type Schema = Record<string, any>;

const S = (extra: Schema = {}): Schema => ({ type: "string", ...extra });
const I = (extra: Schema = {}): Schema => ({ type: "integer", ...extra });
const B: Schema = { type: "boolean" };
const ref = (name: string): Schema => ({ $ref: "#/$defs/" + name });
const arr = (items: Schema, extra: Schema = {}): Schema => ({ type: "array", items, ...extra });
const nul = (s: Schema): Schema => ({ anyOf: [s, { type: "null" }] });
/** A closed object: `req` keys required, `opt` optional. */
const obj = (req: Record<string, Schema>, opt: Record<string, Schema> = {}): Schema => ({
  type: "object", properties: { ...req, ...opt }, required: Object.keys(req), additionalProperties: false,
});

export const LIMITS = {
  contextMaxAgeMs: 30_000,
  contextMaxFutureMs: 5_000,
  maxRequestId: 9_007_199_254_740_991,
  maxRequestBytes: 1_048_576,
  maxImportBytes: 16_777_216,
  maxMarkdownImportBytes: 4_194_304,
  maxImportExpandedBytes: 67_108_864,
  maxBlocks: 2_500,
  maxResultBytes: 25_165_824,
  partBytes: 1_000_000,
  snapshotEvery: 64,
  snapshotJournalBytes: 4_194_304,
  snapshotReplayBytes: 33_554_432,
  historyWindow: 256,
  maxEdits: CORE.maxEdits,
  maxTextChars: CORE.maxTextChars,
  maxReasonChars: CORE.maxReasonChars,
  minDescribeBudget: CORE.minDescribeBudget,
  maxDescribeBudget: CORE.maxDescribeBudget,
  defaultDescribeBudget: CORE.defaultDescribeBudget,
  maxFindResults: CORE.maxFindResults,
  maxReadBlocks: CORE.maxReadBlocks,
  minDiffLimit: CORE.minDiffLimit,
  maxDiffLimit: CORE.maxDiffLimit,
  defaultDiffLimit: CORE.defaultDiffLimit,
  maxPreviousEdits: CORE.maxPreviousEdits,
  maxChangesSinceTx: CORE.maxChangesSinceTx,
  maxChangesBytes: CORE.maxChangesBytes,
  handleMaxAge: CORE.handleMaxAge,
} as const;

const NAME = S({ minLength: 1, maxLength: 256, pattern: "^[^\\u0000-\\u001f\\u007f]*$" });
export const DEFS: Record<string, Schema> = {
  Json: { anyOf: [{ type: ["string", "number", "boolean", "null"] }, arr(ref("Json")), { type: "object", additionalProperties: ref("Json") }] },
  JsonObject: { type: "object", additionalProperties: ref("Json") },
  Digest: S({ pattern: "^[0-9a-f]{64}$" }),
  Tx: I({ minimum: 0 }),
  Time: S({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}Z$" }),
  CallerContext: obj({
    version: { const: 1 }, issuedAt: I(), organization: NAME, canvas: NAME, document: S({ pattern: "^doc_[0-9a-f]{32}$" }),
    actor: obj({ kind: { enum: ["person", "agent", "grant", "visitor", "system"] }, id: NAME, label: NAME }),
    role: { enum: ["viewer", "participant", "editor", "manager", "system"] },
  }),
  Actor: obj({ id: S(), kind: { enum: ["person", "agent", "system"] } }, { name: S(), onBehalfOf: S() }),
  BlockState: obj({ id: S(), type: S(), parent: nul(S()), attrs: ref("JsonObject") }, { content: arr(ref("JsonObject")) }),
  ProposalState: nul(obj({ status: { enum: ["pending", "accepted", "rejected", "withdrawn"] }, stale: B })),
  Proposal: obj({
    id: S(), status: { enum: ["pending", "accepted", "rejected", "withdrawn"] }, stale: B, block: S(), from: I(), to: I(), oldText: S(), newText: S(),
    author: S(), actor: nul(ref("Actor")), authenticated: B, reason: nul(S()), createdTx: ref("Tx"), createdAt: S(),
    decidedTx: nul(ref("Tx")), decidedBy: nul(ref("Actor")), source: { enum: ["core", "import"] }, revisions: arr(S()),
  }, { clause: ref("Clause") }),
  Mode: { enum: ["review", "edit"] },
  Clause: { anyOf: [
    obj({ op: { const: "insert" }, side: { enum: ["after", "before"] }, blocks: arr(obj({ type: S(), id: S(), attrs: ref("JsonObject"), content: arr(ref("JsonObject")) })) }),
    obj({ op: { const: "strike" }, blocks: arr(S()) }),
  ] },
  ChangeSet: obj({
    tx: ref("Tx"), kind: S(), actor: ref("Actor"), time: ref("Time"), digest: ref("Digest"),
    blocks: nul(arr(obj({ id: S(), op: { enum: ["insert", "update", "remove"] } }, { state: ref("BlockState"), range: obj({ from: I(), to: I(), length: I() }) }))),
    structure: nul(arr(obj({ parent: nul(S()), children: arr(S()) }))),
    lineage: arr(ref("JsonObject")),
    review: arr(obj({ proposal: S(), from: ref("ProposalState"), to: ref("ProposalState") })),
    counts: obj({ inserted: I(), updated: I(), removed: I(), structure: I(), review: I() }),
    previous: nul(arr(ref("JsonObject"))),
  }, { truncated: { const: true }, invalidate: { anyOf: [arr(S()), { const: "all" }] } }),
  Match: obj({ handle: S(), block: S(), from: I(), to: I(), text: S(), quote: obj({ before: S(), after: S() }), path: arr(S()) }),
  ReadBlock: obj({ id: S(), type: S(), attrs: ref("JsonObject"), text: S(), content: arr(ref("JsonObject")), handle: S(), path: arr(S()), proposals: arr(S()) }),
  Loaded: obj({ tx: { const: 0 }, digest: ref("Digest"), engine: S() }),
  Write: obj({ tx: ref("Tx"), digest: ref("Digest"), changes: ref("ChangeSet") }),
};

const AT = { at: I() };
const RID = { requestId: I({ minimum: 1, maximum: LIMITS.maxRequestId }) };
const DIFF = { diffLimit: I() };

const COMMON = ["InvalidContext", "InvalidRequest", "RequestTooLarge", "ResultTooLarge", "TenantMismatch", "DocumentNotFound", "Deleted", "EngineMismatch", "EngineUnavailable"];
const READ = ["TxOutOfRange", "UnknownBlock", "NoMatch", "AmbiguousMatch"];
const WRITE = ["RoleForbidden", "RequestMismatch", "DocumentTooLarge", "InvalidEdit", "BatchLimitExceeded", "TextTooLong", "UnknownBlock", "NoMatch", "AmbiguousMatch",
  "PartialGrapheme", "UnsupportedRange", "HandleExpired", "Conflict", "TxOutOfRange", "ProposalNotFound", "ProposalClosed", "ProposalStale", "ProposalOverlap"];
const LOAD = ["InvalidContext", "InvalidRequest", "RequestTooLarge", "ResultTooLarge", "TenantMismatch", "Deleted", "EngineUnavailable", "RoleForbidden", "DocumentExists", "ImportFailed", "ImportTooLarge"];
const REVIEW = ["ReviewRequired"];
const uniq = (xs: string[]) => [...new Set(xs)];

type M = { write: boolean; keyed: boolean; input: Schema; output: Schema; errors: string[] };
const read = (input: Schema, output: Schema, extra: string[] = []): M => ({ write: false, keyed: false, input, output, errors: uniq([...COMMON, ...READ, ...extra]) });
const keyed = (input: Schema, output: Schema, extra: string[] = []): M => ({ write: true, keyed: true, input, output, errors: uniq([...COMMON, ...WRITE, ...extra]) });

export const METHODS: Record<string, M> = {
  create: { write: true, keyed: false, input: obj({}), output: ref("Loaded"), errors: LOAD },
  open: { write: true, keyed: false, input: obj({ format: { enum: ["docx", "markdown"] }, bytes: { type: "bytes" } }, { mode: ref("Mode") }), output: ref("Loaded"), errors: [...LOAD, "ReviewRequired"] },
  describe: read(obj({}, { budget: I(), ...AT }), obj({
    tx: ref("Tx"), digest: ref("Digest"), mode: ref("Mode"), bytes: I(), outline: arr(obj({ id: S(), level: I(), text: S(), blocks: I() }, { label: S() })), more: B,
    unsupported: arr(ref("JsonObject")), proposals: obj({ pending: I(), stale: I() }), blocks: I(),
  })),
  find: read(obj({ text: S() }, { under: S(), limit: I(), ...AT }), obj({ tx: ref("Tx"), total: I(), matches: arr(ref("Match")), truncated: B })),
  read: read(obj({}, { block: S(), under: S(), from: S(), count: I(), ...AT }), obj({ tx: ref("Tx"), blocks: arr(ref("ReadBlock")), more: B })),
  view: read(obj({}, AT), obj({ tx: ref("Tx"), blocks: arr(ref("BlockState")), children: arr(obj({ parent: nul(S()), children: arr(S()) })) })),
  proposals: read(obj({}, { status: S(), ...AT }), obj({ tx: ref("Tx"), proposals: arr(ref("Proposal")) })),
  capabilities: read(obj({}, AT), obj({
    tx: ref("Tx"), mode: ref("Mode"), source: { enum: ["blank", "markdown", "docx"] }, blocks: obj({ textblocks: I(), editable: I(), locked: I(), opaque: I() }),
    regions: arr(obj({ kind: S(), status: { enum: ["editable", "preserved"] }, count: I() }, { reason: S(), blocks: arr(S()) })),
    revisions: obj({ proposals: I(), revisionIds: arr(S()), preserved: ref("JsonObject") }), notes: ref("JsonObject"), comments: ref("JsonObject"),
  })),
  head: read(obj({}), obj({ tx: ref("Tx"), digest: ref("Digest"), contentDigest: ref("Digest"), reviewDigest: ref("Digest"), release: S() })),
  changesSince: read(obj({ tx: I() }, { maxBytes: I() }), obj({ tx: ref("Tx"), changes: arr(ref("ChangeSet")) }), ["ChangesUnavailable"]),
  lastEdited: read(obj({ block: S() }, AT), obj({ tx: ref("Tx"), block: S(), actor: nul(ref("Actor")), editTx: ref("Tx"), time: nul(S()) })),
  traceInstance: read(obj({}, { proposal: S(), block: S() }), {
    anyOf: [
      obj({
        proposal: S(), author: S(), authenticated: B, proposer: obj({ actor: nul(ref("Actor")), tx: ref("Tx"), time: nul(S()) }),
        reviewer: nul(obj({ actor: nul(ref("Actor")), tx: ref("Tx"), time: nul(S()), decision: { enum: ["accept", "reject"] } })),
        reason: nul(S()), revisions: arr(S()), status: S(), stale: B,
        history: arr(obj({ tx: ref("Tx"), op: S(), actor: nul(ref("Actor")), time: nul(S()), from: ref("ProposalState"), to: ref("ProposalState") })),
      }),
      obj({ block: S(), history: arr(obj({ tx: ref("Tx"), op: S(), kind: S(), actor: nul(ref("Actor")), time: nul(S()) })) }),
    ],
  }, ["ProposalNotFound"]),
  verifyIntegrity: read(obj({}, AT), obj({ tx: ref("Tx"), ok: B, flags: arr(obj({ kind: S(), detail: S() }, { block: S(), proposal: S() })) })),
  export: read(obj({ format: { enum: ["docx", "markdown"] } }, { mode: { enum: ["tracked", "clean"] }, allowLossy: B, ...AT }), {
    anyOf: [
      obj({ tx: ref("Tx"), bytes: { type: "bytes" }, mode: { enum: ["tracked", "clean"] }, untouched: B, revisions: ref("JsonObject") }),
      obj({ tx: ref("Tx"), markdown: S(), omitted: arr(ref("JsonObject")) }),
    ],
  }, ["StaleProposals", "ExportUnsupported", "ExportMismatch", "Lossy"]),
  apply: keyed(obj({ ...RID, edits: arr(ref("Json")) }, { baseTx: I(), ...DIFF }), obj({ tx: ref("Tx"), digest: ref("Digest"), changes: ref("ChangeSet"), created: arr(S()) }), REVIEW),
  propose: keyed(obj(RID, {
    at: ref("Json"), text: S(),
    insert: obj({ blocks: arr(obj({ text: S() }, { like: S() })) }, { after: S(), before: S() }), strike: obj({ blocks: arr(S()) }),
    reason: S(), baseTx: I(), ...DIFF,
  }), {
    anyOf: [
      obj({ tx: ref("Tx"), digest: ref("Digest"), changes: ref("ChangeSet"), proposal: S() }),
      obj({ tx: ref("Tx"), digest: ref("Digest"), changes: { type: "null" }, proposal: S(), duplicate: { const: true } }),
    ],
  }),
  accept: keyed(obj({ ...RID, proposal: S() }, DIFF), ref("Write"), REVIEW),
  reject: keyed(obj({ ...RID, proposal: S() }, { reason: S(), ...DIFF }), ref("Write"), REVIEW),
  undo: keyed(obj({ ...RID, tx: I() }, DIFF), ref("Write"), REVIEW),
  revertTo: keyed(obj({ ...RID, tx: I() }, { baseTx: I(), ...DIFF }), ref("Write"), REVIEW),
  fork: keyed(obj({ ...RID, target: ref("CallerContext") }, AT), obj({ tx: { const: 0 }, digest: ref("Digest"), engine: S(), sourceTx: ref("Tx") }), ["DocumentExists"]),
  destroy: { write: true, keyed: false, input: obj({}), output: obj({ destroyed: { const: true } }), errors: uniq([...COMMON.filter((c) => c !== "DocumentNotFound" && c !== "EngineMismatch"), "RoleForbidden"]) },
  migrate: { write: true, keyed: false, input: obj({}), output: obj({ tx: ref("Tx"), migrated: B, digest: ref("Digest"), previousDigest: ref("Digest") }), errors: uniq([...COMMON.filter((c) => c !== "EngineMismatch"), "RoleForbidden", "MigrationFailed"]) },
};

export const ERRORS: Record<string, { retryable: boolean; description: string }> = {
  InvalidContext: { retryable: false, description: "bad context shape or version, or a stale or future issuedAt (details.reason; details.field for a fork target)" },
  TenantMismatch: { retryable: false, description: "the organization or canvas differs from the document's pin" },
  RoleForbidden: { retryable: false, description: "a viewer on a write, or below manager on migrate" },
  DocumentNotFound: { retryable: false, description: "the document was never created" },
  DocumentExists: { retryable: false, description: "the document was already created by a different request" },
  Deleted: { retryable: false, description: "the document was destroyed (tombstone)" },
  RequestTooLarge: { retryable: false, description: "the input is over maxRequestBytes" },
  RequestMismatch: { retryable: false, description: "the requestId was used with a different method or input" },
  ResultTooLarge: { retryable: false, description: "the value is over maxResultBytes" },
  DocumentTooLarge: { retryable: false, description: "the write would grow the document past maxBlocks" },
  EngineMismatch: { retryable: true, description: "this engine cannot replay the journal to its recorded digests (details.reason: release or digest)" },
  MigrationFailed: { retryable: true, description: "migrate could not complete" },
  EngineUnavailable: { retryable: true, description: "a fault, an overload, a broken object or an unexpected exception; nothing was committed" },
  InvalidRequest: { retryable: false, description: "a missing, wrongly typed or unknown input field (or the core's InvalidRequest, p1 §10)" },
  InvalidEdit: { retryable: false, description: "p1 §10" },
  BatchLimitExceeded: { retryable: false, description: "more than maxEdits edits (p1 §10)" },
  TextTooLong: { retryable: false, description: "text over maxTextChars (p1 §10)" },
  UnknownBlock: { retryable: false, description: "no such block (p1 §10)" },
  NoMatch: { retryable: false, description: "the match text is not found (p1 §10)" },
  AmbiguousMatch: { retryable: false, description: "the match text is found more than once (p1 §10)" },
  PartialGrapheme: { retryable: false, description: "the range splits a grapheme (p1 §10)" },
  UnsupportedRange: { retryable: false, description: "the range covers preserved content (p1 §10)" },
  HandleExpired: { retryable: false, description: "the handle is invalid or older than handleMaxAge (p1 §10)" },
  Conflict: { retryable: false, description: "the target changed since it was read, or history is past historyWindow (details.reason)" },
  TxOutOfRange: { retryable: false, description: "the tx is outside the document's history (p1 §10)" },
  ProposalNotFound: { retryable: false, description: "no such proposal (p1 §10)" },
  ProposalClosed: { retryable: false, description: "the proposal is already decided (p1 §10)" },
  ProposalStale: { retryable: false, description: "the proposal's target changed (p1 §10)" },
  ProposalOverlap: { retryable: false, description: "an open proposal covers the range (p1 §10)" },
  ReviewRequired: { retryable: false, description: "the document is in review: propose instead, or let a person decide (details.reason: mode, proposalOnly or humanDecision; p3b §1)" },
  StaleProposals: { retryable: false, description: "a tracked export with stale proposals (p1 §10)" },
  ExportUnsupported: { retryable: false, description: "the export cannot be written for this document (p1 §10)" },
  ExportMismatch: { retryable: false, description: "the export failed its self-check (p1 §10)" },
  Lossy: { retryable: false, description: "Markdown cannot hold the document without allowLossy (p1 §10)" },
  ChangesUnavailable: { retryable: false, description: "reload instead (details.reason: gap, release or size)" },
  ImportFailed: { retryable: false, description: "the upload cannot be read" },
  ImportTooLarge: { retryable: false, description: "the upload is over a size limit (details.limit)" },
};
export const RETRYABLE = Object.keys(ERRORS).filter((c) => ERRORS[c].retryable);
export const CONTEXT = DEFS.CallerContext;
