import { test, expect } from "vitest";
import { matchHeadingBinding } from "./keybindings.js";

// A minimal KeyboardEvent-shaped stand-in; only the fields matchHeadingBinding reads.
const key = (opts: { key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; shiftKey?: boolean }) =>
  ({
    key: opts.key,
    ctrlKey: !!opts.ctrlKey,
    metaKey: !!opts.metaKey,
    altKey: !!opts.altKey,
    shiftKey: !!opts.shiftKey,
  } as unknown as KeyboardEvent);

// The surface's block-feature set. A document surface has every heading; a reply surface has
// none (tools/newsprint/web/surfaces.ts's REPLY_FEATURES), which is the case this parameter
// exists for.
const ALL = new Set(["heading", "heading-2", "heading-3", "list", "blockquote", "code-block"]);
const NO_HEADINGS = new Set(["list", "blockquote", "code-block"]);

test("Cmd+Alt+1 -> heading", () => {
  expect(matchHeadingBinding(key({ key: "1", metaKey: true, altKey: true }), ALL)).toEqual({ type: "heading" });
});
test("Ctrl+Alt+1 -> heading (Linux/Windows)", () => {
  expect(matchHeadingBinding(key({ key: "1", ctrlKey: true, altKey: true }), ALL)).toEqual({ type: "heading" });
});
test("Cmd+Alt+2 -> heading-2", () => {
  expect(matchHeadingBinding(key({ key: "2", metaKey: true, altKey: true }), ALL)).toEqual({ type: "heading-2" });
});
test("Cmd+Alt+3 -> heading-3", () => {
  expect(matchHeadingBinding(key({ key: "3", metaKey: true, altKey: true }), ALL)).toEqual({ type: "heading-3" });
});
test("Cmd+Alt+0 -> paragraph", () => {
  expect(matchHeadingBinding(key({ key: "0", metaKey: true, altKey: true }), ALL)).toEqual({ type: "paragraph" });
});
test("Cmd+1 (no Alt) -> null (does NOT match)", () => {
  expect(matchHeadingBinding(key({ key: "1", metaKey: true }), ALL)).toBeNull();
});
test("Cmd+Alt+4 -> null (no h4)", () => {
  expect(matchHeadingBinding(key({ key: "4", metaKey: true, altKey: true }), ALL)).toBeNull();
});
test("Cmd+Alt+Shift+1 -> null (shifted variants unclaimed)", () => {
  expect(matchHeadingBinding(key({ key: "1", metaKey: true, altKey: true, shiftKey: true }), ALL)).toBeNull();
});

// ---- the surface's vocabulary decides, not the keyboard ---------------------------------

test("a surface without headings gets null for all three heading chords", () => {
  expect(matchHeadingBinding(key({ key: "1", metaKey: true, altKey: true }), NO_HEADINGS)).toBeNull();
  expect(matchHeadingBinding(key({ key: "2", metaKey: true, altKey: true }), NO_HEADINGS)).toBeNull();
  expect(matchHeadingBinding(key({ key: "3", metaKey: true, altKey: true }), NO_HEADINGS)).toBeNull();
});

// Paragraph is the ground state, not a grant: it is how a block gets turned BACK into
// ordinary prose, so it survives wherever any block feature does. A reply that can make a
// list but cannot unmake it would be a trap.
test("Cmd+Alt+0 survives on a surface with no headings, because paragraph is not a heading", () => {
  expect(matchHeadingBinding(key({ key: "0", metaKey: true, altKey: true }), NO_HEADINGS))
    .toEqual({ type: "paragraph" });
});

test("a surface with no block features at all gets nothing, not even paragraph", () => {
  const none = new Set<string>();
  expect(matchHeadingBinding(key({ key: "0", metaKey: true, altKey: true }), none)).toBeNull();
  expect(matchHeadingBinding(key({ key: "1", metaKey: true, altKey: true }), none)).toBeNull();
});

// A heading level granted individually is honoured individually -- the set is read per level,
// not collapsed to "has any heading".
test("only the granted heading levels match", () => {
  const onlyH3 = new Set(["heading-3"]);
  expect(matchHeadingBinding(key({ key: "1", metaKey: true, altKey: true }), onlyH3)).toBeNull();
  expect(matchHeadingBinding(key({ key: "2", metaKey: true, altKey: true }), onlyH3)).toBeNull();
  expect(matchHeadingBinding(key({ key: "3", metaKey: true, altKey: true }), onlyH3)).toEqual({ type: "heading-3" });
});
