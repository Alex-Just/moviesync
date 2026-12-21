import { spawn } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import net from "node:net";
import path from "node:path";
import {
  chromium,
  type Browser,
  type BrowserContext,
  type Page,
} from "playwright-core";
import { SiteError } from "./errors.ts";
import { acquireRunLock, type RunLock } from "./lock.ts";
import type { Site } from "./scales.ts";

export interface ChromeSessionOptions {
  home: string;
  chromePath: string;
  startupTimeoutMs?: number;
}

export interface PageFetchOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}

export interface PageFetchResponse {
  status: number;
  url: string;
  contentType: string;
  contentDisposition?: string;
  text: string;
}

interface RuntimeInfo {
  port: number;
  pid?: number;
}

const CHALLENGE_RE =
  /just a moment|verifying you are human|attention required|let'?s confirm you are human|security verification|checking your browser/i;

export function isChallengeTitle(title: string): boolean {
  return CHALLENGE_RE.test(title);
}

export async function waitForChallengeToClear(
  page: Page,
  timeoutMs = 12000,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  let sawChallenge = false;
  for (;;) {
    const title = await page.title().catch(() => "");
    if (isChallengeTitle(title)) {
      sawChallenge = true;
    } else if (title.trim() !== "" || !sawChallenge) {
      return true;
    }
    // After a challenge, an empty title means the page is mid-navigation; keep waiting.
    if (Date.now() >= deadline) return false;
    await page.waitForTimeout(500);
  }
}

export async function safePageContent(
  page: Page,
  attempts = 4,
): Promise<string> {
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      await page
        .waitForLoadState("domcontentloaded", { timeout: 5000 })
        .catch(() => {});
      return await page.content();
    } catch (error) {
      lastError = error;
      await page.waitForTimeout(400);
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error("Could not read page content");
}

export type FixedPageProbe = "letterboxdIdentity" | "letterboxdCsrf";

/** Read one fixed, app-defined value from either a Playwright page or an ExistingChromePage. */
export async function evaluateFixed(
  page: Page,
  probe: FixedPageProbe,
): Promise<unknown> {
  const existing = page as unknown as {
    evaluateFixed?: (kind: FixedPageProbe) => Promise<unknown>;
  };
  if (typeof existing.evaluateFixed === "function") {
    return existing.evaluateFixed(probe);
  }
  if (probe === "letterboxdIdentity") {
    return page.evaluate(() => {
      const person = (
        globalThis as { person?: { loggedIn?: boolean; username?: string } }
      ).person;
      return {
        loggedIn: person?.loggedIn === true,
        username: typeof person?.username === "string" ? person.username : null,
      };
    });
  }
  return page.evaluate(() => {
    try {
      const token = (globalThis as { supermodelCSRF?: unknown }).supermodelCSRF;
      if (typeof token === "string" && token) return token;
    } catch {
      // Fall through to DOM token.
    }
    const meta = document
      .querySelector('meta[name="csrf-token"]')
      ?.getAttribute("content");
    if (meta) return meta;
    const input = document.querySelector(
      'input[name="__csrf"]',
    ) as HTMLInputElement | null;
    return input?.value ?? "";
  });
}

