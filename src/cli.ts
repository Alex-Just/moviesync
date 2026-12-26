#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { ChromeSession } from "./browser.ts";
import { ExistingChromeSession } from "./browse-session.ts";
import {
  runCheck,
  runLogin,
  runSync,
  type CommandContext,
} from "./commands.ts";
import { loadConfig, resolvePaths } from "./config.ts";
import { InterruptedError, UsageError } from "./errors.ts";
import type { Site } from "./scales.ts";
import { createCritickerAdapter } from "./sites/criticker.ts";
import { createImdbAdapter } from "./sites/imdb.ts";
import { createKinopoiskAdapter } from "./sites/kinopoisk.ts";
import { createLetterboxdAdapter } from "./sites/letterboxd.ts";
import { createMovielensAdapter } from "./sites/movielens.ts";
import { createMyshowsAdapter } from "./sites/myshows.ts";
import { StateStore } from "./state.ts";
import type { SiteAdapter } from "./types.ts";

export type CliCommand = "check" | "sync" | "login";

export interface CliArgs {
  command: CliCommand | null;
  yes: boolean;
  limit?: number;
  verbose: boolean;
  config?: string;
  home?: string;
  existing: boolean;
  help: boolean;
}

const COMMANDS = new Set(["check", "sync", "login"]);

export function usage(): string {
  return `Moviesync — fill missing film and TV ratings across Criticker, IMDb, Kinopoisk, Letterboxd, MovieLens and MyShows.

Usage:
  moviesync login                 Open the app's Chrome window and wait until all six sites are logged in
  moviesync check [options]       Read-only: show what would be added
  moviesync sync [options]        Preview, confirm, then add missing ratings

Options:
  --yes               Apply sync without asking for confirmation
  --limit <n>         Apply at most n additions (check and sync)
  --verbose           List every planned addition and differing title
  --config <path>     Config file path (default: config.json)
  --home <path>       Data directory (default: ~/.moviesync)
  --existing          Use your already-open Chrome via the browse extension (no separate login)
  -h, --help          Show this help`;
}

export function parseCliArgs(argv: string[]): CliArgs {
  let values: {
    yes?: boolean;
    limit?: string;
    verbose?: boolean;
    config?: string;
    home?: string;
    existing?: boolean;
    help?: boolean;
  };
  let positionals: string[];
  try {
    const parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        yes: { type: "boolean", default: false },
        limit: { type: "string" },
        verbose: { type: "boolean", default: false },
        config: { type: "string" },
        home: { type: "string" },
        existing: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    });
    values = parsed.values as typeof values;
    positionals = parsed.positionals;
  } catch (error) {
    throw new UsageError(
      error instanceof Error ? error.message : String(error),
    );
  }

  const help = values.help === true;
  if (positionals.length > 1) {
    throw new UsageError(
      `Unexpected argument(s): ${positionals.slice(1).join(" ")}`,
    );
  }
  const rawCommand = positionals[0];
  let command: CliCommand | null = null;
  if (rawCommand !== undefined) {
    if (!COMMANDS.has(rawCommand))
      throw new UsageError(`Unknown command: ${rawCommand}`);
    command = rawCommand as CliCommand;
  }
  if (!help && command === null) {
    throw new UsageError("A command is required: check, sync or login");
  }

  const yes = values.yes === true;
  const verbose = values.verbose === true;
  let limit: number | undefined;
  if (values.limit !== undefined) {
    if (!/^[1-9]\d*$/.test(values.limit))
      throw new UsageError("--limit must be a positive integer");
    limit = Number(values.limit);
    if (!Number.isSafeInteger(limit))
      throw new UsageError("--limit is too large");
  }

  if (command === "sync") {
    // --yes and --limit are intentionally allowed here (limit also works with check below).
  } else if (command === "check") {
    if (yes) throw new UsageError("--yes is only valid with sync");
  } else if (command === "login") {
    if (yes || limit !== undefined || verbose) {
      throw new UsageError(
        "--yes, --limit and --verbose are not valid with login",
      );
    }
  } else if (yes) {
    throw new UsageError("--yes is only valid with sync");
  }

  const args: CliArgs = {
    command,
    yes,
    verbose,
    help,
    existing: values.existing === true,
  };
  if (limit !== undefined) args.limit = limit;
  if (values.config !== undefined) args.config = values.config;
  if (values.home !== undefined) args.home = values.home;
  return args;
}

