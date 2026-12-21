import { SiteError } from "../errors.ts";

export interface WriteResponseLike {
  status: number;
  text: string;
  url?: string;
}

export function isWriteChallengeText(text: string): boolean {
  return /just a moment|verifying you are human|attention required|let'?s confirm you are human|security verification|captcha|challenge/i.test(
    text.slice(0, 4000),
  );
}

/**
 * Classify HTTP failures for write responses. 5xx responses are transient
 * infrastructure failures and stop the site batch rather than continuing to
 * hammer the endpoint as if the rating were merely rejected.
 */
export function classifyWriteHttp(
  response: WriteResponseLike,
  label: string,
): SiteError | undefined {
  const { status, text } = response;
  if (status >= 200 && status < 300) return undefined;
  if (status === 401 || status === 403) {
    return new SiteError(
      isWriteChallengeText(text) ? "challenge" : "auth",
      `${label} rejected the rating request (HTTP ${status})`,
      { status },
    );
  }
  if (status === 429) {
    return new SiteError(
      "rate_limit",
      `${label} rate-limited the rating request (HTTP 429)`,
      { status: 429 },
    );
  }
  if (status >= 500) {
    return new SiteError(
      "network",
      `${label} server error during rating request (HTTP ${status})`,
      { status },
    );
  }
  return new SiteError(
    "rejected",
    `${label} returned HTTP ${status}: ${text.slice(0, 160)}`,
    { status },
  );
}

/**
 * Classify a 2xx response whose body was not the expected JSON. Human checks
 * and login redirects must stop the batch; any other HTML is a schema/session
 * failure, never a normal per-film rejection that would continue writing.
 */
export function classifyNonJsonWrite(
  response: WriteResponseLike,
  label: string,
): SiteError {
  const head = response.text.slice(0, 3000);
  if (isWriteChallengeText(head)) {
    return new SiteError(
      "challenge",
      `${label} showed a human check instead of a JSON response`,
    );
  }
  if (
    /passport|sign.?in|log.?in|iniciar sesión|войти/i.test(head) ||
    /passport|login|signin/i.test(response.url ?? "")
  ) {
    return new SiteError(
      "auth",
      `${label} showed a login page instead of a JSON response`,
    );
  }
  return new SiteError(
    "schema",
    `${label} rating response was not JSON (page or session changed)`,
  );
}
