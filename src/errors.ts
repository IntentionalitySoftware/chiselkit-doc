export type ErrorCode =
  | "InvalidRequest" | "InvalidEdit" | "BatchLimitExceeded" | "TextTooLong" | "UnknownBlock"
  | "NoMatch" | "AmbiguousMatch" | "PartialGrapheme" | "UnsupportedRange" | "HandleExpired"
  | "Conflict" | "TxOutOfRange" | "ProposalNotFound" | "ProposalClosed" | "ProposalStale"
  | "ProposalOverlap" | "StaleProposals" | "ExportUnsupported" | "ExportMismatch" | "Lossy"
  | "ChangesUnavailable" | "ImportFailed" | "ImportTooLarge" | "ReplayMismatch" | "ReviewRequired" | "EngineError";

export const ERROR_CODES: readonly ErrorCode[] = [
  "InvalidRequest", "InvalidEdit", "BatchLimitExceeded", "TextTooLong", "UnknownBlock", "NoMatch",
  "AmbiguousMatch", "PartialGrapheme", "UnsupportedRange", "HandleExpired", "Conflict", "TxOutOfRange",
  "ProposalNotFound", "ProposalClosed", "ProposalStale", "ProposalOverlap", "StaleProposals",
  "ExportUnsupported", "ExportMismatch", "Lossy", "ChangesUnavailable", "ImportFailed", "ImportTooLarge",
  "ReplayMismatch", "ReviewRequired", "EngineError",
];

export type Outcome<T> = { ok: true; value: T } | { ok: false; code: ErrorCode; message: string; details?: Record<string, unknown> };

/** Thrown inside the core and turned into a refusal at the API boundary. */
export class Refusal extends Error {
  readonly code: ErrorCode;
  readonly details?: Record<string, unknown>;
  constructor(code: ErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

export const refuse = (code: ErrorCode, message: string, details?: Record<string, unknown>): never => {
  throw new Refusal(code, message, details);
};

export function outcome<T>(f: () => T): Outcome<T> {
  try {
    return { ok: true, value: f() };
  } catch (e) {
    return failure(e);
  }
}

export async function outcomeAsync<T>(f: () => Promise<T>): Promise<Outcome<T>> {
  try {
    return { ok: true, value: await f() };
  } catch (e) {
    return failure(e);
  }
}

function failure(e: unknown): { ok: false; code: ErrorCode; message: string; details?: Record<string, unknown> } {
  if (e instanceof Refusal) return e.details ? { ok: false, code: e.code, message: e.message, details: e.details } : { ok: false, code: e.code, message: e.message };
  const message = e instanceof Error ? e.message : String(e);
  return { ok: false, code: "EngineError", message: "internal fault: " + message };
}
