import { globSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

/**
 * THE BANNED NAMES, each admitted by a RECEIPTED cost class -- never by anyone's sense of
 * "record-wide" (spec D1). A fifth name needs a citation, not a discussion.
 *
 *   store.runs()        -- the door `Reading` structurally lacks; O(record), store.ts's own header
 *   store.chunks()      -- O(chunks); banned beside runs() so a rename is not an escape
 *   x.markOps           -- O(mark log); audit rows 1 and 8
 *   effectiveBlockTypes -- O(record) fold; audit row 2 states the cost class
 *
 * `markOps` is banned as a READ OF THE RECORD'S MARK LOG -- `x.markOps`, with a receiver. It is
 * NOT banned as a local identifier: `const markOps: MarkChange[] = ...` and `markOps.push(...)`
 * BUILD a transaction and are writes. An earlier count that missed this over-reported
 * comments.ts by two sites; Task 5 pins that distinction with those exact lines.
 *
 * Patterns include optional-chaining access (`?.`) alongside regular property access (`.`) to
 * close an enforcement gap: `doc?.markOps` is a read of the mark log just like `doc.markOps`,
 * and both must be banned. The receiver requirement on markOps ensures bare writes like
 * `const markOps: MarkChange[] = ...` and `markOps.push(...)` are not caught.
 */
export const BANNED = {
  "store.runs()": /(?:\.|\?\.)store(?:\.|\?\.)runs\(\)/g,
  "store.chunks()": /(?:\.|\?\.)store(?:\.|\?\.)chunks\(\)/g,
  "doc.markOps": /[A-Za-z_$][\w$]*(?:\.|\?\.)markOps\b/g,
  effectiveBlockTypes: /\beffectiveBlockTypes\b/g,
} as const;

export type BannedName = keyof typeof BANNED;
export const BANNED_NAMES = Object.keys(BANNED) as readonly BannedName[];

/**
 * The fence is DIRECTORIES, not a file list (spec D2). A curated file list cannot fence a file
 * that does not exist yet, and "new offenders unwritable" is the whole point.
 *
 * `packages/projection/src` is EXCLUDED and the exclusion has an owner: row 10 / `projectBase`
 * belongs to its own milestone. A named edge is a deferral; an unnamed one is a hole.
 *
 * KNOWN HOLE, stated: this cannot see a NEW DIRECTORY. The first future arrival is named rather
 * than left as an abstract duty -- the WORKSPACE-SHELF slice will create read-side surface code,
 * and that directory joins this list AT BIRTH.
 */
export const FENCED_DIRS = [
  "packages/view-dom/src",
  "packages/editor/src",
  "packages/marginalia/src",
  "tools/newsprint/web",
] as const;

/**
 * Same discipline as sel-rebuilders.scan.gate.test.ts. KNOWN LIMITATION, stated not fixed: this
 * is a regex, not a lexer. A `//` inside a string literal would be treated as a comment start and
 * the rest of the line dropped. The failure direction is toward stripping too much -- a false
 * PASS -- so if that ever changes, this gate weakens quietly.
 */
export const stripComments = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");

export interface ScanRow {
  readonly file: string;
  readonly callee: BannedName;
  readonly count: number;
}

export const scanFence = (repoRoot: string): ScanRow[] => {
  const rows: ScanRow[] = [];
  for (const dir of FENCED_DIRS) {
    const files = globSync(join(repoRoot, dir, "**", "*.ts")).sort();
    for (const abs of files) {
      if (abs.endsWith(".test.ts")) continue;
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
