import http from "node:http";
import type { AddressInfo } from "node:net";
import type { HostedEnv } from "../../src/hosted/env.ts";

export interface HostedBridge {
  url: string;
  close(): Promise<void>;
}

type FetchApp = {
  fetch(request: Request, env: HostedEnv): Response | Promise<Response>;
};

export async function startHostedBridge(
  app: FetchApp,
  env: HostedEnv,
): Promise<HostedBridge> {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      void (async () => {
        try {
          const address = server.address() as AddressInfo | null;
          const port = address?.port ?? 0;
          const url = `http://127.0.0.1:${port}${req.url ?? "/"}`;
          const headers = new Headers();
          for (const [name, value] of Object.entries(req.headers)) {
            if (Array.isArray(value)) {
              for (const item of value) headers.append(name, item);
            } else if (value !== undefined) {
              headers.set(name, value);
            }
          }
          const method = req.method ?? "GET";
          const body = Buffer.concat(chunks);
          const request = new Request(url, {
            method,
            headers,
            ...(method !== "GET" && method !== "HEAD"
              ? { body: new Uint8Array(body) }
              : {}),
          });
          const response = await app.fetch(request, env);
          for (const [name, value] of response.headers) {
            res.setHeader(name, value);
          }
          const responseBody = Buffer.from(await response.arrayBuffer());
          res.writeHead(response.status);
          res.end(responseBody);
        } catch (error) {
          res.writeHead(500, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              error: error instanceof Error ? error.message : String(error),
            }),
          );
        }
      })();
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
        server.closeAllConnections?.();
      }),
  };
}
