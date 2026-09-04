import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

/**
 * The append-only state of one record: how many transaction files have landed, recursively.
 * Namespaced seats write below `txns/<namespace>/`, so a flat count would serve stale results.
 * File contents are immutable; a count change is therefore the complete invalidation signal.
 */
export const landedStateOf = (dir: string): number => {
  const root = join(dir, "txns");
  if (!existsSync(root)) return -1;
  let count = 0;
  const walk = (at: string): void => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(join(at, entry.name));
      else count++;
    }
  };
  walk(root);
  return count;
};
