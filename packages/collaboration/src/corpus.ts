import { readFileSync } from "node:fs";
import { join } from "node:path";

// The frozen test corpus (row 76). These base.json files are the byte-exact output of
// tools/md-import's importMarkdown at graduation time, vendored so the kernel's gates assert on
// the same documents they always did without importing the importer — md-import is row 77's
// retirement target, and 10 of its 12 consumers were these tests. Regenerating a fixture is a
// deliberate act with a receipt, never a side effect of an import.
export const corpus = (name: string): string =>
  readFileSync(join(import.meta.dirname, "fixtures", `${name}.base.json`), "utf8");
