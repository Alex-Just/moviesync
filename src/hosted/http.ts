import { HttpError } from "./errors.ts";

export const HOSTED_CSP =
  "default-src 'self'; script-src 'self' https://clerk.movies.alexjust.xyz https://challenges.cloudflare.com https://*.protect.clerk.com; style-src 'self' 'unsafe-inline'; img-src 'self' https: data: https://img.clerk.com; connect-src 'self' https://clerk.movies.alexjust.xyz https://*.protect.clerk.com:*; frame-src 'self' https://challenges.cloudflare.com https://*.protect.clerk.com; worker-src 'self' blob:; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; object-src 'none'";

export const HOSTED_SECURITY_HEADERS: Record<string, string> = {
  "content-security-policy": HOSTED_CSP,
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
  "cross-origin-resource-policy": "same-origin",
};

export const NO_STORE_HEADERS: Record<string, string> = {
  "cache-control": "no-store",
};

async function readBoundedBytes(
  request: Request,
  maxBytes: number,
): Promise<Uint8Array> {
  const contentLength = request.headers.get("content-length");
  if (contentLength !== null) {
    const length = Number(contentLength);
    if (Number.isFinite(length) && length > maxBytes) {
      throw new HttpError(413, "Request body too large");
    }
  }
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new HttpError(413, "Request body too large");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export async function readBoundedText(
  request: Request,
  maxBytes: number,
): Promise<string> {
  const bytes = await readBoundedBytes(request, maxBytes);
  return new TextDecoder().decode(bytes);
}

export async function readBoundedJson(
  request: Request,
  maxBytes: number,
): Promise<unknown> {
  const text = await readBoundedText(request, maxBytes);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new HttpError(400, "Invalid JSON body");
  }
}

export function assertJsonContentType(request: Request): void {
  const contentType = (request.headers.get("content-type") ?? "").toLowerCase();
  if (!contentType.startsWith("application/json")) {
    throw new HttpError(415, "Content-Type must be application/json");
  }
}

export async function assertSameOriginJson(
  request: Request,
  expectedOrigin: string,
): Promise<void> {
  assertJsonContentType(request);
  const fetchSite = request.headers.get("sec-fetch-site");
  if (
    fetchSite !== null &&
    fetchSite !== "" &&
    fetchSite !== "same-origin" &&
    fetchSite !== "none"
  ) {
    throw new HttpError(403, "Cross-origin requests are not allowed");
  }
  let allowedOrigin: string;
  try {
    allowedOrigin = new URL(expectedOrigin).origin;
  } catch {
    throw new HttpError(500, "Invalid app origin");
  }
  const origin = request.headers.get("origin");
  if (origin === null || origin === "" || origin !== allowedOrigin) {
    throw new HttpError(403, "Cross-origin requests are not allowed");
  }
}
