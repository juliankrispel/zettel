// @vitest-environment jsdom
//
// A paste of a million characters, its deletion and the deletion's undo, through the mount. Every
// step handles one entry per character, so nothing on the way may pass them as call arguments
// (a spread), which the engine caps at about 10^5.
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, materialize, pid, text } from "@zettel/model";
import type { MountHandle } from "./mount.js";
import { mount } from "@zettel/test-islands/bound";
import { probe } from "./testing.js";

const N = 1_000_000;
const BIG = "x".repeat(N);
const SLOW = 120_000;

let root: HTMLElement;
let handle: MountHandle | undefined;
// An event listener's throw never reaches dispatchEvent's caller: jsdom reports it on the window.
let errors: unknown[];
const onError = (e: ErrorEvent): void => { errors.push(e.error); e.preventDefault(); };

beforeEach(() => {
  root = document.createElement("div");
  document.body.appendChild(root);
  errors = [];
  window.addEventListener("error", onError);
});
afterEach(() => {
  window.removeEventListener("error", onError);
  handle?.destroy();
  handle = undefined;
  root.remove();
});

// The document's text, checked by length and edges: a failed comparison of a million characters
// prints them all.
const expectText = (lead: string, n: number): void => {
  expect(errors.map((e) => (e instanceof Error ? e.stack ?? String(e) : String(e)).split("\n").slice(0, 4).join(" | "))).toEqual([]);
  const s = materialize(handle!.getDoc());
  expect([s.length, s.slice(0, lead.length), s.slice(lead.length).replaceAll("x", "")]).toEqual([lead.length + n, lead, ""]);
};

const fire = (inputType: string, plain?: string): void => {
  const event = new InputEvent("beforeinput", { inputType, cancelable: true, bubbles: true });
  if (plain !== undefined) Object.defineProperty(event, "dataTransfer", { value: { getData: (type: string) => (type === "text/plain" ? plain : "") } });
  root.dispatchEvent(event);
};

// The paragraph's marker is offset 0, so its text runs from 1 to N + 1.
const deleteAll = (): void => {
  probe(handle!).debugWriteSelection({ lo: 1, hi: N + 1 });
  fire("deleteContentBackward");
};

test.fails("a paste of a million characters lands whole", () => {
  handle = mount(root, doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "a")));
  probe(handle).debugWriteSelection({ lo: 2, hi: 2 });
  fire("insertFromPaste", BIG);
  expectText(" a", N);
}, SLOW);

test.fails("deleting a million characters leaves the block empty", () => {
  handle = mount(root, doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), BIG)));
  deleteAll();
  expectText(" ", 0);
}, SLOW);

test.fails("undoing the deletion of a million characters brings them back", () => {
  handle = mount(root, doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), BIG)));
  deleteAll();
  expectText(" ", 0);
  handle.undo();
  expectText(" ", N);
}, SLOW);
