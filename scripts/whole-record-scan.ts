import { globSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

/**
 * THE BANNED NAMES: reads whose cost is the whole record, refused on the keypress-reachable layer.
 *
 *   store.runs()   -- every run, tombstones included; O(record), store.ts's own header
 *   store.chunks() -- O(chunks); banned beside runs() so a rename is not an escape
 *   x.markOps      -- the whole mark log; O(mark log)
 *
 * `markOps` is banned as a READ OF THE RECORD'S MARK LOG -- `x.markOps`, with a receiver. It is
 * NOT banned as a local identifier: `const markOps: MarkChange[] = ...` and `markOps.push(...)`
 * BUILD a transaction and are writes. Optional chaining (`doc?.markOps`) is a read like `.`.
 */
export const BANNED = {
  "store.runs()": /(?:\.|\?\.)store(?:\.|\?\.)runs\(\)/g,
  "store.chunks()": /(?:\.|\?\.)store(?:\.|\?\.)chunks\(\)/g,
  "doc.markOps": /[A-Za-z_$][\w$]*(?:\.|\?\.)markOps\b/g,
} as const;

export type BannedName = keyof typeof BANNED;
export const BANNED_NAMES = Object.keys(BANNED) as readonly BannedName[];

/**
 * The fence is DIRECTORIES, not a file list: a file list cannot fence a file that does not exist
 * yet. `packages/projection/src` is outside it: the projection reads the whole record by design.
 * A new keypress-reachable directory must be added here when it is created.
 */
export const FENCED_DIRS = [
  "packages/view-dom/src",
  "packages/editor/src",
] as const;

/**
 * A regex, not a lexer: string literals are not parsed, so a banned name's text inside an ordinary
 * string counts as a call site (a false positive, which reds loudly). A `//` preceded by `:` is a
 * URL scheme, not a comment, so a call site after `https://` on the same line is still counted.
 */
export const stripComments = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(?<!:)\/\/[^\n]*/g, "");

export interface ScanRow {
  readonly file: string;
  readonly callee: BannedName;
  readonly count: number;
}

export const scanFence = (repoRoot: string): ScanRow[] => {
  const rows: ScanRow[] = [];
  for (const dir of FENCED_DIRS) {
    const files = globSync(join(repoRoot, dir, "**", "*.{ts,tsx}")).sort();
    for (const abs of files) {
      if (abs.endsWith(".test.ts") || abs.endsWith(".test.tsx")) continue;
      const src = stripComments(readFileSync(abs, "utf8"));
      const file = relative(repoRoot, abs).split(sep).join("/");
      for (const name of BANNED_NAMES) {
        const count = src.match(new RegExp(BANNED[name].source, "g"))?.length ?? 0;
        if (count > 0) rows.push({ file, callee: name, count });
      }
    }
  }
  return rows.sort((a, b) => a.file.localeCompare(b.file) || a.callee.localeCompare(b.callee));
};
