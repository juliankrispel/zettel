import { readFileSync } from "node:fs";
import { join } from "node:path";

// The frozen test corpus. These base.json files are the byte-exact output of tools/md-import's
// importMarkdown, vendored by row 76 so the kernel's gates assert on the same documents they
// always did without importing the importer, and completed by row 77 (`rich`), which then deleted
// it. Regenerating a fixture is a deliberate act with a receipt, never a side effect of an import
// — and nothing in this repository can do it any more: the importer is gone and no maintained
// door produces the same bytes (see corpus.test.ts's header for the four axes of divergence).
//
// `first-principles.md` and `rich.md` sit beside their `.base.json` as PROVENANCE — the markdown
// those two documents were imported from, verified byte-for-byte on 2026-08-28 before the
// importer was deleted. They are read by nothing. Keep them: they are the only record of what the
// frozen JSON means.
export const corpus = (name: string): string =>
  readFileSync(join(import.meta.dirname, "fixtures", `${name}.base.json`), "utf8");
