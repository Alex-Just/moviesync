import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { PageFetchResponse } from "./browser.ts";
import { SiteError } from "./errors.ts";
import type { Site } from "./types.ts";

const execFileAsync = promisify(execFile);

export type BrowseRunner = (args: string[]) => Promise<unknown>;

export interface ExistingChromeOptions {
  group?: string;
  run?: BrowseRunner;
}

const RESULT_CHUNK = 50000;
const INLINE_LIMIT = 25000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function originOf(url: string): string | undefined {
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function defaultRun(args: string[]): Promise<unknown> {
  const binary = process.env.MOVIESYNC_BROWSE_BIN || "browse";
  let stdout: string;
  try {
    const result = await execFileAsync(binary, args, {
      maxBuffer: 32 * 1024 * 1024,
      timeout: 120000,
    });
    stdout = result.stdout;
  } catch (error) {
    const failure = error as {
      stderr?: string;
      stdout?: string;
      message?: string;
    };
    const detail = (
      failure.stderr ||
      failure.stdout ||
      failure.message ||
      "unknown error"
    ).trim();
    throw new Error(
      `browse ${args.slice(0, 2).join(" ")} failed: ${detail.slice(0, 500)}`,
    );
  }
  const text = stdout.trim();
  if (text === "") return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export class ExistingChromePage {
  private readonly session: ExistingChromeSession;
  readonly tab: string;
  currentUrl = "";

  constructor(session: ExistingChromeSession, tab: string) {
    this.session = session;
    this.tab = tab;
  }

  async title(): Promise<string> {
    const value = await this.session.evalValue(this.tab, "document.title");
    return typeof value === "string" ? value : "";
  }

  url(): string {
    return this.currentUrl;
  }

  async waitForTimeout(ms: number): Promise<void> {
    await sleep(ms);
  }

  async waitForLoadState(): Promise<void> {
    // browse navigate waits for the document to load.
  }

  async content(): Promise<string> {
    // Client-side hydration can replace the server skeleton just after load.
    // Wait for a complete document whose HTML length has stopped changing.
    let lastLength = -1;
    let stable = 0;
    for (let i = 0; i < 30; i += 1) {
      const info = (await this.session.evalValue(
        this.tab,
        "({ ready: document.readyState, len: document.documentElement ? document.documentElement.outerHTML.length : 0 })",
      )) as { ready?: unknown; len?: unknown } | undefined;
      const length = Number(info?.len);
      if (
        info?.ready === "complete" &&
        Number.isFinite(length) &&
        length === lastLength
      ) {
        stable += 1;
        if (stable >= 2) break;
      } else {
        stable = 0;
      }
      lastLength = Number.isFinite(length) ? length : -1;
      await sleep(150);
    }
    const key = `content-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const meta = (await this.session.evalValue(
      this.tab,
      `(() => { const html = document.documentElement.outerHTML; globalThis.__moviesyncContent = { key: ${JSON.stringify(key)}, html }; return { len: html.length, key: ${JSON.stringify(key)} }; })()`,
    )) as { len?: unknown; key?: unknown } | undefined;
    const length = Number(meta?.len);
    if (!Number.isFinite(length) || length < 0 || meta?.key !== key) {
      throw new Error("Could not capture page content from existing Chrome");
    }
    let html = "";
    try {
      for (let start = 0; start < length; start += RESULT_CHUNK) {
        const end = Math.min(length, start + RESULT_CHUNK);
        const part = await this.session.evalValue(
          this.tab,
          `globalThis.__moviesyncContent.key === ${JSON.stringify(key)} ? globalThis.__moviesyncContent.html.slice(${start}, ${end}) : (() => { throw new Error('content snapshot replaced'); })()`,
        );
        if (typeof part !== "string")
          throw new Error(
            "Could not read a page content chunk from existing Chrome",
          );
        html += part;
      }
    } finally {
      await this.session
        .evalValue(
          this.tab,
          `if (globalThis.__moviesyncContent?.key === ${JSON.stringify(key)}) delete globalThis.__moviesyncContent;`,
        )
        .catch(() => {});
    }
    return html;
  }

  async evaluate(
    fn: (...args: never[]) => unknown,
    arg?: unknown,
  ): Promise<unknown> {
    if (
      arg !== null &&
      typeof arg === "object" &&
      typeof (arg as { url?: unknown }).url === "string" &&
      typeof (arg as { method?: unknown }).method === "string" &&
      Object.hasOwn(arg, "headers")
    ) {
      return this.session.remoteFetch(
        this.tab,
        arg as {
          url: string;
          method?: string;
          headers?: Record<string, string>;
          body?: string;
        },
      );
    }
    const source = fn.toString();
    const expression = `(async () => { const __fn = (${source}); return await __fn(${JSON.stringify(arg ?? null)}); })()`;
    return this.session.evalValue(this.tab, expression);
  }
}

export class ExistingChromeSession {
  readonly group: string;
  private readonly run: BrowseRunner;
  private readonly pages = new Map<Site, ExistingChromePage>();
  private readonly created = new Set<string>();
  private counter = 0;

  private constructor(group: string, run: BrowseRunner) {
    this.group = group;
    this.run = run;
  }

  static async open(
    opts: ExistingChromeOptions = {},
  ): Promise<ExistingChromeSession> {
    const group = opts.group ?? "moviesync-existing";
    const run = opts.run ?? defaultRun;
    let status: unknown;
    try {
      status = await run(["status", "--json"]);
    } catch (error) {
      throw new SiteError(
        "network",
        `The browse CLI is not available: ${errorMessage(error)}`,
      );
    }
    const state = status as
      | { connected?: unknown; nextStep?: unknown }
      | undefined;
    if (state?.connected !== true) {
      throw new SiteError(
        "auth",
        `Your existing Chrome is not connected through the browse extension${typeof state?.nextStep === "string" ? `: ${state.nextStep}` : ""}`,
      );
    }
    return new ExistingChromeSession(group, run);
  }

  async evalValue(tab: string, expression: string): Promise<unknown> {
    return this.run([
      "eval",
      tab,
      expression,
      "--world",
      "main",
      "--timeout",
      "60000",
    ]);
  }

  private async ensureCreated(tab: string): Promise<void> {
    if (this.created.has(tab)) return;
    await this.run([
      "tabs",
      "new",
      "--id",
      tab,
      "--url",
      "about:blank",
      "--group",
      this.group,
      "--keepOpen",
    ]);
    this.created.add(tab);
  }

  private async navigate(
    page: ExistingChromePage,
    url: string,
  ): Promise<ExistingChromePage> {
    const result = (await this.run(["navigate", "--tab", page.tab, url])) as
      | { url?: unknown }
      | undefined;
    page.currentUrl = typeof result?.url === "string" ? result.url : url;
    await sleep(200);
    return page;
  }

  private pageForSite(site: Site): ExistingChromePage {
    const tab = `moviesync-${site}`;
    let page = this.pages.get(site);
    if (!page) {
      page = new ExistingChromePage(this, tab);
      this.pages.set(site, page);
    }
    return page;
  }

  async pageFor(site: Site, url: string): Promise<ExistingChromePage> {
    const page = this.pageForSite(site);
    await this.ensureCreated(page.tab);
    return this.navigate(page, url);
  }

  async ensureTab(site: Site, url: string): Promise<ExistingChromePage> {
    const page = this.pageForSite(site);
    await this.ensureCreated(page.tab);
    const current = page.currentUrl;
    if (current === "" || originOf(current) !== originOf(url))
      return this.navigate(page, url);
    return page;
  }

  async tab(site: Site): Promise<ExistingChromePage> {
    const page = this.pageForSite(site);
    await this.ensureCreated(page.tab);
    return page;
  }

  async newPage(url: string): Promise<ExistingChromePage> {
    this.counter += 1;
    const tab = `moviesync-tmp-${this.counter}`;
    await this.ensureCreated(tab);
    const page = new ExistingChromePage(this, tab);
    return this.navigate(page, url);
  }

  async remoteFetch(
    tab: string,
    input: {
      url: string;
      method?: string;
      headers?: Record<string, string>;
      body?: string;
    },
  ): Promise<PageFetchResponse> {
    const payload = JSON.stringify({
      url: input.url,
      method: input.method ?? "GET",
      headers: input.headers,
      body: input.body,
    });
    const key = `k${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const script = `(async () => {
      const input = ${payload};
      const init = { method: input.method, headers: input.headers, credentials: 'include', redirect: 'follow' };
      if (input.body !== undefined && input.method !== 'GET' && input.method !== 'HEAD') init.body = input.body;
      const response = await fetch(input.url, init);
      const text = await response.text();
      const meta = {
        status: response.status,
        url: response.url,
        contentType: response.headers.get('content-type') || '',
        contentDisposition: response.headers.get('content-disposition') || '',
        len: text.length,
      };
      if (text.length <= ${INLINE_LIMIT}) return { ...meta, text };
      const key = ${JSON.stringify(key)};
      (globalThis.__moviesyncFetches ||= {})[key] = text;
      return { ...meta, key };
    })()`;
    const first = (await this.evalValue(tab, script)) as {
      status: number;
      url: string;
      contentType: string;
      contentDisposition?: string;
      len: number;
      text?: string;
      key?: string;
    };
    let text: string;
    if (typeof first.text === "string") {
      text = first.text;
    } else if (typeof first.key === "string") {
      let combined = "";
      try {
        for (let start = 0; start < first.len; start += RESULT_CHUNK) {
          const end = Math.min(first.len, start + RESULT_CHUNK);
          const part = await this.evalValue(
            tab,
            `globalThis.__moviesyncFetches[${JSON.stringify(first.key)}].slice(${start}, ${end})`,
          );
          if (typeof part !== "string")
            throw new Error(
              "Could not read a fetched response chunk from existing Chrome",
            );
          combined += part;
        }
      } finally {
        await this.evalValue(
          tab,
          `delete globalThis.__moviesyncFetches[${JSON.stringify(first.key)}]`,
        ).catch(() => {});
      }
      text = combined;
    } else {
      throw new Error("Unexpected fetch result from existing Chrome");
    }
    const result: PageFetchResponse = {
      status: first.status,
      url: first.url,
      contentType: first.contentType,
      text,
    };
    if (first.contentDisposition)
      result.contentDisposition = first.contentDisposition;
    return result;
  }

  async close(): Promise<void> {
    try {
      await this.run(["tabs", "close", "--group", this.group]);
    } catch {
      // Best-effort cleanup; tabs also have idle cleanup.
    }
    this.pages.clear();
    this.created.clear();
  }
}
