// write-selection.gate.test.ts -- the textual gate for defect A's write seam, in the style of
// packages/editor-core/src/txn-loop.purity.test.ts.
//
// WHY a grep gate and not just the behavioural test: `addRange` is the familiar API, and the
// behavioural round-trip test would still pass if someone reintroduced it on a path the test
// does not happen to drive. This fails the moment the normalizing call comes back to the one
// function whose whole job is to NOT normalize.
//
// SCOPED TO writeSelection's BODY, not the file. `writeCaret` legitimately keeps
// createRange + addRange -- a collapsed caret has no direction, so normalization is a no-op
// there. A file-wide ban would indict innocent code, and a gate that cannot distinguish guilt
// from innocence teaches readers to ignore it.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect } from "vitest";

const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "mount.ts"), "utf8");

const writeSelectionBody = (): string => {
  const start = source.indexOf("const writeSelection = (sel: Sel): void => {");
  expect(start, "writeSelection not found -- the gate is anchored on a name that moved").toBeGreaterThan(-1);
  // Brace-match from the arrow's opening brace so the body is bounded exactly, not by a guess
  // at how many lines it spans.
  let depth = 0;
  for (let i = source.indexOf("{", start); i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}" && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error("unbalanced braces in writeSelection");
};

// Strip comments before matching, same discipline as txn-loop.purity.test.ts's stripComments
// (there, for import specifiers; here, for call identifiers). writeSelection's own body
// legitimately NAMES `addRange` in the prose explaining why it must not be called -- a raw scan
// would make that explanatory comment itself trip the gate it is describing. Code, not commentary,
// is what this gate polices.
//
// KNOWN LIMITATION (stated, not fixed -- final review, Minor 5): this is a regex, not a lexer.
// It does not understand string literals, so a `//` or `/* */` sequence INSIDE a string would be
// treated as the start of a comment and everything after it on that line dropped. Verified
// non-exploitable against the current tree -- `mount.ts` contains no `//` inside any string
// literal -- and the failure direction is toward stripping too much (a false PASS), so if that
// ever changes, this gate weakens quietly. A real tokenizer is the fix if it ever matters; the
// cheap check is to grep `mount.ts` for `//` inside quotes before trusting a green run here.
const stripComments = (src: string): string => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");

test("writeSelection never calls addRange -- it must preserve direction", () => {
  expect(stripComments(writeSelectionBody())).not.toMatch(/\baddRange\b/);
});

test("writeSelection calls setBaseAndExtent -- the gate proves it observes the right thing", () => {
  expect(stripComments(writeSelectionBody())).toMatch(/\bsetBaseAndExtent\b/);
});

test("writeCaret is NOT indicted by this gate -- its addRange is legitimate", () => {
  expect(source).toMatch(/const writeCaret[\s\S]{0,600}?addRange/);
});
