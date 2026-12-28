import { readFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import type { RecsStore } from "./db.ts";
import { BadRequestError, parseRecommendationsQuery } from "./query-params.ts";

export { parseRecommendationsQuery } from "./query-params.ts";

const SECURITY_HEADERS: Record<string, string> = {
  "content-security-policy":
    "default-src 'self'; img-src 'self' https: data:; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; object-src 'none'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
  "cross-origin-resource-policy": "same-origin",
};

const STATIC_ASSETS: Record<string, { file: string; contentType: string }> = {
  "/": { file: "index.html", contentType: "text/html; charset=utf-8" },
  "/index.html": {
    file: "index.html",
    contentType: "text/html; charset=utf-8",
  },
  "/app.js": { file: "app.js", contentType: "text/javascript; charset=utf-8" },
  "/styles.css": { file: "styles.css", contentType: "text/css; charset=utf-8" },
  "/favicon.svg": { file: "favicon.svg", contentType: "image/svg+xml" },
};

const LOOPBACK_HOST_RE = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/i;

/**
 * Reject non-loopback Host headers so DNS names that resolve to 127.0.0.1
 * (DNS rebinding) cannot read or change the local recommendations store.
 */
export function isLoopbackHost(host: string | undefined): boolean {
  return typeof host === "string" && LOOPBACK_HOST_RE.test(host.trim());
}

function sendJson(
  res: http.ServerResponse,
  status: number,
  body: unknown,
): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(text),
  });
  res.end(text);
}

function localMutationError(
  req: http.IncomingMessage,
): { status: number; error: string } | null {
  const contentType = String(req.headers["content-type"] ?? "").toLowerCase();
  if (!contentType.startsWith("application/json")) {
    return { status: 415, error: "Content-Type must be application/json" };
  }
  const fetchSite = req.headers["sec-fetch-site"];
  if (
    typeof fetchSite === "string" &&
    fetchSite !== "" &&
    fetchSite !== "same-origin" &&
    fetchSite !== "none"
  ) {
    return { status: 403, error: "Cross-origin requests are not allowed" };
  }
  const origin = req.headers.origin;
  if (typeof origin === "string" && origin !== "") {
    let originHost = "";
    try {
      originHost = new URL(origin).host;
    } catch {
      originHost = "";
    }
    const requestHost = String(req.headers.host ?? "").toLowerCase();
    if (originHost === "" || originHost !== requestHost) {
      return { status: 403, error: "Cross-origin requests are not allowed" };
    }
  }
  return null;
}

function sendText(
  res: http.ServerResponse,
  status: number,
  text: string,
  contentType = "text/plain; charset=utf-8",
): void {
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    "content-type": contentType,
    "cache-control": "no-cache",
    "content-length": Buffer.byteLength(text),
  });
  res.end(text);
}

export interface RecsServerOptions {
  store: RecsStore;
  port?: number;
  webDir?: string;
}

export interface RecsServerHandle {
  server: http.Server;
  port: number;
  url: string;
  close(): Promise<void>;
}

function readStaticFile(
  webDir: string,
  pathname: string,
): { body: Buffer; contentType: string } | undefined {
  const asset = STATIC_ASSETS[pathname];
  if (!asset) return undefined;
  try {
    const body = readFileSync(path.join(webDir, asset.file));
    return { body, contentType: asset.contentType };
  } catch {
    return undefined;
  }
}

