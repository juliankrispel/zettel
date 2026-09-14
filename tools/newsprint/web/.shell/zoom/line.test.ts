// @vitest-environment jsdom
import { expect, test } from "vitest";
import { mountPageLine, notSavedLine, readOnlyLine } from "./line.ts";

// The page's one line (row 145, zoom-shell spec §3): the only floating element the zoom shell
// permits, and the slot every refusal is said in. Three sentences, one mechanism.

test("read-only: names the seat, that it holds no grant, and who can grant it", () => {
  expect(readOnlyLine("julian", ["cc/perf"])).toBe(
    "You can read this record, not write in it: julian holds no grant here. A member (cc/perf) can grant you.",
  );
});

test("read-only: seats print in full, the first two are named, the rest are an ellipsis", () => {
  expect(readOnlyLine("julian", ["cc/perf", "advisor/claude", "archivist/claude"])).toBe(
    "You can read this record, not write in it: julian holds no grant here. A member (cc/perf, advisor/claude, …) can grant you.",
  );
  expect(readOnlyLine("julian", [])).toBe(
    "You can read this record, not write in it: julian holds no grant here. A member can grant you.",
  );
});

test("not saved: the door's own sentence, then the count", () => {
  expect(notSavedLine("the record server refused this write (403: julian holds no granted key in this record)", 3)).toBe(
    "Not saved: the record server refused this write (403: julian holds no granted key in this record). 3 edits are not in the record.",
  );
  expect(notSavedLine("the record server is not answering", 1)).toBe(
    "Not saved: the record server is not answering. 1 edit is not in the record.",
  );
});

const host = (): HTMLElement => {
  document.body.innerHTML = '<div id="zoom-line" hidden><span id="zoom-line-text"></span><button id="zoom-line-dismiss" type="button">Dismiss</button></div>';
  return document.getElementById("zoom-line")!;
};

test("the line shows what it is told, and Dismiss hides it until it is cleared and said again", () => {
  const el = host();
  const line = mountPageLine(el);
  expect(el.hidden).toBe(true);
  line.say("read-only", "You can read this record, not write in it.");
  expect(el.hidden).toBe(false);
  expect(document.getElementById("zoom-line-text")!.textContent).toBe("You can read this record, not write in it.");
  (document.getElementById("zoom-line-dismiss") as HTMLButtonElement).click();
  expect(el.hidden).toBe(true);
  // Saying the same thing again while dismissed stays quiet (W9: a dismissal is respected)...
  line.say("read-only", "You can read this record, not write in it.");
  expect(el.hidden).toBe(true);
  // ...until the condition is cleared and returns -- the next open of the record.
  line.clear("read-only");
  line.say("read-only", "You can read this record, not write in it.");
  expect(el.hidden).toBe(false);
  line.destroy();
});

test("one line at a time: a refused write outranks the read-only notice, and clearing it falls back", () => {
  const el = host();
  const line = mountPageLine(el);
  line.say("read-only", "read-only words");
  line.say("not-saved", "not saved words");
  expect(document.getElementById("zoom-line-text")!.textContent).toBe("not saved words");
  line.clear("not-saved");
  expect(document.getElementById("zoom-line-text")!.textContent).toBe("read-only words");
  line.clear("read-only");
  expect(el.hidden).toBe(true);
  line.destroy();
});
