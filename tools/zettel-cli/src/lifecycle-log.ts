import { closeSync, mkdirSync, openSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import { defaultStateDir } from "./discovery.ts";

const LIFECYCLE_FILE = "lifecycle.jsonl";

export type LifecycleDoor = "watch" | "attend";

export interface LifecycleLogOptions {
  /** Injected in tests; production shares the machine-local directory with server discovery. */
  readonly stateDir?: string;
  readonly mode: "next" | "resident";
  readonly at?: Date;
  readonly pid?: number;
}

export const lifecycleLogPath = (opts?: { readonly stateDir?: string }): string =>
  join(opts?.stateDir ?? defaultStateDir(), LIFECYCLE_FILE);

/**
 * Machine-local invocation evidence, never document provenance. A lifecycle process is presence:
 * it must not write into the append-only record merely so its own adoption can be counted.
 *
 * One O_APPEND write per row keeps concurrent CLI invocations from sharing an offset. Creation is
 * private from its first instant, following discovery.ts's rule for loopback capability state.
 */
export const recordLifecycleInvocation = (door: LifecycleDoor, opts: LifecycleLogOptions): void => {
  const path = lifecycleLogPath(opts);
  mkdirSync(dirname(path), { recursive: true });
  const fd = openSync(path, "a", 0o600);
  try {
    writeSync(fd, `${JSON.stringify({
      at: (opts.at ?? new Date()).toISOString(),
      pid: opts.pid ?? process.pid,
      door,
      mode: opts.mode,
    })}\n`);
  } finally {
    closeSync(fd);
  }
};
