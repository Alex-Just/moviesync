import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export interface Config {
  critickerUsername: string;
  imdbUserId: string;
  kinopoiskUserId: string;
  letterboxdUsername: string;
  movielensUsername: string;
  myshowsUsername: string;
}

export interface AppPaths {
  projectRoot: string;
  configPath: string;
  home: string;
  profileDir: string;
  dbPath: string;
  recsDbPath: string;
  lockPath: string;
  runtimePath: string;
  chromeLogPath: string;
  chromePath: string;
}

export const DEFAULT_CHROME_PATH =
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const CONFIG_KEYS: (keyof Config)[] = [
  "critickerUsername",
  "imdbUserId",
  "kinopoiskUserId",
  "letterboxdUsername",
  "movielensUsername",
  "myshowsUsername",
];

export function loadConfig(configPath: string): Config {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(configPath, "utf8"));
  } catch (error) {
    throw new Error(
      `Cannot read config ${configPath}: ${(error as Error).message}`,
    );
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Config ${configPath} must be a JSON object`);
  }
  const obj = parsed as Record<string, unknown>;
  for (const key of CONFIG_KEYS) {
    const value = obj[key];
    if (typeof value !== "string" || value.trim() === "") {
      throw new Error(
        `Config ${configPath}: "${key}" must be a non-empty string`,
      );
    }
  }
  if (!/^\d+$/.test(obj.kinopoiskUserId as string)) {
    throw new Error(`Config ${configPath}: "kinopoiskUserId" must be numeric`);
  }
  if (!/^[A-Za-z0-9_.-]+$/.test(obj.critickerUsername as string)) {
    throw new Error(
      `Config ${configPath}: "critickerUsername" has an unexpected format`,
    );
  }
  if (!/^[A-Za-z0-9_.-]+$/.test(obj.imdbUserId as string)) {
    throw new Error(
      `Config ${configPath}: "imdbUserId" has an unexpected format`,
    );
  }
  if (!/^[A-Za-z0-9_.-]+$/.test(obj.letterboxdUsername as string)) {
    throw new Error(
      `Config ${configPath}: "letterboxdUsername" has an unexpected format`,
    );
  }
  if (!/^[A-Za-z0-9_.-]+$/.test(obj.movielensUsername as string)) {
    throw new Error(
      `Config ${configPath}: "movielensUsername" has an unexpected format`,
    );
  }
  if (!/^[A-Za-z0-9_.-]+$/.test(obj.myshowsUsername as string)) {
    throw new Error(
      `Config ${configPath}: "myshowsUsername" has an unexpected format`,
    );
  }
  return {
    critickerUsername: obj.critickerUsername as string,
    imdbUserId: obj.imdbUserId as string,
    kinopoiskUserId: obj.kinopoiskUserId as string,
    letterboxdUsername: obj.letterboxdUsername as string,
    movielensUsername: obj.movielensUsername as string,
    myshowsUsername: obj.myshowsUsername as string,
  };
}

export function resolvePaths(
  overrides: { config?: string; home?: string; env?: NodeJS.ProcessEnv } = {},
): AppPaths {
  const env = overrides.env ?? process.env;
  const projectRoot = path.resolve(import.meta.dirname, "..");
  const configPath = path.resolve(
    overrides.config ??
      env.MOVIESYNC_CONFIG ??
      path.join(projectRoot, "config.json"),
  );
  const home = path.resolve(
    overrides.home ??
      env.MOVIESYNC_HOME ??
      path.join(os.homedir(), ".moviesync"),
  );
  return {
    projectRoot,
    configPath,
    home,
    profileDir: path.join(home, "chrome-profile"),
    dbPath: path.join(home, "state.sqlite3"),
    recsDbPath: path.join(home, "recs.sqlite3"),
    lockPath: path.join(home, "sync.lock"),
    runtimePath: path.join(home, "chrome.json"),
    chromeLogPath: path.join(home, "chrome.log"),
    chromePath: env.MOVIESYNC_CHROME_PATH || DEFAULT_CHROME_PATH,
  };
}
