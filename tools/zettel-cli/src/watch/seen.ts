import { readdirSync, watch, type FSWatcher } from "node:fs";
import { join } from "node:path";

export interface Feed {
  stop(): void;
}

// Every `.json` under `txns/`, as paths relative to it.
//
// Recursive because slash-prefixed agent ids NEST on disk: `cc/confident-pasteur-d734d6.0-252
// .json` is a file inside a `cc/` directory, not a flat name. A non-recursive listing silently
// ignores every agent whose id carries a prefix — which is every agent seat in this record
// except `julian`.
export const listTxnFiles = (txnsDir: string): string[] => {
  const out: string[] = [];
  const walk = (abs: string, rel: string): void => {
    let entries;
    try {
      entries = readdirSync(abs, { withFileTypes: true });
    } catch {
      return; // a directory that vanished mid-walk is not an error worth stopping the sweep for
    }
    for (const e of entries) {
      const name = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(join(abs, e.name), name);
      else if (e.name.endsWith(".json")) out.push(name);
    }
  };
  walk(txnsDir, "");
  return out;
};

// Reports every txn file that appears AFTER the feed starts, exactly once.
//
// `seen` is supplied by the caller, already seeded from the directory. That seeding is what stops
// a watcher answering years of history on startup, and it is the CALLER's job deliberately: an
// empty set passed in here would look identical to a correctly-seeded one, so putting the
// responsibility at the call site keeps it visible rather than buried.
//
// Two sources, one set. `fs.watch` is the fast path and is unreliable in both directions — it
// fires duplicates (often twice per write) and misses events entirely on some filesystems and
// network mounts. The periodic sweep is the honest floor. Because both go through the same
// `seen` set, a duplicate is a no-op and a miss is merely late; neither needs handling anywhere
// downstream.
export const startFeed = (
  txnsDir: string,
  seen: Set<string>,
  onNew: (file: string) => void,
  opts?: { sweepMs?: number; watch?: boolean; watchFn?: typeof watch },
): Feed => {
  let stopped = false;

  const offer = (file: string): void => {
    if (stopped || seen.has(file)) return;
    seen.add(file);
    onNew(file);
  };

  const sweep = (): void => {
    for (const f of listTxnFiles(txnsDir)) offer(f);
  };

  let watcher: FSWatcher | undefined;
  if (opts?.watch !== false) {
    try {
      watcher = (opts?.watchFn ?? watch)(txnsDir, { recursive: true }, (_event, name) => {
        if (typeof name !== "string" || !name.endsWith(".json")) return;
        offer(name.split("\\").join("/")); // normalise the separator win32 reports
      });
      watcher.on("error", () => {
        watcher?.close();
        watcher = undefined;
      });
    } catch {
      // Recursive watching is unavailable on this platform or filesystem. Not fatal: the sweep
      // alone is a complete implementation of this module's contract, just a slower one.
    }
  }

  // Deliberately NOT unref'd: the feed IS the reason `zettel watch` stays alive. Where
  // recursive fs.watch is unavailable the sweep is the only source at all, so an unref'd
  // interval would let the verb exit immediately having watched nothing. `stop()` clears it,
  // which is how tests still terminate.
  const timer = setInterval(sweep, opts?.sweepMs ?? 2000);

  return {
    stop: (): void => {
      stopped = true;
      clearInterval(timer);
      watcher?.close();
    },
  };
};
