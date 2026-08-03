import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

// The two-butlers guard. A durable, filesystem-resident claim on a doc directory — one live
// butler per directory, enforced by a lock FILE rather than an in-memory registry, because the
// two butlers this guards against are two SEPARATE PROCESSES (a stale one nobody noticed, plus
// a fresh `zettel edit`) with no shared memory to arbitrate between them. The file lives directly
// in the doc directory, next to `base.json`, never inside `txns/` — it is process housekeeping,
// not document content, and `listTxnFiles` in server.ts only ever walks `txns/`, so this can
// never be mistaken for a transaction or reach a reader of the record.
//
// Incident: two `zettel edit` invocations against the same record, on two different ports (the
// requested port was free both times — nothing here ever collided with an already-bound port),
// each with its own butler quietly relaying writes. Two processes serving the same directory is
// a split brain: whichever browser tab happened to be pointed at which port saw only half the
// writes. Port collision was never the failure mode; the SAME DIRECTORY served twice was.

export interface ButlerLockInfo {
  readonly pid: number;
  readonly port: number;
  readonly startedAt: number;
}

const LOCK_FILENAME = ".butler.lock";

export const butlerLockPath = (docDir: string): string => join(resolve(docDir), LOCK_FILENAME);

// A pid is alive if signalling it with 0 doesn't throw ESRCH. EPERM means it exists but is
// owned by someone else — still alive, from this check's point of view.
const isProcessAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
};

// Malformed or unreadable lock content is treated as "no lock", not an error: a lock file has
// no reader but this one, so the only way it gets corrupted is a half-written crash, and a
// crash is exactly the case a stale-lock reclaim already has to handle.
export const readButlerLock = (docDir: string): ButlerLockInfo | null => {
  const path = butlerLockPath(docDir);
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<ButlerLockInfo>;
    if (
      typeof parsed.pid !== "number" ||
      typeof parsed.port !== "number" ||
      typeof parsed.startedAt !== "number"
    ) return null;
    return { pid: parsed.pid, port: parsed.port, startedAt: parsed.startedAt };
  } catch {
    return null;
  }
};

// The lock as it matters to a caller deciding whether to start or reuse: present AND naming a
// pid that is still running. A lock naming a dead pid (killed -9, crashed, machine rebooted
// without a clean shutdown) is stale — it must never block a fresh butler forever, or one
// abnormal exit would brick the record until a human found and deleted a file they don't know
// exists.
export const liveButlerLock = (docDir: string): ButlerLockInfo | null => {
  const lock = readButlerLock(docDir);
  if (lock === null) return null;
  return isProcessAlive(lock.pid) ? lock : null;
};

export type ButlerLockClaim =
  | { readonly ok: true; readonly release: () => void; readonly updatePort: (port: number) => void }
  | { readonly ok: false; readonly existing: ButlerLockInfo };

// Claim `docDir` for THIS process. Refuses (does not throw — a discriminated result, the same
// shape `ClaimResult`-style code elsewhere in this repo uses for "loud, not exceptional")
// when a live butler already holds it. Reclaims silently over a stale lock: a dead pid is not
// a conflict, it is housekeeping the previous process didn't get to finish.
//
// The write is `wx` (fail if it exists) so two processes racing to claim an EMPTY slot cannot
// both succeed — the loser's `wx` throws EEXIST, and it re-reads what actually won. One retry
// after reclaiming a confirmed-stale lock is enough for a local, single-operator tool; a second
// collision in that narrow window is not a case this guard needs to survive, and treating it as
// unclaimable is the safe failure (a human is told to try again, not silently overwritten).
export const claimButlerLock = (docDir: string, requestedPort: number): ButlerLockClaim => {
  const dir = resolve(docDir);
  mkdirSync(dir, { recursive: true });
  const path = butlerLockPath(dir);

  const tryWrite = (): ButlerLockClaim | null => {
    const info: ButlerLockInfo = { pid: process.pid, port: requestedPort, startedAt: Date.now() };
    try {
      writeFileSync(path, JSON.stringify(info), { flag: "wx" });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      return null;
    }
    let released = false;
    const release = (): void => {
      if (released) return;
      released = true;
      try {
        const onDisk = readButlerLock(dir);
        if (onDisk !== null && onDisk.pid === process.pid) unlinkSync(path);
      } catch {
        /* best effort — a lock file missing on exit is not itself an error */
      }
    };
    const updatePort = (port: number): void => {
      if (released) return;
      try {
        writeFileSync(path, JSON.stringify({ ...info, port }));
      } catch {
        /* best effort — the lock still names the right pid even if the port field is stale */
      }
    };
    return { ok: true, release, updatePort };
  };

  const first = tryWrite();
  if (first !== null) return first;

  // Someone else's file is already there. Live → refuse and report it; stale → reclaim it
  // (unlink, then one retry) rather than treat a dead process's leftovers as a lock forever.
  const existing = liveButlerLock(dir);
  if (existing !== null) return { ok: false, existing };
  try {
    unlinkSync(path);
  } catch {
    /* it may already be gone (the process that owned it cleaned up between our two reads) */
  }
  const second = tryWrite();
  if (second !== null) return second;

  // Lost a genuine race against another claimant in the narrow reclaim window. Report whatever
  // is there now rather than retry indefinitely — the caller (a human, or `zettel edit` on
  // their behalf) can just try again.
  const afterRetry = readButlerLock(dir);
  return {
    ok: false,
    existing: afterRetry ?? { pid: process.pid, port: requestedPort, startedAt: Date.now() },
  };
};
