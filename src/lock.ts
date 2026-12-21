import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { SiteError } from "./errors.ts";

export interface RunLock {
  path: string;
  pid: number;
  release(): void;
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function readLockPid(lockPath: string): number | undefined {
  try {
    const parsed = JSON.parse(readFileSync(lockPath, "utf8")) as {
      pid?: unknown;
    };
    if (
      typeof parsed.pid === "number" &&
      Number.isInteger(parsed.pid) &&
      parsed.pid > 0
    ) {
      return parsed.pid;
    }
  } catch {
    // Unreadable or malformed lock is treated as stale.
  }
  return undefined;
}

export function acquireRunLock(home: string): RunLock {
  mkdirSync(home, { recursive: true });
  const lockPath = path.join(home, "sync.lock");
  const payload = JSON.stringify({
    pid: process.pid,
    startedAt: new Date().toISOString(),
  });

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      writeFileSync(lockPath, payload, { flag: "wx", encoding: "utf8" });
      return {
        path: lockPath,
        pid: process.pid,
        release() {
          try {
            const holder = readLockPid(lockPath);
            if (holder === undefined || holder === process.pid)
              rmSync(lockPath, { force: true });
          } catch {
            // Already removed.
          }
        },
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const holder = readLockPid(lockPath);
      if (holder !== undefined && processAlive(holder)) {
        throw new SiteError(
          "rejected",
          `Another moviesync run is active (pid ${holder})`,
        );
      }
      rmSync(lockPath, { force: true });
    }
  }
  throw new SiteError("rejected", "Could not acquire the moviesync run lock");
}
