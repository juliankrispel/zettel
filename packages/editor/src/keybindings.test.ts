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

test("Cmd+Alt+1 -> heading", () => {
  expect(matchHeadingBinding(key({ key: "1", metaKey: true, altKey: true }))).toEqual({ type: "heading" });
});
test("Ctrl+Alt+1 -> heading (Linux/Windows)", () => {
  expect(matchHeadingBinding(key({ key: "1", ctrlKey: true, altKey: true }))).toEqual({ type: "heading" });
});
test("Cmd+Alt+2 -> heading-2", () => {
  expect(matchHeadingBinding(key({ key: "2", metaKey: true, altKey: true }))).toEqual({ type: "heading-2" });
});
test("Cmd+Alt+3 -> heading-3", () => {
  expect(matchHeadingBinding(key({ key: "3", metaKey: true, altKey: true }))).toEqual({ type: "heading-3" });
});
test("Cmd+Alt+0 -> paragraph", () => {
  expect(matchHeadingBinding(key({ key: "0", metaKey: true, altKey: true }))).toEqual({ type: "paragraph" });
});
test("Cmd+1 (no Alt) -> null (does NOT match)", () => {
  expect(matchHeadingBinding(key({ key: "1", metaKey: true }))).toBeNull();
});
test("Cmd+Alt+4 -> null (no h4)", () => {
  expect(matchHeadingBinding(key({ key: "4", metaKey: true, altKey: true }))).toBeNull();
});
test("Cmd+Alt+Shift+1 -> null (shifted variants unclaimed)", () => {
  expect(matchHeadingBinding(key({ key: "1", metaKey: true, altKey: true, shiftKey: true }))).toBeNull();
});
