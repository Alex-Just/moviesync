import { SiteError } from "./errors.ts";

export interface FetchRetryOptions {
  retries?: number;
  baseDelayMs?: number;
  timeoutMs?: number;
  label?: string;
  sleep?: (ms: number) => Promise<void>;
  fetchImpl?: typeof fetch;
}

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

export function retryAfterMs(response: Response): number | undefined {
  const header = response.headers.get("retry-after");
  if (header === null) return undefined;
  const seconds = Number(header.trim());
  if (!Number.isFinite(seconds) || seconds < 0) return undefined;
  return Math.min(15000, Math.round(seconds * 1000));
}

export async function fetchWithRetry(
  url: string,
  init: RequestInit = {},
  opts: FetchRetryOptions = {},
): Promise<Response> {
  const retries = opts.retries ?? 3;
  const baseDelayMs = opts.baseDelayMs ?? 500;
  const timeoutMs = opts.timeoutMs ?? 30000;
  const label = opts.label ?? "HTTP";
  const sleep = opts.sleep ?? defaultSleep;
  const fetchImpl = opts.fetchImpl ?? fetch;

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = init.signal
      ? AbortSignal.any([init.signal, timeoutSignal])
      : timeoutSignal;
    try {
      const response = await fetchImpl(url, { ...init, signal });
      if (response.status === 429 || response.status >= 500) {
        const wait = retryAfterMs(response);
        if (attempt < retries) {
          await sleep(wait ?? baseDelayMs * 2 ** attempt);
          continue;
        }
        try {
          await response.body?.cancel();
        } catch {
          // Body may already be consumed or unusable; exhaustion is what matters.
        }
        throw new SiteError(
          "rate_limit",
          `${label} request failed with HTTP ${response.status} after ${attempt + 1} attempts`,
          { status: response.status, retryAfterMs: wait },
        );
      }
      return response;
    } catch (error) {
      if (error instanceof SiteError) throw error;
      if (attempt >= retries) {
        const message = error instanceof Error ? error.message : String(error);
        throw new SiteError("network", `${label} request failed: ${message}`);
      }
      await sleep(baseDelayMs * 2 ** attempt);
    }
  }

  throw new SiteError("network", `${label} request failed`);
}
