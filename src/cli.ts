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
import { RecsStore } from "./recs/db.ts";
import { DEFAULT_RECS_SERVER, runRecsPush } from "./recs/push.ts";
import { runRecsRefresh } from "./recs/refresh.ts";
import { startRecsServer, type RecsServerHandle } from "./recs/server.ts";
import type { Site } from "./scales.ts";
import { createCritickerAdapter } from "./sites/criticker.ts";
import { createImdbAdapter } from "./sites/imdb.ts";
import { createKinopoiskAdapter } from "./sites/kinopoisk.ts";
import { createLetterboxdAdapter } from "./sites/letterboxd.ts";
import { createMovielensAdapter } from "./sites/movielens.ts";
import { createMyshowsAdapter } from "./sites/myshows.ts";
import { StateStore } from "./state.ts";
import type { SiteAdapter } from "./types.ts";

export type CliCommand = "check" | "sync" | "login" | "recs";
export type RecsAction = "refresh" | "serve" | "push";

export interface CliArgs {
  command: CliCommand | null;
  recsAction?: RecsAction;
  port?: number;
  server?: string;
  token?: string;
  yes: boolean;
  limit?: number;
  verbose: boolean;
  config?: string;
  home?: string;
  existing: boolean;
  help: boolean;
}

const COMMANDS = new Set(["check", "sync", "login", "recs"]);
const RECS_ACTIONS = new Set(["refresh", "serve", "push"]);

