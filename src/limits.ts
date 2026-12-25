/** P1 limits (p1 §12). Placeholders until Phase 3 measures a 128 MB isolate. */
export const LIMITS = {
  maxEdits: 500,
  maxTextChars: 100_000,
  maxBlocks: 50_000,
  maxDocxBytes: 50_000_000,
  maxMarkdownBytes: 5_000_000,
  minDescribeBudget: 256,
  maxDescribeBudget: 100_000,
  defaultDescribeBudget: 4_000,
  maxFindResults: 100,
  defaultFindResults: 20,
  maxReadBlocks: 200,
  minDiffLimit: 1_024,
  maxDiffLimit: 1_048_576,
  defaultDiffLimit: 65_536,
  maxPreviousEdits: 500,
  maxChangesSinceTx: 1_000,
  maxChangesBytes: 1_048_576,
  handleMaxAge: 256,
  maxReasonChars: 2_000,
  quoteChars: 40,
  outlineTextChars: 80,
  capabilityBlocks: 20,
  maxClauseBlocks: 500,
} as const;

export const RELEASE = "chiselkit-doc/p3b";
/** The release before review mode: its logs and snapshots record no mode and stay in edit (p3b §1). */
export const RELEASE_BEFORE_MODES = "chiselkit-doc/p1";
/** The `source` of a proposal that came from a DOCX revision. */
export const IMPORTED = `import` as const;
export const SNAPSHOT_FORMAT = "chiselkit-doc/snapshot@1";