export async function startRecsServer(
  options: RecsServerOptions,
): Promise<RecsServerHandle> {
  const { store } = options;
  const requestedPort = options.port ?? 4310;
  const webDir = options.webDir ?? path.join(import.meta.dirname, "web");

  async function handleRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    const method = req.method ?? "GET";
    if (!isLoopbackHost(req.headers.host)) {
      sendJson(res, 403, { error: "Host not allowed" });
      return;
    }
    let url: URL;
    try {
      url = new URL(req.url ?? "/", "http://127.0.0.1");
    } catch {
      sendJson(res, 400, { error: "Invalid request URL" });
      return;
    }
    const pathname = url.pathname;
    if (pathname.startsWith("/api/")) {
      const skipMatch = /^\/api\/titles\/([^/]+)\/skip$/.exec(pathname);
      if (skipMatch) {
        if (method !== "POST" && method !== "DELETE") {
          res.setHeader("allow", "POST, DELETE");
          sendJson(res, 405, { error: "Method not allowed" });
          return;
        }
        const rejected = localMutationError(req);
        if (rejected) {
          sendJson(res, rejected.status, { error: rejected.error });
          return;
        }
        try {
          let id: string;
          try {
            id = decodeURIComponent(skipMatch[1] ?? "");
          } catch {
            throw new BadRequestError("Invalid title id");
          }
          if (id === "" || id.length > 300) {
            throw new BadRequestError("Invalid title id");
          }
          if (method === "POST") {
            const skippedAt = store.skipTitle(id);
            if (skippedAt === undefined) {
              sendJson(res, 404, { error: "Recommendation not found" });
              return;
            }
            sendJson(res, 200, { titleId: id, skipped: true, skippedAt });
            return;
          }
          if (!store.getRecommendation(id)) {
            sendJson(res, 404, { error: "Recommendation not found" });
            return;
          }
          store.unskipTitle(id);
          sendJson(res, 200, { titleId: id, skipped: false });
        } catch (error) {
          if (error instanceof BadRequestError) {
            sendJson(res, 400, { error: error.message });
          } else {
            sendJson(res, 500, { error: "Internal server error" });
            console.error(
              `[recs] request failed: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }
        return;
      }
      if (method !== "GET") {
        res.setHeader("allow", "GET");
        sendJson(res, 405, { error: "Method not allowed" });
        return;
      }
      try {
        if (pathname === "/api/config") {
          sendJson(res, 200, { hosted: false });
          return;
        }
        if (pathname === "/api/recommendations") {
          const query = parseRecommendationsQuery(url.searchParams);
          sendJson(res, 200, store.queryRecommendations(query));
          return;
        }
        if (pathname === "/api/skipped") {
          const items = store.listSkippedRecommendations();
          sendJson(res, 200, { total: items.length, items });
          return;
        }
        if (pathname === "/api/profile") {
          sendJson(res, 200, store.getProfile());
          return;
        }
        if (pathname === "/api/meta") {
          sendJson(res, 200, store.getMetaData());
          return;
        }
        if (pathname === "/api/health") {
          sendJson(res, 200, { ok: true });
          return;
        }
        if (pathname.startsWith("/api/titles/")) {
          const rawId = pathname.slice("/api/titles/".length);
          if (rawId === "" || rawId.includes("/")) {
            sendJson(res, 404, { error: "Not found" });
            return;
          }
          let id: string;
          try {
            id = decodeURIComponent(rawId);
          } catch {
            throw new BadRequestError("Invalid title id");
          }
          if (id.length > 300) {
            throw new BadRequestError("Invalid title id");
          }
          const detail = store.getTitleDetail(id);
          if (!detail) {
            sendJson(res, 404, { error: "Title not found" });
            return;
          }
          sendJson(res, 200, detail);
          return;
        }
        sendJson(res, 404, { error: "Not found" });
      } catch (error) {
        if (error instanceof BadRequestError) {
          sendJson(res, 400, { error: error.message });
          return;
        }
        sendJson(res, 500, { error: "Internal server error" });
        console.error(
          `[recs] request failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      return;
    }

    if (method !== "GET") {
      res.setHeader("allow", "GET");
      sendText(res, 405, "Method not allowed");
      return;
    }
    const asset = readStaticFile(webDir, pathname);
    if (!asset) {
      sendText(res, 404, "Not found");
      return;
    }
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      "content-type": asset.contentType,
      "cache-control": "no-cache",
      "content-length": asset.body.length,
    });
    res.end(asset.body);
  }

  const server = http.createServer((req, res) => {
    void handleRequest(req, res).catch((error) => {
      if (!res.headersSent) {
        sendJson(res, 500, { error: "Internal server error" });
      } else {
        res.destroy();
      }
      console.error(
        `[recs] request failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => {
      server.off("listening", onListening);
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EADDRINUSE") {
        reject(
          new Error(
            `Port ${requestedPort} is already in use; try --port <other>`,
          ),
        );
        return;
      }
      reject(error);
    };
    const onListening = (): void => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(requestedPort, "127.0.0.1");
  });

  const address = server.address() as AddressInfo | null;
  const port =
    address && typeof address === "object" ? address.port : requestedPort;
  return {
    server,
    port,
    url: `http://127.0.0.1:${port}/`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
        server.closeIdleConnections?.();
      }),
  };
}