export function usage(): string {
  return `Moviesync — fill missing film and TV ratings across Criticker, IMDb, Kinopoisk, Letterboxd, MovieLens and MyShows.

Usage:
  moviesync login                 Open the app's Chrome window and wait until all six sites are logged in
  moviesync check [options]       Read-only: show what would be added
  moviesync sync [options]        Preview, confirm, then add missing ratings
  moviesync recs refresh [options]  Read all six sites and rebuild local recommendations
  moviesync recs serve [options]    Serve the local recommendations web app + JSON API (no Chrome needed)
  moviesync recs push [options]     Upload local recommendations to a hosted account

Recommendations:
  recs refresh writes ratings, feed snapshots and ranked picks to ~/.moviesync/recs.sqlite3.
  recs serve listens only on 127.0.0.1 (default http://127.0.0.1:4310/).
  recs push uploads a sanitized snapshot using MOVIESYNC_RECS_TOKEN (or --token) to
    https://movies.alexjust.xyz (override with --server or MOVIESYNC_RECS_SERVER).

Options:
  --yes               Apply sync without asking for confirmation
  --limit <n>         Apply at most n additions (check and sync)
  --verbose           List every planned addition, or print the recs refresh report
  --config <path>     Config file path (default: config.json)
  --home <path>       Data directory (default: ~/.moviesync)
  --existing          Use your already-open Chrome via the browse extension (no separate login; check, sync and recs refresh)
  --port <n>          Port for recs serve (default: 4310)
  --server <url>      Hosted recs server for recs push (default: https://movies.alexjust.xyz)
  --token <token>     Sync token for recs push (or set MOVIESYNC_RECS_TOKEN)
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
    port?: string;
    server?: string;
    token?: string;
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
        port: { type: "string" },
        server: { type: "string" },
        token: { type: "string" },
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
  const rawCommand = positionals[0];
  let command: CliCommand | null = null;
  let recsAction: RecsAction | undefined;
  if (rawCommand !== undefined) {
    if (!COMMANDS.has(rawCommand))
      throw new UsageError(`Unknown command: ${rawCommand}`);
    command = rawCommand as CliCommand;
    if (command === "recs") {
      if (positionals.length > 2) {
        throw new UsageError(
          `Unexpected argument(s): ${positionals.slice(2).join(" ")}`,
        );
      }
      const rawAction = positionals[1];
      if (rawAction === undefined) {
        if (!help) {
          throw new UsageError(
            "A recs action is required: refresh, serve or push",
          );
        }
      } else if (!RECS_ACTIONS.has(rawAction)) {
        throw new UsageError(`Unknown recs action: ${rawAction}`);
      } else {
        recsAction = rawAction as RecsAction;
      }
    } else if (positionals.length > 1) {
      throw new UsageError(
        `Unexpected argument(s): ${positionals.slice(1).join(" ")}`,
      );
    }
  }
  if (!help && command === null) {
    throw new UsageError("A command is required: check, sync, login or recs");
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
  let port: number | undefined;
  if (values.port !== undefined) {
    if (!/^\d+$/.test(values.port)) {
      throw new UsageError("--port must be an integer between 1 and 65535");
    }
    port = Number(values.port);
    if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
      throw new UsageError("--port must be an integer between 1 and 65535");
    }
  }

  if (values.server !== undefined && values.server.trim() === "") {
    throw new UsageError("--server must not be empty");
  }
  if (values.token !== undefined && values.token.trim() === "") {
    throw new UsageError("--token must not be empty");
  }
  if (
    (values.server !== undefined || values.token !== undefined) &&
    !(command === "recs" && recsAction === "push")
  ) {
    throw new UsageError("--server and --token are only valid with recs push");
  }

  if (command === "recs") {
    if (recsAction === "serve") {
      if (
        yes ||
        limit !== undefined ||
        verbose ||
        values.existing === true ||
        values.config !== undefined
      ) {
        throw new UsageError(
          "--yes, --limit, --verbose, --existing and --config are not valid with recs serve",
        );
      }
    } else if (recsAction === "refresh") {
      if (yes || limit !== undefined || port !== undefined) {
        throw new UsageError(
          "--yes, --limit and --port are not valid with recs refresh",
        );
      }
    } else if (recsAction === "push") {
      if (
        yes ||
        limit !== undefined ||
        verbose ||
        values.existing === true ||
        values.config !== undefined ||
        port !== undefined
      ) {
        throw new UsageError(
          "--yes, --limit, --verbose, --existing, --config and --port are not valid with recs push",
        );
      }
    } else if (port !== undefined) {
      throw new UsageError("--port is only valid with recs serve");
    }
  } else if (port !== undefined) {
    throw new UsageError("--port is only valid with recs serve");
  } else if (command === "sync") {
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
  if (recsAction !== undefined) args.recsAction = recsAction;
  if (port !== undefined) args.port = port;
  if (values.server !== undefined) args.server = values.server;
  if (values.token !== undefined) args.token = values.token;
  if (limit !== undefined) args.limit = limit;
  if (values.config !== undefined) args.config = values.config;
  if (values.home !== undefined) args.home = values.home;
  return args;
}

async function runRecsServe(port: number, home?: string): Promise<number> {
  const paths = resolvePaths({ home });
  const store = new RecsStore(paths.recsDbPath);
  let handle: RecsServerHandle;
  try {
    handle = await startRecsServer({ store, port });
  } catch (error) {
    try {
      store.close();
    } catch {
      // Preserve the startup error.
    }
    throw error;
  }
  console.log(`Moviesync recommendations: ${handle.url}`);
  console.log(`Data: ${paths.recsDbPath}`);
  console.log("Press Ctrl-C to stop.");
  await new Promise<void>((resolve) => {
    let stopping = false;
    const stop = (): void => {
      if (stopping) return;
      stopping = true;
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
      void handle.close().finally(() => resolve());
    };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
  });
  try {
    store.close();
  } catch {
    // Ignore close errors during shutdown.
  }
  return 0;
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
  if (args.command === "recs" && args.recsAction === "serve") {
    try {
      return await runRecsServe(args.port ?? 4310, args.home);
    } catch (error) {
      console.error(
        `Error: ${error instanceof Error ? error.message : String(error)}`,
      );
      return 1;
    }
  }
  if (args.command === "recs" && args.recsAction === "push") {
    try {
      const token = (
        args.token ??
        process.env.MOVIESYNC_RECS_TOKEN ??
        ""
      ).trim();
      if (token === "") {
        throw new UsageError(
          "--token or MOVIESYNC_RECS_TOKEN is required for recs push",
        );
      }
      const envServer = process.env.MOVIESYNC_RECS_SERVER?.trim();
      const server =
        args.server ?? (envServer ? envServer : DEFAULT_RECS_SERVER);
      const paths = resolvePaths({ home: args.home });
      await runRecsPush({
        dbPath: paths.recsDbPath,
        server,
        token,
        write: (line) => console.log(line),
      });
      return 0;
    } catch (error) {
      if (error instanceof UsageError) {
        console.error(`Error: ${error.message}\n\n${usage()}`);
        return 2;
      }
      console.error(
        `Error: ${error instanceof Error ? error.message : String(error)}`,
      );
      return 1;
    }
  }
  if (args.command === "recs" && args.recsAction === undefined) {
    console.error(usage());
    return 2;
  }

  let session: ChromeSession | undefined;
  let store: StateStore | undefined;
  let recsStore: RecsStore | undefined;
  let cleanedUp = false;
  const cleanup = async (): Promise<void> => {
    if (cleanedUp) return;
    cleanedUp = true;
    try {
      recsStore?.close();
    } catch {
      // Ignore close errors during cleanup.
    }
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
    const stateStore = new StateStore(paths.dbPath);
    store = stateStore;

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
      store: stateStore,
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

    let code: number;
    if (args.command === "login") {
      code = await runLogin(ctx);
    } else if (args.command === "check") {
      code = await runCheck(ctx);
    } else if (args.command === "recs") {
      const recs = new RecsStore(paths.recsDbPath);
      recsStore = recs;
      const report = await runRecsRefresh({
        session,
        recs,
        state: stateStore,
        adapters,
        config,
        onProgress: (line) => console.log(line),
        signal: abort.signal,
      });
      if (args.verbose) console.log(JSON.stringify(report, null, 2));
      console.log(
        report.ok
          ? "Recommendations refreshed."
          : `Recommendations refreshed with ${report.failedTasks.length} failed task(s). Previous data was kept for failed tasks.`,
      );
      code = report.ok ? 0 : 1;
    } else {
      code = await runSync(ctx);
    }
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
