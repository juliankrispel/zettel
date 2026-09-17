import { randomUUID } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { dirname, extname, resolve } from "node:path";
import type { ServedRecord } from "./server.ts";

/** The desktop moves the folder. The host holds its writers until that move is reconciled.
 * No timeout: resuming while the desktop can still move would reopen the write race. */
export const recordMove = (opts: {
  lookup(path: string): { record: ServedRecord; recordId: string | null };
  pauseRuntime(path: string): Promise<(path: string) => void>;
  rekey(source: string, destination: string, record: ServedRecord): void;
}) => {
  let held: { source: string; destination: string; token: string; dev: number; ino: number;
    record: ServedRecord; resume?: (path: string) => void } | null = null;
  let finished: { token: string; path: string } | null = null;
  return {
    busy: () => held !== null,
    holds: (path: string) => held?.source === path || held?.destination === path,
    async prepare(source: unknown, destination: unknown, recordId: unknown) {
      if (held !== null) throw new Error("A folder move is still being completed. Reopen Colophon if it cannot finish.");
      if (typeof source !== "string" || typeof destination !== "string" || typeof recordId !== "string"
        || resolve(destination) !== destination || dirname(source) !== dirname(destination)
        || source === destination || extname(destination) !== ".zettel" || realpathSync(source) !== source) {
        throw new Error("A rename must name this record and a new folder beside it.");
      }
      const { record, recordId: actualId } = opts.lookup(source);
      if (!actualId || actualId !== recordId) throw new Error("The record changed. Open Rename again.");
      const stat = lstatSync(source);
      if (!stat.isDirectory()) throw new Error("The record is no longer a directory.");
      const move = { source, destination, record, dev: stat.dev, ino: stat.ino, token: randomUUID(),
        resume: undefined as ((path: string) => void) | undefined };
      held = move;
      try {
        move.resume = await opts.pauseRuntime(source);
        record.pause();
        return { token: move.token };
      } catch (error) { held = null; throw error; }
    },
    finish(token: unknown) {
      if (typeof token !== "string") throw new Error("A folder move needs its receipt.");
      if (finished?.token === token) return finished;
      if (held === null || held.token !== token || !held.resume) throw new Error("This folder move is not ready to finish.");
      const move = held;
      const matches = (path: string) => {
        try {
          const stat = lstatSync(path);
          return stat.isDirectory() && stat.dev === move.dev && stat.ino === move.ino;
        } catch { return false; }
      };
      const path = matches(move.destination) ? move.destination : matches(move.source) ? move.source : null;
      if (path === null) throw new Error("The folder changed during Rename. Reopen Colophon before editing.");
      move.record.relocate(path);
      opts.rekey(move.source, path, move.record);
      move.resume!(path);
      held = null;
      finished = { token, path };
      return finished;
    },
  };
};
