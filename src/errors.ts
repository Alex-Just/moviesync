export type SiteErrorKind =
  | "auth"
  | "challenge"
  | "rate_limit"
  | "schema"
  | "rejected"
  | "network"
  | "not_found"
  | "unknown";

export class SiteError extends Error {
  kind: SiteErrorKind;
  status?: number;
  retryAfterMs?: number;

  constructor(
    kind: SiteErrorKind,
    message: string,
    extra: { status?: number; retryAfterMs?: number } = {},
  ) {
    super(message);
    this.name = "SiteError";
    this.kind = kind;
    this.status = extra.status;
    this.retryAfterMs = extra.retryAfterMs;
  }
}

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

export class InterruptedError extends Error {
  constructor(message = "Interrupted") {
    super(message);
    this.name = "InterruptedError";
  }
}
