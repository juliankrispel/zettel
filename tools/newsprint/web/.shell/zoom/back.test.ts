// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { backLabel, mountBack } from "./back.ts";

let host: HTMLElement;
afterEach(() => { host?.remove(); });

const setup = () => {
  host = document.body.appendChild(document.createElement("div"));
  const up = vi.fn();
  const back = mountBack({ host, up });
  return { back, up };
};

/*
 * THE LEVEL 3 CASE IS THE ONE THAT DECIDES THIS FUNCTION.
 *
 * With one trail segment, "the parent" and "the record" are the same string, so a rule that took
 * the FIRST segment of the crumb would pass every Level 1 and Level 2 fixture and still name the
 * wrong place from a branch -- "← Insulin" where the board says "← peptide hormone". The
 * two-segment row is what tells the two readings apart, which is why it is here and not left to
 * a browser scene.
 */
test("the way back names the crumb's parent, and there is none at the document", () => {
  // Level 0: the record is the whole crumb, so there is nothing above it.
  expect(backLabel("Insulin", [])).toBeNull();
  // Levels 1 and 2: the parent is the record.
  expect(backLabel("Insulin", ["peptide hormone"])).toBe("Insulin");
  // Level 3: the parent is the conversation, NOT the record.
  expect(backLabel("Insulin", ["peptide hormone", "archivist, 3h ago"])).toBe("peptide hormone");
  // Deeper still -- the rule is positional, so it keeps working without a case per level.
  expect(backLabel("Insulin", ["a", "b", "c"])).toBe("b");
});

// The record's name is empty for the moment between this page painting and `onRecordMounted`
// landing. "←  esc" with a hole where the destination goes is not a destination.
test("an unnamed record is no destination at all", () => {
  expect(backLabel("", ["peptide hormone"])).toBeNull();
});

test("it discloses the crumb parent at Levels 2 and 3, prints only arrow and key, and hides at Level 0", () => {
  const { back } = setup();
  expect(host.hidden, "nothing is shown before a label arrives").toBe(true);

  back.render(backLabel("Insulin", ["peptide hormone"]));
  expect(host.hidden).toBe(false);
  const button = host.querySelector<HTMLButtonElement>("button.zoom-back")!;
  // A REAL BUTTON. This is the only pointer route out of a level; a <span> with a click handler is
  // reachable by no keyboard at all.
  expect(button.tagName).toBe("BUTTON");
  expect(button.querySelector(".zoom-back-label")).toBeNull();
  expect(button.querySelector("[role=tooltip]")!.textContent).toBe("Back to Insulin");
  expect(button.getAttribute("aria-labelledby")).toBe(button.querySelector("[role=tooltip]")!.id);
  // The key, in the element that means "a key you press".
  expect(button.querySelector("kbd.zoom-back-key")!.textContent).toBe("esc");
  // The destination is the accessible name too -- "Back" alone answers the wrong half.
  expect(button.getAttribute("aria-label")).toBe("Back to Insulin");
  // ...and the arrow and the key are decoration, not part of that name.
  expect(button.querySelector(".zoom-back-arrow")!.getAttribute("aria-hidden")).toBe("true");
  expect(button.querySelector(".zoom-back-key")!.getAttribute("aria-hidden")).toBe("true");

  back.render(backLabel("Insulin", ["peptide hormone", "archivist, 3h ago"]));
  expect(button.querySelector("[role=tooltip]")!.textContent).toBe("Back to peptide hormone");
  expect(button.getAttribute("aria-label")).toBe("Back to peptide hormone");

  back.render(null);
  expect(host.hidden, "Level 0: `up()` returns false, so there is no door to draw").toBe(true);
});

// ONE ACT, NOT TWO (board 2B8-0). The control is handed `router.up` and calls it; it does not
// compute a destination of its own, which is the only way it can be guaranteed to agree with
// Escape. Asserting the call COUNT is what makes that decisive -- a control that also navigated
// by some second route would still call `up` once.
test("activating it is the router's own climb, once", () => {
  const { back, up } = setup();
  back.render("Insulin");
  host.querySelector<HTMLButtonElement>("button.zoom-back")!.click();
  expect(up).toHaveBeenCalledTimes(1);
});

test("destroy empties the host and stops listening", () => {
  const { back, up } = setup();
  back.render("Insulin");
  const button = host.querySelector<HTMLButtonElement>("button.zoom-back")!;
  back.destroy();
  expect(host.children).toHaveLength(0);
  button.click();
  expect(up).not.toHaveBeenCalled();
});