export async function main(
  argv: string[] = process.argv.slice(2),
): Promise<number> {
  let args: CliArgs;
  try {
    args = parseCliArgs(argv);
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(`Error: ${error.message}\n\n${usage()}`);
      return 2;
    }
    throw error;
  }
  if (args.help) {
    console.log(usage());
    return 0;
  }
  if (args.command === null) {
    console.error(usage());
    return 2;
  }

  let session: ChromeSession | undefined;
  let store: StateStore | undefined;
  let cleanedUp = false;
  const cleanup = async (): Promise<void> => {
    if (cleanedUp) return;
    cleanedUp = true;
    try {
      store?.close();
    } catch {
      // Ignore close errors during cleanup.
    }
    try {
      await session?.close();
    } catch {
      // Ignore close errors during cleanup.
    }
  };
  const abort = new AbortController();
  let interrupted = false;
  const onSigint = (): void => {
    if (!interrupted) {
      interrupted = true;
      abort.abort();
      console.error(
        "\nInterrupt received — finishing the current step safely… (press Ctrl-C again to force quit)",
      );
      return;
    }
    console.error("\nForced exit.");
    void cleanup().finally(() => process.exit(130));
  };
  process.on("SIGINT", onSigint);

  try {
    const paths = resolvePaths({ config: args.config, home: args.home });
    const config = loadConfig(paths.configPath);
    session = args.existing
      ? ((await ExistingChromeSession.open({
          group: "moviesync-existing",
        })) as unknown as ChromeSession)
      : await ChromeSession.open({
          home: paths.home,
          chromePath: paths.chromePath,
        });
    store = new StateStore(paths.dbPath);

    const adapters: Record<Site, SiteAdapter> = {
      letterboxd: createLetterboxdAdapter(),
      kinopoisk: createKinopoiskAdapter(),
      criticker: createCritickerAdapter(),
      imdb: createImdbAdapter(),
      movielens: createMovielensAdapter(),
      myshows: createMyshowsAdapter(),
    };

    const ctx: CommandContext = {
      session,
      adapters,
      store,
      config,
      paths,
      write: (line) => console.log(line),
      writeErr: (line) => console.error(line),
      confirm: async (prompt) => {
        const rl = createInterface({
          input: process.stdin,
          output: process.stdout,
          signal: abort.signal,
        });
        try {
          const answer = await rl.question(prompt);
          return /^y(es)?$/i.test(answer.trim());
        } catch (error) {
          if (abort.signal.aborted)
            throw new InterruptedError("Interrupted at confirmation");
          throw error;
        } finally {
          rl.close();
        }
      },
      sleep: (ms) =>
        new Promise<void>((resolve) => {
          if (abort.signal.aborted || ms <= 0) {
            resolve();
            return;
          }
          const onAbort = (): void => {
            clearTimeout(timer);
            resolve();
          };
          const timer = setTimeout(() => {
            abort.signal.removeEventListener("abort", onAbort);
            resolve();
          }, ms);
          abort.signal.addEventListener("abort", onAbort, { once: true });
        }),
      now: () => new Date(),
      yes: args.yes,
      limit: args.limit,
      verbose: args.verbose,
      signal: abort.signal,
    };

    const code =
      args.command === "login"
        ? await runLogin(ctx)
        : args.command === "check"
          ? await runCheck(ctx)
          : await runSync(ctx);
    return interrupted ? 130 : code;
  } catch (error) {
    if (error instanceof InterruptedError) {
      console.error("Interrupted.");
      return 130;
    }
    if (error instanceof UsageError) {
      console.error(`Error: ${error.message}\n\n${usage()}`);
      return 2;
    }
    console.error(
      `Error: ${error instanceof Error ? error.message : String(error)}`,
    );
    return 1;
  } finally {
    process.removeListener("SIGINT", onSigint);
    await cleanup();
  }
}

function invokedDirectly(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(entry)).href;
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  void main().then((code) => {
    process.exitCode = code;
  });
}
