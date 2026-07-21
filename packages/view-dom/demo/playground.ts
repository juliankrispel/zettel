import { doc, marker, text, pid, materialize, attributesAt } from "@zettel/model";
import { mount } from "../src/index.js";

// Readable playground demo (M3.2b Task 2): consumes Task 1's programmatic
// mark API (toggleMark/link/activeMarks/subscribe) to drive a toolbar UI.
// The toolbar itself -- buttons, styling, active-state reflection -- lives
// entirely here, not in @zettel/view-dom: the framework stays headless, this
// demo is just one consumer of it. See ../e2e/toolbar.e2e.ts for the
// real-Chromium proof that clicking a button preserves focus/selection and
// that the active state tracks both doc changes and caret movement.
// M3.1c Task 3: a nested list appended AFTER the paragraph, for the
// real-Chromium nested-selection e2e (../e2e/nested.e2e.ts). Block 0 (the
// paragraph, "Select me and use the toolbar.") stays exactly as it was so
// ../e2e/toolbar.e2e.ts's existing scenarios (which select block 0) are
// unaffected. PositionId counters for the list start at 100 -- a generous
// gap past the paragraph's 0/1 so neither range can ever collide. The third
// item is left EMPTY (marker only, no text run) so the e2e has a real
// container-addressed boundary (a <li> whose only child is a <br> filler,
// not a text node) to click into.
//
// Counters within the list are gapped by >=19 past each text run's own
// length -- e.g. text(pid("base",102), "first item") is 10 chars, so it
// silently claims counters 102..111; the next marker must start at >= 112.
// A first attempt at this fixture used pid("base",110)/pid("base",111) for
// item 2, which ALIASED "first item"'s own trailing 'e'/'m' characters and
// produced exactly the garbled cross-item text this comment now warns
// against -- verified against the live doc, not a hypothetical (see the
// report). This is the same convention ../demo/entry.ts and
// ../src/selection.test.ts's threeItemListDoc already document.
const listId = pid("base", 100);
const start = doc(
  marker(pid("base", 0), "paragraph"),
  text(pid("base", 1), "Select me and use the toolbar."),
  marker(listId, "list"),
  marker(pid("base", 101), "list-item", {}, listId),
  text(pid("base", 102), "first item"), // claims counters 102..111
  marker(pid("base", 130), "list-item", {}, listId),
  text(pid("base", 131), "second item"), // claims counters 131..141
  marker(pid("base", 160), "list-item", {}, listId), // empty item, no text run
);

const host = document.getElementById("editor")!;
(host as HTMLElement).style.whiteSpace = "pre-wrap";

const handle = mount(host as HTMLElement, start);
(window as unknown as { __editor: typeof handle }).__editor = handle; // for the e2e

// Model-side legs of the nested-selection e2e's DOM/model agreement check
// (mirrors ../demo/entry.ts's tracer hooks) -- materialize() renders the
// CURRENT doc as plain text, attributesAt() reads marks at a model offset.
(window as unknown as { __materialize: () => string }).__materialize = () => materialize(handle.getDoc());
(window as unknown as { __attributesAt: (offset: number) => Record<string, unknown> }).__attributesAt = (offset) =>
  attributesAt(handle.getDoc(), offset);

const bBold = document.getElementById("tb-bold")!;
const bItalic = document.getElementById("tb-italic")!;
const bLink = document.getElementById("tb-link")!;
const bList = document.getElementById("tb-list")!;

// Focus/selection preservation: preventDefault on mousedown so clicking a
// toolbar button does NOT blur the contenteditable / collapse the selection
// before the command runs (a plain click would otherwise fire mousedown ->
// browser moves focus/caret toward the button -> click handler sees a
// collapsed or wrong selection).
for (const b of [bBold, bItalic, bLink, bList]) b.addEventListener("mousedown", (e) => e.preventDefault());

bBold.addEventListener("click", () => handle.toggleMark("bold"));
bItalic.addEventListener("click", () => handle.toggleMark("italic"));
bLink.addEventListener("click", () => {
  const active = handle.activeMarks();
  const url = window.prompt("Link URL:", active.link ?? "");
  if (url !== null) handle.link(url); // "" removes; null (cancel) is a no-op
});
bList.addEventListener("click", () => handle.toggleList());

const refresh = (): void => {
  const m = handle.activeMarks();
  bBold.classList.toggle("active", m.bold === true);
  bBold.setAttribute("aria-pressed", String(m.bold === true));
  bItalic.classList.toggle("active", m.italic === true);
  bItalic.setAttribute("aria-pressed", String(m.italic === true));
  bLink.classList.toggle("active", typeof m.link === "string");
  bLink.setAttribute("aria-pressed", String(typeof m.link === "string"));
  bList.classList.toggle("active", m.blockType === "list-item");
  bList.setAttribute("aria-pressed", String(m.blockType === "list-item"));
};

handle.subscribe(refresh); // doc changes
document.addEventListener("selectionchange", refresh); // caret/selection moves
refresh();
