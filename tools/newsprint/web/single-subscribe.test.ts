// tools/newsprint/web/single-subscribe.test.ts
//
// THE SINGLE-SUBSCRIBE GATE (Task 7 addition, from the previous task's re-review). boot.ts's
// `mountConversation` owns the surface's SINGLE `editor.subscribe(...)` repaint pathway -- the
// rail paints from it, and main.ts's Study pane rides that SAME signal via `onRepaint` rather
// than adding a second, independent subscription of its own (see boot.ts's and main.ts's own
// doc comments, and pane-repaint.test.ts's behavioural proof of the wiring). But "there is only
// one" today rests on code consolidation and on comments SAYING so -- neither of which a future
// edit is forced to keep true. A second `editor.subscribe(...)` added anywhere in this surface
// would double-paint, and every existing BEHAVIOURAL test would stay green, because both paths
// would produce the same correct DOM content -- there is nothing a content assertion could catch.
//
// So this gate reads the surface's own source, the same way tools/zettel-cli/test/
// help-examples.test.ts's "the 'no comment surface' claim matches what newsprint actually ships"
// gate does: line comments are stripped first (several files here quote `editor.subscribe(paint)`
// in backticks, in prose, to explain the very rule this test enforces -- those quotations must
// not be miscounted as a second call), and what remains is grepped for the literal method call.
// A stale claim ("boot.ts owns the only subscribe") goes red the day someone adds a second one,
// rather than staying true only by nobody having tried yet.
import { test, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const WEB_DIR = dirname(fileURLToPath(import.meta.url));

// Strip full-line comments (// ..., and lines that are/start a block comment) before scanning --
// mirrors help-examples.test.ts's own strip, which is proven against this exact directory
// already (its "no comment surface" gate reads these same files this way).
//
// DELIBERATE LIMITATION (round-1 review, Minor): this strips only WHOLE comment lines, not a
// trailing `// ...` after real code on the same line (`code(); // .subscribe(` would be
// double-counted today). Not fixed, on purpose: a same-line strip (`.replace(/\/\/.*$/gm, "")`)
// would also truncate any string literal containing `//` -- and this exact directory has one,
// main.ts's `BUTLER` default `"http://127.0.0.1:4321"`, which a naive strip would cut down to
// `"http:`, silently corrupting the source this gate reads without ever touching disk. No
// `.subscribe(` call in this codebase currently sits after a trailing same-line comment, so the
// cheap, safe strip is the right trade today. If one ever does, this gate will OVER-count (fail
// closed, not open) rather than silently miscount -- the failure mode a maintainer would still
// have to look at, not one that hides a second subscription.
const stripComments = (src: string): string => src.replace(/^\s*(\/\/|\*|\/\*).*$/gm, "");

test("exactly one `.subscribe(` call across newsprint's own non-test source", () => {
  const files = readdirSync(WEB_DIR, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith(".ts") && !e.name.endsWith(".test.ts"))
    .map((e) => e.name);
  // A sanity floor on the fixture itself: if this ever reads zero files, it is watching nothing,
  // and a gate that always passes because it never runs is worse than no gate.
  expect(files.length, `expected to find newsprint's .ts sources in ${WEB_DIR}`).toBeGreaterThan(0);

  const perFile = new Map<string, number>();
  for (const name of files) {
    const code = stripComments(readFileSync(join(WEB_DIR, name), "utf8"));
    const n = (code.match(/\.subscribe\(/g) ?? []).length;
    if (n > 0) perFile.set(name, n);
  }
  const total = [...perFile.values()].reduce((a, b) => a + b, 0);

  expect(
    total,
    `expected exactly one .subscribe( call across ${WEB_DIR}'s non-test source; found ${total} ` +
      `(${[...perFile.entries()].map(([f, n]) => `${f}: ${n}`).join(", ") || "none"}). Two ` +
      "independent editor.subscribe(...) calls repaint overlapping DOM and one of them quietly " +
      "loses -- see boot.ts's own onRepaint doc comment.",
  ).toBe(1);
  expect([...perFile.keys()], "the one call must live in boot.ts, which owns the repaint pathway").toEqual(["boot.ts"]);
});
