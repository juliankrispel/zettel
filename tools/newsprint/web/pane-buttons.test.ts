// @vitest-environment jsdom
//
// THE THREE PANE BUTTONS. One per root, and they TOGGLE: a lit button means "showing", and
// pressing it again means "done".
//
// GATE 4 lives here: the Comments button is absent when the document has no comments, and appears
// without a reload when the first one arrives. A control for a set that is empty is a control
// that teaches people it does nothing -- and once someone has learned that about one button they
// stop trusting the row.
import { afterEach, describe, expect, test } from "vitest";
import { renderPaneButtons, type PaneButtonsState, renderArrival } from "./pane-buttons.tsx";

afterEach(() => {
  document.body.replaceChildren();
});

const paint = (over: Partial<PaneButtonsState> = {}, onOpen = (_r: string) => {}) => {
  const host = document.createElement("div");
  document.body.append(host);
  renderPaneButtons(host, {
    root: over.root ?? null,
    hasComments: over.hasComments ?? true,
    unreadMentions: over.unreadMentions ?? 0,
    unseenChanges: over.unseenChanges ?? false,
    waitingOnYou: over.waitingOnYou ?? 0,
  }, { onOpenRoot: onOpen as never });
  return host;
};

const buttons = (host: HTMLElement) =>
  [...host.querySelectorAll<HTMLElement>("[data-pane-button]")].map((el) => el.dataset["paneButton"]);

describe("GATE 4: a button for an empty set is not a button", () => {
  test("the Comments button is absent when the document has no comments", () => {
    expect(buttons(paint({ hasComments: false }))).toEqual(["changes", "notifications"]);
  });

  test("it appears on the next paint when the first comment arrives -- no reload", () => {
    const host = paint({ hasComments: false });
    // The SAME host, repainted, which is what an arriving transaction does. A fixture that built
    // a second host would prove only that the component can render a button, never that a live
    // page grows one.
    renderPaneButtons(host, {
      root: null, hasComments: true, unreadMentions: 0, unseenChanges: false, waitingOnYou: 0,
    }, { onOpenRoot: () => {} });
    expect(buttons(host)).toEqual(["changes", "comments", "notifications"]);
    expect(host.querySelectorAll("[data-pane-button='comments']")).toHaveLength(1);
  });

  test("Changes and Notifications are never conditional", () => {
    // Both answer questions about a document that has none of the thing in question: "what
    // happened here" and "what is owed to me" are askable of an empty record, and the answer
    // "nothing" is information. "Which threads?" of a record with no threads is not.
    expect(buttons(paint({ hasComments: false, unreadMentions: 0, unseenChanges: false })))
      .toEqual(["changes", "notifications"]);
  });
});

describe("the buttons say what they are", () => {
  test("each names its root, and the current one is pressed -- exactly one", () => {
    const host = paint({ root: "comments" });
    const pressed = [...host.querySelectorAll("[aria-pressed='true']")];
    expect(pressed).toHaveLength(1);
    expect((pressed[0] as HTMLElement).dataset["paneButton"]).toBe("comments");
    expect(host.querySelector("[data-pane-button='changes']")?.getAttribute("aria-label"))
      .toBe("Changes");
  });

  test("with the pane closed nothing is pressed", () => {
    expect(paint({ root: null }).querySelectorAll("[aria-pressed='true']")).toHaveLength(0);
  });

  test("pressing one asks for that root, by name", () => {
    const asked: string[] = [];
    const host = paint({ root: null }, (r) => asked.push(r));
    host.querySelector<HTMLButtonElement>("[data-pane-button='notifications']")!.click();
    expect(asked).toEqual(["notifications"]);
  });
});

describe("two badges, two meanings", () => {
  test("Notifications counts obligations; Changes carries a dot and never a number", () => {
    // The rule the bell already held, carried onto the buttons: a count beside a count invites
    // the reader to compare two things that measure differently. Mentions are owed to you and are
    // countable; "something happened" is not a quantity worth ranking.
    const host = paint({ unreadMentions: 2, unseenChanges: true });
    expect(host.querySelector("[data-pane-button='notifications']")?.textContent).toContain("2");
    expect(host.querySelector("[data-pane-button='notifications']")?.getAttribute("aria-label"))
      .toBe("attention: 2 mentions of you");

    const changes = host.querySelector<HTMLElement>("[data-pane-button='changes']")!;
    expect(changes.dataset["unseen"]).toBe("");
    expect(changes.textContent).not.toMatch(/\d/);
    // CARRIED from the glyph this button replaced, where it was learned the hard way: the fact
    // rides in the LABEL as well as in the CSS dot, because a pseudo-element is invisible to
    // assistive technology and a reader who cannot see it would never be told.
    expect(changes.getAttribute("aria-label")).toBe("Changes — unseen changes");
  });

  test("nothing owed and nothing unseen shows neither badge", () => {
    const host = paint({ unreadMentions: 0, unseenChanges: false });
    const changes = host.querySelector<HTMLElement>("[data-pane-button='changes']")!;
    expect(changes.dataset["unseen"]).toBeUndefined();
    // ...and the label says nothing either. History the reader has already read paints no dot.
    expect(changes.getAttribute("aria-label")).toBe("Changes");
    expect(host.querySelector(".pane-button-badge")).toBeNull();
    expect(host.querySelector("[data-pane-button='notifications']")?.getAttribute("aria-label"))
      .toBe("attention: nothing for you");
  });
});

// ---- the arrival line -------------------------------------------------------------------------
//
// What a long-lived record has to answer in the first five seconds is "what do I owe this?". A dot
// on a button cannot say a number, nor say what the number is about, so this says it in words.
//
// IT NO LONGER LIVES IN THE BUTTON ROW, which is why it has a host of its own here. Rendered
// among the pane buttons it put a sentence about the RECORD at the far right of the bar among
// controls about the PANE, and the masthead read as four controls and a caption. It belongs
// beside the record's name -- the thing it is a fact about.
const arrival = (waitingOnYou: number, onOpen: () => void = () => {}): HTMLElement => {
  const host = document.createElement("div");
  document.body.append(host);
  renderArrival(host, waitingOnYou, onOpen);
  return host;
};

test("the masthead says what you owe the record, in words and as a number", () => {
  const line = arrival(3).querySelector<HTMLElement>(".pane-arrival");
  expect(line, "an owed turn must be said, not implied by a dot").not.toBeNull();
  expect(line!.textContent).toBe("3 waiting on you");
});

test("nothing owed says nothing at all, rather than zero", () => {
  // A permanent "0 waiting on you" is furniture, and furniture is what people stop reading.
  expect(arrival(0).querySelector(".pane-arrival")).toBeNull();
});

test("the arrival line opens the threads, so the count is a way in and not a notice", () => {
  let opened = 0;
  arrival(2, () => { opened += 1; }).querySelector<HTMLElement>(".pane-arrival")!.click();
  expect(opened).toBe(1);
});

test("the button row carries no sentence, only controls", () => {
  // Stated as an absence, because the defect was a presence: the words were rendered INSIDE the
  // row, and nothing but looking at the page would have said so.
  expect(paint({ waitingOnYou: 3 }).querySelector(".pane-arrival")).toBeNull();
});