export async function pageFetch(
  page: Page,
  url: string,
  opts: PageFetchOptions = {},
): Promise<PageFetchResponse> {
  const payload = {
    url,
    method: opts.method ?? "GET",
    headers: opts.headers,
    body: opts.body,
  };
  const result = await page.evaluate(async (input) => {
    const init: RequestInit = {
      method: input.method,
      headers: input.headers,
      credentials: "include",
      redirect: "follow",
    };
    if (
      input.body !== undefined &&
      input.method !== "GET" &&
      input.method !== "HEAD"
    ) {
      init.body = input.body;
    }
    const response = await fetch(input.url, init);
    return {
      status: response.status,
      url: response.url,
      contentType: response.headers.get("content-type") ?? "",
      contentDisposition: response.headers.get("content-disposition") ?? "",
      text: await response.text(),
    };
  }, payload);
  const out: PageFetchResponse = {
    status: result.status,
    url: result.url,
    contentType: result.contentType,
    text: result.text,
  };
  if (result.contentDisposition)
    out.contentDisposition = result.contentDisposition;
  return out;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function cdpReachable(port: number, timeoutMs = 1200): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/version`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return false;
    const info = (await response.json()) as { Browser?: string };
    return typeof info.Browser === "string";
  } catch {
    return false;
  }
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        server.close();
        reject(new Error("Could not allocate a local port"));
        return;
      }
      const { port } = address;
      server.close(() => resolve(port));
    });
  });
}

function readRuntime(runtimePath: string): RuntimeInfo | undefined {
  try {
    const parsed = JSON.parse(readFileSync(runtimePath, "utf8")) as {
      port?: unknown;
      pid?: unknown;
    };
    if (
      typeof parsed.port === "number" &&
      Number.isInteger(parsed.port) &&
      parsed.port > 0
    ) {
      return {
        port: parsed.port,
        pid:
          typeof parsed.pid === "number" && Number.isInteger(parsed.pid)
            ? parsed.pid
            : undefined,
      };
    }
  } catch {
    // Missing or malformed runtime file.
  }
  return undefined;
}

function originOf(url: string): string | undefined {
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
}

export class ChromeSession {
  port: number;
  private browser: Browser;
  private context: BrowserContext;
  private pages: Map<Site, Page>;
  private lock: RunLock;
  private runtimePath: string;
  private pid?: number;
  private closed = false;

  private constructor(args: {
    port: number;
    browser: Browser;
    context: BrowserContext;
    lock: RunLock;
    runtimePath: string;
    pid?: number;
  }) {
    this.port = args.port;
    this.browser = args.browser;
    this.context = args.context;
    this.pages = new Map();
    this.lock = args.lock;
    this.runtimePath = args.runtimePath;
    this.pid = args.pid;
  }

  static async open(opts: ChromeSessionOptions): Promise<ChromeSession> {
    const startupTimeoutMs = opts.startupTimeoutMs ?? 20000;
    mkdirSync(opts.home, { recursive: true });
    const runtimePath = path.join(opts.home, "chrome.json");
    const chromeLogPath = path.join(opts.home, "chrome.log");
    const profileDir = path.join(opts.home, "chrome-profile");
    const lock = acquireRunLock(opts.home);

    let port: number | undefined;
    let pid: number | undefined;

    try {
      const existing = readRuntime(runtimePath);
      if (existing && (await cdpReachable(existing.port))) {
        port = existing.port;
        pid = existing.pid;
      } else {
        rmSync(runtimePath, { force: true });
        if (!existsSync(opts.chromePath)) {
          throw new Error(
            `Google Chrome not found at ${opts.chromePath} (set MOVIESYNC_CHROME_PATH)`,
          );
        }
        port = await freePort();
        const args = [
          `--user-data-dir=${profileDir}`,
          `--remote-debugging-port=${port}`,
          "--no-first-run",
          "--no-default-browser-check",
          "--window-size=1280,900",
          "about:blank",
        ];
        const logFd = openSync(chromeLogPath, "a");
        let child: ReturnType<typeof spawn>;
        try {
          child = spawn(opts.chromePath, args, {
            detached: true,
            stdio: ["ignore", logFd, logFd],
          });
        } finally {
          closeSync(logFd);
        }
        pid = child.pid;
        child.unref();

        const deadline = Date.now() + startupTimeoutMs;
        let ready = false;
        while (Date.now() < deadline) {
          if (await cdpReachable(port, 500)) {
            ready = true;
            break;
          }
          await sleep(250);
        }
        if (!ready) {
          if (pid) {
            try {
              process.kill(pid, "SIGTERM");
            } catch {
              // Process already gone.
            }
          }
          throw new Error(
            `Chrome did not open its debugging port within ${startupTimeoutMs} ms; see ${chromeLogPath}`,
          );
        }
        writeFileSync(
          runtimePath,
          JSON.stringify({ port, pid, startedAt: new Date().toISOString() }),
          "utf8",
        );
      }

      const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
      const context = browser.contexts()[0];
      if (!context) {
        await browser.close().catch(() => {});
        throw new Error("Chrome connected but exposed no browser context");
      }
      return new ChromeSession({
        port,
        browser,
        context,
        lock,
        runtimePath,
        pid,
      });
    } catch (error) {
      rmSync(runtimePath, { force: true });
      lock.release();
      throw error;
    }
  }

  async tab(site: Site): Promise<Page> {
    const existing = this.pages.get(site);
    if (existing && !existing.isClosed()) return existing;
    const page = await this.context.newPage();
    this.pages.set(site, page);
    return page;
  }

  async ensureTab(site: Site, url: string): Promise<Page> {
    const page = await this.tab(site);
    const current = page.url();
    if (current === "about:blank" || originOf(current) !== originOf(url)) {
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45000 });
    }
    return page;
  }

  async pageFor(site: Site, url: string): Promise<Page> {
    const page = await this.tab(site);
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45000 });
    return page;
  }

  async newPage(url: string): Promise<Page> {
    const page = await this.context.newPage();
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45000 });
    return page;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    try {
      for (const page of this.pages.values()) {
        if (page.isClosed()) continue;
        try {
          const cdp = await page.context().newCDPSession(page);
          await cdp.send("Browser.close");
          break;
        } catch {
          // Fall through to browser.close/pid termination.
        }
      }
      await this.browser.close().catch(() => {});
    } finally {
      if (this.pid) await terminatePid(this.pid);
      rmSync(this.runtimePath, { force: true });
      this.lock.release();
    }
  }
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

async function terminatePid(pid: number): Promise<void> {
  if (!pidAlive(pid)) return;
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    return;
  }
  for (let i = 0; i < 20; i += 1) {
    if (!pidAlive(pid)) return;
    await sleep(100);
  }
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // Already exited.
  }
}

export function siteErrorFromStatus(
  siteLabel: string,
  status: number,
  body = "",
): SiteError {
  const snippet = body.slice(0, 160).replace(/\s+/g, " ");
  if (status === 401 || status === 403) {
    return new SiteError(
      "auth",
      `${siteLabel} rejected the session (HTTP ${status})${snippet ? `: ${snippet}` : ""}`,
      { status },
    );
  }
  if (status === 429) {
    return new SiteError(
      "rate_limit",
      `${siteLabel} rate-limited the request (HTTP 429)`,
      { status },
    );
  }
  return new SiteError(
    "rejected",
    `${siteLabel} returned HTTP ${status}${snippet ? `: ${snippet}` : ""}`,
    { status },
  );
}
